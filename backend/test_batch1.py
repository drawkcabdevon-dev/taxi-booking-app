"""Batch 1 dummy tests — mocked Sheets/Gmail/Calendar, no production writes.
Run: cd backend && python -m pytest test_batch1.py -q
Marked test data only (TEST customer, example.com)."""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
os.environ.setdefault("ADMIN_KEY", "test-admin-key")
import main
from fastapi.testclient import TestClient

ROWS = [["reference","status","service","pickup","dropoff","date","time","pax",
         "name","email","phone","notes","trip","rate","created","wa",
         "quoted_price","status_updated_at","calendar_event_id"]]
EMAILS = []

def fake_append(tab, values):
    if tab == "Bookings": ROWS.append(values)
    return True

main._sheets_configured = lambda: True
main._append_sheet_row = fake_append
main._read_sheet_rows = lambda tab: ROWS if tab == "Bookings" else [
    ["test@example.com", "TEST Customer", "+12460000000", "2027-01-01"]]
main._ensure_booking_columns = lambda: None
main._send_email = lambda to, s, b: EMAILS.append((to, s, b)) or True
main._update_booking_cells = lambda n, st, q, ev: ROWS[n-1].__setitem__(1, st) or \
    ROWS[n-1].__setitem__(16, q) or ROWS[n-1].__setitem__(18, ev) or True

client = TestClient(main.app)
H = {"x-admin-key": "test-admin-key"}
PAYLOAD = {"service_id": main.SERVICES[0].id, "pickup_location": "TEST Airport",
           "dropoff_location": "TEST Hotel", "trip_date": "2027-02-01",
           "trip_time": "09:00", "passengers": 2, "customer_name": "TEST Customer",
           "customer_email": "test@example.com", "customer_phone": "+12460000000"}

def test_create_reference_and_customer_email():
    r = client.post("/api/booking-requests", json=PAYLOAD)
    assert r.status_code == 201, r.text
    ref = r.json()["booking_id"]
    assert ref.startswith("WM-REQ-") and len(ref) == 15  # random suffix
    assert r.json()["customer_email_sent"] is True
    assert any("received" in s for _, s, _ in EMAILS)
    assert len(ROWS[-1]) == 19 and ROWS[-1][1] == "request_received"

def test_lifecycle_quote_confirm_complete():
    ref = ROWS[-1][0]
    assert client.patch(f"/api/bookings/{ref}/status", headers=H,
                        json={"status": "confirmed"}).status_code == 409
    assert client.patch(f"/api/bookings/{ref}/status", headers=H,
                        json={"status": "quoted"}).status_code == 400
    r = client.patch(f"/api/bookings/{ref}/status", headers=H,
                     json={"status": "quoted", "quoted_price": 80})
    assert r.status_code == 200 and r.json()["quoted_price"] == "80.00"
    r = client.patch(f"/api/bookings/{ref}/status", headers=H,
                     json={"status": "confirmed"})
    assert r.status_code == 200 and r.json()["customer_email_sent"] is True
    assert any("WAYMAKER_CALENDAR_ID" in w for w in r.json()["warnings"])
    assert any("confirmed" in s for _, s, _ in EMAILS)
    r = client.patch(f"/api/bookings/{ref}/status", headers=H,
                     json={"status": "completed"})
    assert r.status_code == 200

def test_overlap_warning_and_profiles_lookup():
    ROWS.append(["WM-REQ-TEST0001","confirmed","x","A","B","2027-02-01","10:00",
                 "2","TEST Other","o@example.com","+1","","one-way","","","","","",""])
    w = main._overlap_warnings(ROWS, "WM-REQ-OTHER", "2027-02-01", "09:30")
    assert w and "WM-REQ-TEST0001" in w[0]
    r = client.get("/api/profiles/lookup", params={"email": "test@example.com"})
    assert r.json() == {"found": True, "name": "TEST Customer", "phone": "+12460000000"}
    assert client.get("/api/profiles/lookup",
                      params={"email": "nope@example.com"}).json() == {"found": False}

def test_health_flags_and_turnstile_gate(monkeypatch):
    h = client.get("/api/health").json()
    assert h["calendar_configured"] is False and h["turnstile_configured"] is False
    monkeypatch.setattr(main, "TURNSTILE_SECRET_KEY", "test-secret")
    r = client.post("/api/booking-requests", json=PAYLOAD)
    assert r.status_code == 400  # token required when secret configured
