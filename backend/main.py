"""Waymaker Taxi Services — site + booking API (FastAPI).

Taxi-only. Google Sheets stores booking REQUESTS; Gmail notifies the owner.
Rates are quoted by Bryan & Marcia on review — there are no fixed prices,
vehicle choices, day rates or availability calendars in this service.

The ADK agent is reached through /api/chat (see ../agent/main.py). When ADK
credentials are absent the same turn contract is produced locally so the
frontend can still be exercised. Booking requests land in the Bookings tab
with status 'request_received' and are handed to Marcia's WhatsApp.

Graceful degradation: /api/health and /api/services work with no Google
credentials; writes return a clear 503 when storage is not configured.
"""

from __future__ import annotations

import base64
import importlib.util
import json
import logging
import mimetypes
import os
import secrets
import sys
import time
from collections import defaultdict, deque
from datetime import date, datetime, timedelta, timezone
import urllib.parse
import urllib.request
from email.message import EmailMessage
from pathlib import Path
from typing import Annotated, Any

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, EmailStr, Field

from services_config import get_service, service_to_dict, SERVICES

# The ADK agent lives beside the backend in the repo. Load it by path under
# a distinct module name: both files are called main.py, so a plain import
# would resolve back to this module when uvicorn runs `main:app`.
_AGENT_PATH = Path(__file__).resolve().parent.parent / "agent" / "main.py"
_AGENT_SPEC = importlib.util.spec_from_file_location("waymaker_taxi_agent", _AGENT_PATH)
taxi_agent = importlib.util.module_from_spec(_AGENT_SPEC)
sys.modules[_AGENT_SPEC.name] = taxi_agent
_AGENT_SPEC.loader.exec_module(taxi_agent)

load_dotenv()

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("waymaker-taxi")

OWNER_EMAIL = os.environ.get("OWNER_EMAIL", "waymakertaxiservices@gmail.com")
SPREADSHEET_ID = os.environ.get("SPREADSHEET_ID", "")
ADMIN_KEY = os.environ.get("ADMIN_KEY", "")
TURNSTILE_SECRET_KEY = os.environ.get("TURNSTILE_SECRET_KEY", "")
WAYMAKER_CALENDAR_ID = os.environ.get("WAYMAKER_CALENDAR_ID", "")
BOOKING_STATUSES = ("request_received", "quoted", "confirmed", "declined", "completed")
STATUS_TRANSITIONS = {
    "request_received": {"quoted", "declined"},
    "quoted": {"confirmed", "declined"},
    "confirmed": {"completed", "declined"},
    "declined": set(),
    "completed": set(),
}
# Bookings columns A-P are the original row; Q-S added Batch 1.
BOOKING_EXTRA_HEADERS = ["quoted_price", "status_updated_at", "calendar_event_id"]
MAX_PASSENGERS = 13  # single 13-seat van
WHATSAPP_DISPLAY = taxi_agent.WHATSAPP_DISPLAY

# CORS: local dev + the GitHub Pages preview used for review. Production is
# same-origin (this service serves the site), so no production origin is
# needed here.
ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://localhost:8000",
    "https://drawkcabdevon-dev.github.io",
]

app = FastAPI(title="Waymaker Taxi Services — Booking API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Rate limiting (in-memory, per instance). 10 bookings/min per IP.
# For multi-instance production, move this to Redis or Cloud Armor.
# ---------------------------------------------------------------------------

_BOOKING_HITS: defaultdict[str, deque] = defaultdict(deque)
BOOKING_RATE_LIMIT = 10
BOOKING_RATE_WINDOW_SECONDS = 60


def _check_booking_rate_limit(request: Request) -> None:
    client_ip = request.client.host if request.client else "unknown"
    now = time.time()
    hits = _BOOKING_HITS[client_ip]
    while hits and hits[0] <= now - BOOKING_RATE_WINDOW_SECONDS:
        hits.popleft()
    if len(hits) >= BOOKING_RATE_LIMIT:
        raise HTTPException(
            status_code=429, detail="Too many booking attempts. Try again in a minute."
        )
    hits.append(now)


# ---------------------------------------------------------------------------
# Google clients (lazy — the app must import and start without credentials)
# ---------------------------------------------------------------------------

_google_clients: dict = {}


def _service_account_info() -> dict | None:
    raw = os.environ.get("GOOGLE_SHEETS_CREDENTIALS", "")
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        log.error("GOOGLE_SHEETS_CREDENTIALS is not valid JSON")
        return None


def _get_google_service(name: str, version: str):
    """Build a Google API client, or return None when not configured."""
    if name in _google_clients:
        return _google_clients[name]
    info = _service_account_info()
    if info is None:
        return None
    try:
        from google.oauth2 import service_account
        from googleapiclient.discovery import build

        scopes = {
            "sheets": ["https://www.googleapis.com/auth/spreadsheets"],
            "gmail": ["https://www.googleapis.com/auth/gmail.send"],
            "calendar": ["https://www.googleapis.com/auth/calendar.events"],
        }[name]
        creds = service_account.Credentials.from_service_account_info(
            info, scopes=scopes
        )
        service = build(name, version, credentials=creds, cache_discovery=False)
    except Exception:  # noqa: BLE001 — Google client failures must not crash the app
        log.exception("Failed to build Google %s client", name)
        return None
    _google_clients[name] = service
    return service


def _sheets_configured() -> bool:
    return bool(SPREADSHEET_ID) and _service_account_info() is not None


def _gmail_configured() -> bool:
    return _service_account_info() is not None


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class BookingRequest(BaseModel):
    service_id: str
    pickup_location: str = Field(min_length=2, max_length=200)
    dropoff_location: str = Field(min_length=2, max_length=200)
    trip_date: date
    trip_time: str = Field(
        pattern=r"^([01]\d|2[0-3]):[0-5]\d$",
        description="24h time, HH:MM",
    )
    passengers: int = Field(ge=1, le=MAX_PASSENGERS)
    customer_name: str = Field(min_length=2, max_length=100)
    customer_email: EmailStr
    customer_phone: str = Field(min_length=7, max_length=25)
    notes: str = Field(default="", max_length=500)
    return_trip: bool = False
    # Cloudflare Turnstile token (verified server-side once enabled).
    turnstile_token: str | None = None


class BookingResponse(BaseModel):
    booking_id: str
    service_id: str
    trip_date: date
    trip_time: str
    passengers: int
    total_bbd: float | None = None  # legacy field; requests carry no price
    status: str = "request_received"
    email_sent: bool


class BookingRequestResponse(BaseModel):
    booking_id: str
    service_id: str
    trip_date: date
    trip_time: str
    passengers: int
    status: str = "request_received"
    rate: str = "quoted on review"
    email_sent: bool
    customer_email_sent: bool = False


class StatusUpdate(BaseModel):
    status: str
    quoted_price: float | None = Field(default=None, gt=0)


class ChatPayload(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    stage: str = "service"
    draft: dict[str, Any] = Field(default_factory=dict)
    history: list[dict[str, str]] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Helpers — Sheets / Gmail / booking requests
# ---------------------------------------------------------------------------


def _append_sheet_row(tab: str, values: list[str]) -> bool:
    """Append a row to a Sheets tab. Returns False when Sheets is unavailable."""
    service = _get_google_service("sheets", "v4")
    if service is None or not SPREADSHEET_ID:
        return False
    try:
        service.spreadsheets().values().append(
            spreadsheetId=SPREADSHEET_ID,
            range=f"{tab}!A1",
            valueInputOption="RAW",
            body={"values": [values]},
        ).execute()
        return True
    except Exception:  # noqa: BLE001
        log.exception("Failed to write to Sheets tab %s", tab)
        return False


def _read_sheet_rows(tab: str) -> list[list[str]]:
    service = _get_google_service("sheets", "v4")
    if service is None or not SPREADSHEET_ID:
        return []
    try:
        result = (
            service.spreadsheets()
            .values()
            .get(spreadsheetId=SPREADSHEET_ID, range=f"{tab}!A1:Z")
            .execute()
        )
        return result.get("values", [])
    except Exception:  # noqa: BLE001
        log.exception("Failed to read Sheets tab %s", tab)
        return []


def _send_email(to: str, subject: str, body: str) -> bool:
    """Send via Gmail API. False when Gmail is unavailable."""
    service = _get_google_service("gmail", "v1")
    if service is None:
        return False
    message = EmailMessage()
    message["To"] = to
    message["From"] = OWNER_EMAIL
    message["Subject"] = subject
    message.set_content(body)
    raw = base64.urlsafe_b64encode(message.as_bytes()).decode()
    try:
        service.users().messages().send(userId="me", body={"raw": raw}).execute()
        return True
    except Exception:  # noqa: BLE001
        log.exception("Failed to send email to %s", to)
        return False


def _verify_turnstile(token: str | None, request: Request | None = None) -> None:
    """Verify Turnstile when a secret is configured. Without a secret the
    endpoint stays behind the per-IP rate limit (flagged in /api/health)."""
    if not TURNSTILE_SECRET_KEY:
        return
    if not token:
        raise HTTPException(status_code=400, detail="Verification token required.")
    data = urllib.parse.urlencode({
        "secret": TURNSTILE_SECRET_KEY, "response": token,
        "remoteip": request.client.host if request and request.client else "",
    }).encode()
    try:
        with urllib.request.urlopen(
            "https://challenges.cloudflare.com/turnstile/v0/siteverify",
            data=data, timeout=10,
        ) as resp:
            ok = json.loads(resp.read()).get("success") is True
    except Exception:  # noqa: BLE001
        log.exception("Turnstile verification failed")
        ok = False
    if not ok:
        raise HTTPException(status_code=400, detail="Verification failed. Try again.")


def _ensure_booking_columns() -> None:
    """Write Q1:S1 headers if absent so new columns are labelled. The sheet
    grid must have at least 19 columns; values update fails loudly in logs."""
    service = _get_google_service("sheets", "v4")
    if service is None or not SPREADSHEET_ID:
        return
    try:
        rows = service.spreadsheets().values().get(
            spreadsheetId=SPREADSHEET_ID, range="Bookings!A1:S1").execute().get("values", [])
        header = rows[0] if rows else []
        if len(header) < 19:
            service.spreadsheets().values().update(
                spreadsheetId=SPREADSHEET_ID, range="Bookings!Q1:S1",
                valueInputOption="RAW",
                body={"values": [BOOKING_EXTRA_HEADERS]}).execute()
    except Exception:  # noqa: BLE001
        log.exception("Failed to ensure Bookings extra headers")


def _update_booking_cells(row_number: int, status: str, quoted_price: str,
                          event_id: str) -> bool:
    service = _get_google_service("sheets", "v4")
    if service is None or not SPREADSHEET_ID:
        return False
    try:
        values = service.spreadsheets().values()
        values.update(spreadsheetId=SPREADSHEET_ID,
                      range=f"Bookings!B{row_number}", valueInputOption="RAW",
                      body={"values": [[status]]}).execute()
        values.update(spreadsheetId=SPREADSHEET_ID,
                      range=f"Bookings!Q{row_number}:S{row_number}",
                      valueInputOption="RAW",
                      body={"values": [[quoted_price,
                                         datetime.now(timezone.utc).isoformat(),
                                         event_id]]}).execute()
        return True
    except Exception:  # noqa: BLE001
        log.exception("Failed to update booking row %s", row_number)
        return False


def _overlap_warnings(rows: list[list[str]], reference: str, trip_date: str,
                      trip_time: str) -> list[str]:
    """Warn when another CONFIRMED trip sits within 2 hours (one van).
    Pending/quoted requests never block."""
    warnings = []
    try:
        mine = datetime.fromisoformat(f"{trip_date}T{trip_time}")
    except ValueError:
        return warnings
    for row in rows[1:]:
        if len(row) < 7 or row[0] == reference or row[1] != "confirmed":
            continue
        try:
            other = datetime.fromisoformat(f"{row[5]}T{row[6]}")
        except ValueError:
            continue
        if abs((other - mine).total_seconds()) < 2 * 3600:
            warnings.append(
                f"Overlap: confirmed {row[0]} on {row[5]} at {row[6]} "
                f"is within 2 hours of this trip (one van).")
    return warnings


def _calendar_event(row: list[str], quoted_price: str) -> str:
    """Create the calendar hold on accept. Config-gated: returns '' and the
    caller flags it when WAYMAKER_CALENDAR_ID is not set."""
    if not WAYMAKER_CALENDAR_ID:
        return ""
    service = _get_google_service("calendar", "v3")
    if service is None:
        return ""
    start = datetime.fromisoformat(f"{row[5]}T{row[6]}")
    event = {
        "summary": f"Waymaker {row[0]} — {row[8]} ({row[7]} pax)",
        "description": (f"{row[3]} -> {row[4]}\nCustomer: {row[8]} "
                        f"({row[9]}, {row[10]})\nQuoted: Bds${quoted_price}\n"
                        f"Notes: {row[11] if len(row) > 11 else ''}"),
        "start": {"dateTime": start.isoformat(), "timeZone": "America/Barbados"},
        "end": {"dateTime": (start + timedelta(hours=2)).isoformat(),
                "timeZone": "America/Barbados"},
    }
    try:
        created = service.events().insert(
            calendarId=WAYMAKER_CALENDAR_ID, body=event).execute()
        return created.get("id", "")
    except Exception:  # noqa: BLE001
        log.exception("Failed to create calendar event for %s", row[0])
        return ""



def _create_request_record(booking: BookingRequest) -> BookingRequestResponse:
    """Store a booking REQUEST and notify the owner. No rate is calculated."""
    if booking.trip_date < date.today():
        raise HTTPException(status_code=400, detail="Trip date is in the past.")
    service = get_service(booking.service_id)
    if service is None:
        raise HTTPException(status_code=400, detail="Unknown service.")
    if not _sheets_configured():
        raise HTTPException(
            status_code=503,
            detail="Booking request storage is not configured yet.",
        )

    reference = f"WM-REQ-{secrets.token_hex(4).upper()}"
    draft = booking.model_dump(mode="json")
    whatsapp = taxi_agent.whatsapp_link(reference, draft)
    _ensure_booking_columns()
    saved = _append_sheet_row(
        "Bookings",
        [
            reference,
            "request_received",
            booking.service_id,
            booking.pickup_location,
            booking.dropoff_location,
            booking.trip_date.isoformat(),
            booking.trip_time,
            str(booking.passengers),
            booking.customer_name,
            booking.customer_email,
            booking.customer_phone,
            booking.notes,
            "return" if booking.return_trip else "one-way",
            "rate quoted on review",
            datetime.now().isoformat(),
            whatsapp,
            "",  # quoted_price (Q)
            datetime.now(timezone.utc).isoformat(),
            "",  # calendar_event_id (S)
        ],
    )
    if not saved:
        raise HTTPException(
            status_code=503, detail="Could not save the booking request. Try again."
        )
    _append_sheet_row(
        "Profiles",
        [
            booking.customer_email,
            booking.customer_name,
            booking.customer_phone,
            datetime.now().isoformat(),
        ],
    )

    owner_sent = _send_email(
        OWNER_EMAIL,
        f"New booking request {reference} — {service.name}",
        (
            f"New booking REQUEST {reference} (not yet confirmed):\n"
            f"  Service: {service.name}\n"
            f"  Trip: {booking.pickup_location} -> {booking.dropoff_location}\n"
            f"  Date: {booking.trip_date.isoformat()} at {booking.trip_time}\n"
            f"  Passengers: {booking.passengers}\n"
            f"  Customer: {booking.customer_name} "
            f"({booking.customer_email}, {booking.customer_phone})\n"
            f"  Notes: {booking.notes or '-'}\n\n"
            f"Please quote the rate and confirm with the customer.\n"
            f"Marcia's WhatsApp: {WHATSAPP_DISPLAY}\n"
            f"Prefilled request: {whatsapp}\n"
        ),
    )
    customer_sent = _send_email(
        booking.customer_email,
        f"Waymaker Taxi — request {reference} received",
        (
            f"Hi {booking.customer_name},\n\n"
            f"Your booking request {reference} is in. This is NOT a confirmed "
            f"booking yet.\n"
            f"  Service: {service.name}\n"
            f"  Trip: {booking.pickup_location} -> {booking.dropoff_location}\n"
            f"  Date: {booking.trip_date.isoformat()} at {booking.trip_time}\n"
            f"  Passengers: {booking.passengers}\n\n"
            f"Bryan & Marcia will review it, quote your rate, and confirm "
            f"with you by email or phone.\n"
            f"Questions? WhatsApp {WHATSAPP_DISPLAY}.\n"
        ),
    )
    return BookingRequestResponse(
        booking_id=reference,
        service_id=booking.service_id,
        trip_date=booking.trip_date,
        trip_time=booking.trip_time,
        passengers=booking.passengers,
        email_sent=owner_sent,
        customer_email_sent=customer_sent,
    )


# ---------------------------------------------------------------------------
# Auth
# ---------------------------------------------------------------------------


def _require_admin_key(x_admin_key: Annotated[str | None, Header()] = None) -> None:
    if not ADMIN_KEY:
        raise HTTPException(status_code=503, detail="Admin access not configured")
    if x_admin_key != ADMIN_KEY:
        raise HTTPException(status_code=403, detail="Invalid admin key")


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@app.get("/api/health")
def health() -> dict:
    """Liveness + which backing services are configured (no secrets)."""
    return {
        "status": "ok",
        "service": "waymaker-taxi-backend",
        "sheets_configured": _sheets_configured(),
        "gmail_configured": _gmail_configured(),
        "adk_agent": taxi_agent.agent_available(),
        "calendar_configured": bool(WAYMAKER_CALENDAR_ID),
        "turnstile_configured": bool(TURNSTILE_SECRET_KEY),
    }


@app.get("/api/services")
def list_services() -> dict:
    """Service catalogue. Sheet rows override the local config when present;
    otherwise the local config in services_config.py is the fallback."""
    services = [service_to_dict(s) for s in SERVICES]
    if _sheets_configured():
        rows = _read_sheet_rows("Services")
        # Sheet shape: id | name | description | pricing_basis | price_bbd
        # A row with an empty price keeps the local TBD entry.
        for row in rows[1:]:  # skip header
            if len(row) < 2:
                continue
            for service in services:
                if service["id"] == row[0]:
                    service["name"] = row[1]
                    if len(row) > 2 and row[2]:
                        service["description"] = row[2]
                    if len(row) > 3 and row[3]:
                        service["pricing_basis"] = row[3]
                    if len(row) > 4 and row[4]:
                        try:
                            service["price_bbd"] = float(row[4])
                            service["rate_tbd"] = False
                        except ValueError:
                            pass
    return {"services": services}


@app.post("/api/chat")
async def chat(payload: ChatPayload) -> dict:
    """One ADK agent turn. Returns the same contract the chat widget uses.

    When the agent says submit=true, the backend writes the booking request
    and attaches the WhatsApp handoff. The agent never confirms a booking.
    """
    services = [service_to_dict(s) for s in SERVICES]
    result = await taxi_agent.run_agent_turn(
        payload.message,
        payload.stage,
        payload.draft,
        services,
        payload.history,
    )
    result.setdefault("chips", [])
    result.setdefault("stage", payload.stage)
    result.setdefault("draft", payload.draft)
    result.setdefault("submit", False)
    result["mode"] = "adk" if taxi_agent.agent_available() else "offline"

    if result.get("submit"):
        try:
            booking = BookingRequest.model_validate(result["draft"])
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=400, detail=f"Incomplete request: {exc}")
        record = _create_request_record(booking)
        result["stage"] = "done"
        result["reference"] = record.booking_id
        result["whatsapp_url"] = taxi_agent.whatsapp_link(
            record.booking_id, result["draft"]
        )
        result["submitted"] = True
        result["reply"] = (
            f"Request {record.booking_id} is in. This is NOT a confirmed booking — "
            f"Bryan & Marcia review it and quote your rate, then confirm with you "
            f"by email or phone. Send it to Marcia on {WHATSAPP_DISPLAY} if you "
            f"would like to chase it on WhatsApp."
        )
    else:
        result["submitted"] = False
    return result


@app.post("/api/booking-requests", status_code=201)
def create_booking_request(
    booking: BookingRequest, request: Request
) -> BookingRequestResponse:
    """Create a booking REQUEST. No price is sent or calculated — Bryan &
    Marcia quote the rate when they review it."""
    _check_booking_rate_limit(request)
    _verify_turnstile(booking.turnstile_token, request)
    return _create_request_record(booking)


@app.post("/api/bookings", status_code=201)
def create_booking(booking: BookingRequest, request: Request) -> BookingResponse:
    """Backwards-compatible alias: this now creates a request, not a
    confirmed booking. Older clients keep working without a price."""
    _check_booking_rate_limit(request)
    _verify_turnstile(booking.turnstile_token, request)
    record = _create_request_record(booking)
    return BookingResponse(
        booking_id=record.booking_id,
        service_id=record.service_id,
        trip_date=record.trip_date,
        trip_time=record.trip_time,
        passengers=record.passengers,
        total_bbd=None,
        status=record.status,
        email_sent=record.email_sent,
    )


@app.get("/api/bookings")
def list_bookings(_admin: None = Depends(_require_admin_key)) -> dict:
    """All bookings (admin only — protects customer PII)."""
    if not _sheets_configured():
        raise HTTPException(
            status_code=503, detail="Booking storage is not configured yet."
        )
    return {"bookings": _read_sheet_rows("Bookings")}


@app.patch("/api/bookings/{reference}/status")
def update_booking_status(
    reference: str, payload: StatusUpdate,
    _admin: None = Depends(_require_admin_key),
) -> dict:
    """Admin lifecycle: request_received -> quoted -> confirmed/declined,
    confirmed -> completed. Quote required to quote/confirm. Confirming
    creates the calendar hold (when configured), warns on overlap with
    other confirmed trips, and emails the customer the confirmed details."""
    if payload.status not in BOOKING_STATUSES:
        raise HTTPException(status_code=400, detail="Unknown status.")
    if not _sheets_configured():
        raise HTTPException(status_code=503,
                            detail="Booking storage is not configured yet.")
    rows = _read_sheet_rows("Bookings")
    row_number = next((i + 1 for i, r in enumerate(rows)
                       if r and r[0] == reference), None)
    if row_number is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    row = rows[row_number - 1] + [""] * 19
    current = row[1]
    if payload.status not in STATUS_TRANSITIONS.get(current, set()):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot move {current} -> {payload.status}.")
    quoted = (f"{payload.quoted_price:.2f}" if payload.quoted_price is not None
              else row[16])
    if payload.status in ("quoted", "confirmed") and not quoted:
        raise HTTPException(status_code=400,
                            detail="quoted_price is required.")
    warnings: list[str] = []
    event_id = row[18]
    if payload.status == "confirmed":
        warnings = _overlap_warnings(rows, reference, row[5], row[6])
        if not event_id:
            event_id = _calendar_event(row, quoted)
            if not event_id:
                warnings.append(
                    "No calendar hold created: WAYMAKER_CALENDAR_ID not "
                    "configured or calendar unavailable.")
    if not _update_booking_cells(row_number, payload.status, quoted, event_id):
        raise HTTPException(status_code=503, detail="Could not update booking.")
    customer_email_sent = False
    if payload.status == "confirmed":
        customer_email_sent = _send_email(
            row[9],
            f"Waymaker Taxi — booking {reference} confirmed",
            (
                f"Hi {row[8]},\n\nYour Waymaker trip {reference} is confirmed.\n"
                f"  Trip: {row[3]} -> {row[4]}\n"
                f"  Date: {row[5]} at {row[6]}\n"
                f"  Passengers: {row[7]}\n"
                f"  Quoted price: Bds${quoted}\n\n"
                f"Payment and cancellation terms are as agreed with Bryan & "
                f"Marcia. Questions or changes? WhatsApp {WHATSAPP_DISPLAY}.\n"
            ),
        )
    return {"booking_id": reference, "status": payload.status,
            "quoted_price": quoted or None, "calendar_event_id": event_id or None,
            "warnings": warnings, "customer_email_sent": customer_email_sent}


@app.get("/api/profiles/lookup")
def lookup_profile(email: str, request: Request) -> dict:
    """Scoped autofill lookup: exact-email match only, name/phone only,
    rate-limited. Full profile list stays admin-only."""
    _check_booking_rate_limit(request)
    if not _sheets_configured():
        raise HTTPException(status_code=503, detail="Booking storage is not configured yet.")
    for row in _read_sheet_rows("Profiles"):
        if row and row[0].lower() == email.lower():
            return {"found": True, "name": row[1] if len(row) > 1 else "",
                    "phone": row[2] if len(row) > 2 else ""}
    return {"found": False}


@app.get("/api/profiles")
def list_profiles(
    email: str | None = None, _admin: None = Depends(_require_admin_key)
) -> dict:
    """Saved customer profiles (admin only). Filter by email for auto-fill."""
    if not _sheets_configured():
        raise HTTPException(
            status_code=503, detail="Booking storage is not configured yet."
        )
    rows = _read_sheet_rows("Profiles")
    if email:
        rows = [r for r in rows if r and r[0].lower() == email.lower()]
    return {"profiles": rows}


# ---------------------------------------------------------------------------
# Frontend hosting — one Cloud Run service serves the site and the API
# (same pattern as Don's Rental). The Docker image builds the frontend into
# frontend/dist; this catch-all is defined after every /api route so the
# API always wins. Locally, without a dist build, only the API runs.
# ---------------------------------------------------------------------------

FRONTEND_DIR = Path(
    os.environ.get(
        "FRONTEND_DIST",
        Path(__file__).resolve().parent.parent / "frontend" / "dist",
    )
)


def _static_cache_control(rel_path: str) -> str:
    if rel_path == "index.html":
        # Always revalidate so a new deploy shows up immediately.
        return "no-cache"
    if rel_path.startswith("assets/"):
        # Vite content-hashes these; they are immutable for the build.
        return "public, max-age=31536000, immutable"
    return "public, max-age=86400"


if FRONTEND_DIR.is_dir():

    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"])
    async def serve_frontend(full_path: str) -> FileResponse:
        """Serve a built frontend file, else index.html for SPA views."""
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found.")
        root = FRONTEND_DIR.resolve()
        if full_path:
            file_path = (root / full_path).resolve()
            if file_path.is_relative_to(root) and file_path.is_file():
                rel_path = file_path.relative_to(root).as_posix()
                media_type, _ = mimetypes.guess_type(file_path)
                return FileResponse(
                    file_path,
                    media_type=media_type or "application/octet-stream",
                    headers={"Cache-Control": _static_cache_control(rel_path)},
                )
        index = root / "index.html"
        if index.is_file():
            return FileResponse(
                index,
                media_type="text/html",
                headers={"Cache-Control": _static_cache_control("index.html")},
            )
        raise HTTPException(status_code=404, detail="Not found.")
