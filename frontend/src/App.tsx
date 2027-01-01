import { useEffect, useState, type MouseEvent } from 'react';
import ChatWidget from './components/ChatWidget';
import LocationInput from './components/LocationInput';
import { SERVICE_IMAGES } from './components/serviceImages';
import LandingPage from './pages/LandingPage';
import TermsAndConditions from './pages/TermsAndConditions';
import PrivacyPolicy from './pages/PrivacyPolicy';
import AdminDashboard from './pages/AdminDashboard';
import {
  createBooking,
  getServices,
  type BookingRequest,
  type BookingResponse,
  type Service,
} from './services/api';
import { buildWhatsappUrl, WHATSAPP_DISPLAY } from './services/bookingAgent';

type View = 'landing' | 'booking' | 'terms' | 'privacy' | 'admin';

const STEPS = ['Service', 'Trip Details', 'Passengers', 'Your Info', 'Review', 'Request Sent'];

// Fallback service list if the backend is unreachable (e.g. local dev
// without the API running). Prices stay TBD — never invent them.
const FALLBACK_SERVICES: Service[] = [
  {
    id: 'airport-transfer',
    name: 'Airport Pick-up Transfer',
    description: 'Pick-up from Grantley Adams International Airport (or drop-off to the airport) anywhere on the island. Look for your custom welcome sign with your name on it at arrivals.',
    pricing_basis: 'per trip',
    price_bbd: null,
    rate_tbd: true,
    max_passengers: 13,
    extras: ['Custom welcome sign'],
  },
  {
    id: 'island-tour',
    name: 'Island Tour',
    description: 'Guided island tour with Bryan: historic Bridgetown, Rihanna Drive, Mount Gay rum tour, the north coast, Sandy Lane, Speightstown, Animal Flower Cave and the east coast. Good Time snacks and Marcia\'s rum punch included.',
    pricing_basis: 'per tour',
    price_bbd: null,
    rate_tbd: true,
    max_passengers: 13,
    extras: ['Guided tour', 'Local snacks', 'Rum punch'],
  },
  {
    id: 'other-function',
    name: 'Other Function',
    description: 'Private hire for weddings, events, group outings and other functions.',
    pricing_basis: 'per trip',
    price_bbd: null,
    rate_tbd: true,
    max_passengers: 13,
    extras: [],
  },
];

const EMPTY_FORM: BookingRequest = {
  service_id: '',
  pickup_location: '',
  dropoff_location: '',
  trip_date: '',
  trip_time: '09:00',
  passengers: 2,
  customer_name: '',
  customer_email: '',
  customer_phone: '',
  notes: '',
  return_trip: false,
};

// Plain Review date: "2027-01-10" + "09:00" -> "10 Jan 2027 at 9:00 AM".
// Parsed by parts so the customer's chosen local date never shifts
// across timezones.
function formatTripWhen(date: string, time: string): string {
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  if (!y || !m || !d || Number.isNaN(h)) return `${date} at ${time}`;
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  const ampm = h < 12 ? 'AM' : 'PM';
  const mins = String(min || 0).padStart(2, '0');
  return `${d} ${months[m - 1]} ${y} at ${hour12}:${mins} ${ampm}`;
}

// "a" / "a and b" / "a, b and c" for the disabled-button helper.
function formatList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function priceLabel(service: Service | undefined): string {
  if (!service) return '';
  if (service.rate_tbd || service.price_bbd === null) return 'Price on request';
  return `Bds$${service.price_bbd.toFixed(2)} ${service.pricing_basis}`;
}

export default function App() {
  const [view, setView] = useState<View>('landing');
  const [services, setServices] = useState<Service[]>(FALLBACK_SERVICES);
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<BookingRequest>(EMPTY_FORM);
  const [confirmed, setConfirmed] = useState<BookingResponse | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  // Custom welcome-sign design for airport pickups (from the homepage
  // designer or typed in the booking flow). Rides along in the notes.
  const [welcomeSign, setWelcomeSign] = useState('');
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [attempted, setAttempted] = useState(false);
  const showError = (id: string) => attempted || touched[id];
  const blur = (id: string) => () => setTouched((t) => ({ ...t, [id]: true }));

  // Owner dashboard is not linked publicly; it stays reachable by
  // direct link (#admin) for Bryan & Marcia.
  useEffect(() => {
    const checkHash = () => {
      if (window.location.hash === '#admin') setView('admin');
    };
    checkHash();
    window.addEventListener('hashchange', checkHash);
    return () => window.removeEventListener('hashchange', checkHash);
  }, []);

  useEffect(() => {
    getServices()
      .then((res) => setServices(res.services))
      .catch(() => {
        // Backend unreachable — keep the fallback list.
      });
  }, []);

  const selectedService = services.find((s) => s.id === form.service_id);
  const set = <K extends keyof BookingRequest>(key: K, value: BookingRequest[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  // Required fields still missing on this step, in form order. This
  // one list drives both the disabled button and the helper naming
  // what to add, so the two can never disagree.
  const missingFields = (): string[] => {
    switch (step) {
      case 0:
        return form.service_id === '' ? ['a service'] : [];
      case 1: {
        const missing: string[] = [];
        if (form.pickup_location.trim().length < 2)
          missing.push('Pickup location');
        if (form.dropoff_location.trim().length < 2)
          missing.push('Drop-off location');
        if (form.trip_date === '') missing.push('Trip date');
        if (form.trip_time === '') missing.push('Pickup time');
        return missing;
      }
      case 2:
        return form.passengers >= 1 && form.passengers <= 13 ? [] : ['__passengers'];
      case 3: {
        const missing: string[] = [];
        if (form.customer_name.trim().length < 2) missing.push('Full name');
        if (form.customer_email.trim() === '') missing.push('Email');
        else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.customer_email.trim())) missing.push('__email');
        if (form.customer_phone.trim().length < 7) missing.push('Phone');
        return missing;
      }
      case 4:
        return termsAccepted
          ? []
          : ['your acceptance of the Terms & Conditions and Privacy Policy'];
      default:
        return [];
    }
  };

  const canContinue = (): boolean => missingFields().length === 0;

  const missing = missingFields();
  const helperText =
    missing.length === 0
      ? ''
      : missing.includes('__passengers')
        ? 'Seats 13 — split larger groups or message us.'
        : missing.includes('__email')
          ? 'Check the email address to continue.'
          : step < 4
            ? `Add ${formatList(missing)} to continue.`
            : `Add ${formatList(missing)} to send your request.`;

  // The welcome-sign design rides along in the booking notes so Waymaker
  // sees it with the airport pickup request.
  const effectiveNotes = (): string => {
    const parts: string[] = [];
    if (form.service_id === 'airport-transfer' && welcomeSign.trim()) {
      parts.push(`Welcome sign: ${welcomeSign.trim()}`);
    }
    const userNotes = form.notes?.trim();
    if (userNotes) parts.push(userNotes);
    return parts.join(' ');
  };

  const submit = async () => {
    setError('');
    setSubmitting(true);
    try {
      const res = await createBooking({ ...form, notes: effectiveNotes() });
      setConfirmed(res);
      setStep(5);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Booking failed. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const startBooking = () => {
    setForm(EMPTY_FORM);
    setWelcomeSign('');
    setView('booking');
    setStep(0);
    setConfirmed(null);
    setError('');
  };

  // From the homepage welcome-sign designer: airport transfer preselected,
  // the sign design carried into the booking.
  const startAirportBookingWithSign = (sign: string) => {
    setForm({ ...EMPTY_FORM, service_id: 'airport-transfer' });
    setWelcomeSign(sign);
    setView('booking');
    setStep(0);
    setConfirmed(null);
    setError('');
  };

  if (view === 'terms') {
    return (
      <>
        <TermsAndConditions />
        <Footer setView={setView} onBookNow={startBooking} />
      </>
    );
  }
  if (view === 'privacy') {
    return (
      <>
        <PrivacyPolicy />
        <Footer setView={setView} onBookNow={startBooking} />
      </>
    );
  }
  if (view === 'admin') {
    return (
      <>
        <AdminDashboard />
        <Footer setView={setView} onBookNow={startBooking} />
      </>
    );
  }

  if (view === 'landing') {
    return (
      <>
        <LandingPage
          services={services}
          onBookNow={startBooking}
          onBookAirportWithSign={startAirportBookingWithSign}
        />
        <ChatWidget services={services} />
        <Footer setView={setView} onBookNow={startBooking} />
      </>
    );
  }

  return (
    <div className="container">
      <h1>Book Your Ride</h1>
      <div className="steps">
        {STEPS.map((label, i) => (
          <span key={label} className={i === step ? 'active' : undefined}>
            {i + 1}. {label}
            {i < STEPS.length - 1 ? '  ›' : ''}
          </span>
        ))}
      </div>

      {error && <div className="error">{error}</div>}

      {step < 5 && <p className="required-legend">* Required</p>}

      {step === 0 && (
        <div className="grid">
          {services.map((service) => (
            <div
              key={service.id}
              className={`card service-card${form.service_id === service.id ? ' selected' : ''}`}
              onClick={() => set('service_id', service.id)}
            >
              {SERVICE_IMAGES[service.id] && (
                <img
                  src={SERVICE_IMAGES[service.id].src}
                  alt={SERVICE_IMAGES[service.id].alt}
                />
              )}
              <h3>{service.name}</h3>
              <p>{service.description}</p>
              <p>
                <strong>{priceLabel(service)}</strong>
              </p>
            </div>
          ))}
        </div>
      )}

      {step === 1 && (
        <div className="card">
          <LocationInput
            id="pickup"
            label="Pickup location"
            value={form.pickup_location}
            onChange={(v) => set('pickup_location', v)}
            placeholder="e.g. Grantley Adams International Airport"
            required
            showError={showError('pickup')}
            onBlur={blur('pickup')}
          />
          <LocationInput
            id="dropoff"
            label="Drop-off location"
            value={form.dropoff_location}
            onChange={(v) => set('dropoff_location', v)}
            placeholder="e.g. Your hotel or address"
            required
            showError={showError('dropoff')}
            onBlur={blur('dropoff')}
          />
          <div className="field">
            <label htmlFor="trip-date">
              Trip date<span aria-hidden="true"> *</span>
            </label>
            <input
              id="trip-date"
              type="date"
              required
              aria-required="true"
              aria-describedby={
                form.trip_date === '' && showError('trip-date') ? 'trip-date-error' : undefined
              }
              min={new Date().toISOString().slice(0, 10)}
              value={form.trip_date}
              onChange={(e) => set('trip_date', e.target.value)}
              onBlur={blur('trip-date')}
            />
            {form.trip_date === '' && showError('trip-date') && (
              <p className="field-error" id="trip-date-error">
                Trip date is required.
              </p>
            )}
            <p className="muted">
              We&apos;ll confirm the date with you — this is a request, not a
              held reservation.
            </p>
          </div>
          <div className="field">
            <label htmlFor="time">
              Pickup time<span aria-hidden="true"> *</span>
            </label>
            <input
              id="time"
              type="time"
              required
              aria-required="true"
              aria-describedby={
                form.trip_time === '' && showError('time') ? 'time-error' : undefined
              }
              value={form.trip_time}
              onChange={(e) => set('trip_time', e.target.value)}
              onBlur={blur('time')}
            />
            {form.trip_time === '' && showError('time') && (
              <p className="field-error" id="time-error">
                Pickup time is required.
              </p>
            )}
          </div>
          <div className="field">
            <label>
              <input
                type="checkbox"
                style={{ width: 'auto', marginRight: '0.5rem' }}
                checked={form.return_trip}
                onChange={(e) => set('return_trip', e.target.checked)}
              />
              Return trip as well
            </label>
          </div>
          {form.service_id === 'airport-transfer' && (
            <div className="field">
              <label htmlFor="welcome-sign">
                Your welcome sign (optional)
              </label>
              <input
                id="welcome-sign"
                value={welcomeSign}
                onChange={(e) => setWelcomeSign(e.target.value)}
                placeholder="e.g. Welcome to Barbados, the Smith family!"
              />
              <p className="muted">
                Our custom welcome sign — we&apos;ll hold it with your name
                at arrivals. Leave it blank and we&apos;ll use the name on
                your booking.
              </p>
            </div>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="card">
          <div className="field">
            <label htmlFor="passengers">
              How many passengers? (max 13)
              <span aria-hidden="true"> *</span>
            </label>
            <input
              id="passengers"
              type="number"
              required
              aria-required="true"
              aria-describedby={
                form.passengers >= 1 && form.passengers <= 13
                  ? undefined
                  : 'passengers-error'
              }
              min={1}
              max={13}
              value={form.passengers}
              onChange={(e) => set('passengers', Number(e.target.value))}
              onBlur={blur('passengers')}
            />
            {!(form.passengers >= 1 && form.passengers <= 13) && showError('passengers') && (
              <p className="field-error" id="passengers-error">
                {form.passengers > 13 ? 'Maximum 13 passengers.' : 'Passengers is required.'}
              </p>
            )}
          </div>
          <p className="muted">
            Seats 13 — split larger groups or message us.
          </p>
        </div>
      )}

      {step === 3 && (
        <div className="card">
          <div className="field">
            <label htmlFor="name">
              Full name<span aria-hidden="true"> *</span>
            </label>
            <input
              id="name"
              required
              aria-required="true"
              aria-describedby={
                form.customer_name.trim() === '' && showError('name') ? 'name-error' : undefined
              }
              value={form.customer_name}
              onChange={(e) => set('customer_name', e.target.value)}
              onBlur={blur('name')}
            />
            {form.customer_name.trim() === '' && showError('name') && (
              <p className="field-error" id="name-error">
                Full name is required.
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="email">
              Email<span aria-hidden="true"> *</span>
            </label>
            <input
              id="email"
              type="email"
              required
              aria-required="true"
              aria-describedby={
                showError('email') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.customer_email.trim()) ? 'email-error' : undefined
              }
              value={form.customer_email}
              onChange={(e) => set('customer_email', e.target.value)}
              onBlur={blur('email')}
            />
            {showError('email') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.customer_email.trim()) && (
              <p className="field-error" id="email-error">
                {form.customer_email.trim() === '' ? 'Email is required.' : 'Enter a valid email, like name@example.com.'}
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="phone">
              Phone<span aria-hidden="true"> *</span>
            </label>
            <input
              id="phone"
              type="tel"
              required
              aria-required="true"
              aria-describedby={
                form.customer_phone.trim() === '' && showError('phone') ? 'phone-error' : undefined
              }
              value={form.customer_phone}
              onChange={(e) => set('customer_phone', e.target.value)}
              onBlur={blur('phone')}
              placeholder="+1 (246) ..."
            />
            {form.customer_phone.trim() === '' && showError('phone') && (
              <p className="field-error" id="phone-error">
                Phone is required.
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="notes">Notes (optional)</label>
            <textarea
              id="notes"
              rows={3}
              value={form.notes}
              onChange={(e) => set('notes', e.target.value)}
              placeholder="Luggage, flight number, accessibility needs…"
            />
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="card">
          <h3>Review your booking</h3>
          <p>
            <strong>Service:</strong> {selectedService?.name} —{' '}
            {priceLabel(selectedService)}
          </p>
          <p>
            <strong>Trip:</strong> {form.pickup_location} → {form.dropoff_location}
          </p>
          <p>
            <strong>When:</strong>{' '}
            {formatTripWhen(form.trip_date, form.trip_time)}
            {form.return_trip ? ' (return trip included)' : ''}
          </p>
          <p>
            <strong>Passengers:</strong> {form.passengers}
          </p>
          <p>
            <strong>Name:</strong> {form.customer_name} · {form.customer_email} ·{' '}
            {form.customer_phone}
          </p>
          {effectiveNotes() && (
            <p>
              <strong>Notes:</strong> {effectiveNotes()}
            </p>
          )}
          <div className="field">
            <label>
              <input
                type="checkbox"
                style={{ width: 'auto', marginRight: '0.5rem' }}
                required
                aria-required="true"
                aria-describedby={
                  termsAccepted || !showError('terms') ? undefined : 'terms-error'
                }
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                onBlur={blur('terms')}
              />
              I accept the{' '}
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  setView('terms');
                }}
              >
                Terms &amp; Conditions
              </a>{' '}
              and{' '}
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  setView('privacy');
                }}
              >
                Privacy Policy
              </a>
              <span aria-hidden="true"> *</span>
            </label>
            {!termsAccepted && showError('terms') && (
              <p className="field-error" id="terms-error">
                Acceptance is required.
              </p>
            )}
          </div>
        </div>
      )}

      {step === 5 && confirmed && (
        <div className="card">
          <h2>Booking request received</h2>
          <p>
            Reference: <strong>{confirmed.booking_id}</strong>
          </p>
          <p>
            {selectedService?.name} —{' '}
            {formatTripWhen(confirmed.trip_date, confirmed.trip_time)},{' '}
            {confirmed.passengers} passenger(s).
          </p>
          <p className="muted">
            This is a request, not a confirmed booking. Bryan &amp; Marcia review
            it and quote your rate before anything is agreed.
          </p>
          {confirmed.email_sent && (
            <p className="muted">We&apos;ve emailed the request to Waymaker.</p>
          )}
          <p>
            Prefer WhatsApp? Send it to Marcia on {WHATSAPP_DISPLAY}:{' '}
            <a
              href={buildWhatsappUrl(confirmed.booking_id, form, services)}
              target="_blank"
              rel="noreferrer"
            >
              Open WhatsApp request
            </a>
          </p>
          <button onClick={() => setView('landing')}>Back to home</button>
        </div>
      )}

      {step < 5 && helperText && (
        <p className="form-helper" id="step-helper" role="status">
          {helperText}
        </p>
      )}

      {step < 5 && (
        <div className="nav">
          <button
            type="button"
            className="secondary"
            onClick={() => { setAttempted(false); step === 0 ? setView('landing') : setStep(step - 1); }}
          >
            Back
          </button>
          {step < 4 ? (
            <button
              type="button"
              onClick={() => {
                if (!canContinue()) {
                  setAttempted(true);
                  window.setTimeout(() => document.querySelector<HTMLElement>('.field-error')?.previousElementSibling?.querySelector<HTMLElement>('input,textarea,select')?.focus(), 0);
                  return;
                }
                setAttempted(false);
                setStep(step + 1);
              }}
              aria-describedby={helperText ? 'step-helper' : undefined}
            >
              Next
            </button>
          ) : (
            <button
              type="button"
              onClick={() => { if (!canContinue()) { setAttempted(true); return; } submit(); }}
              disabled={submitting}
              aria-describedby={helperText ? 'step-helper' : undefined}
            >
              {submitting ? 'Sending…' : 'Send booking request'}
            </button>
          )}
        </div>
      )}

      <Footer setView={setView} onBookNow={startBooking} />
    </div>
  );
}

function Footer({
  setView,
  onBookNow,
}: {
  setView: (v: View) => void;
  onBookNow: () => void;
}) {
  const goToSection =
    (id: string) => (e: MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      setView('landing');
      // The landing view needs a beat to render before the section exists.
      window.setTimeout(() => {
        document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    };
  const goToView = (v: View) => (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    setView(v);
  };
  return (
    <footer className="footer">
      <div className="footer-inner">
        <div className="footer-col">
          <p className="footer-brand-name">Waymaker Taxi Services</p>
          <p>
            Family-run taxi and island tours with Bryan &amp; Marcia — one
            13-seat air-conditioned van, ZM 995. &ldquo;Our love to serving
            you is unfailing.&rdquo;
          </p>
        </div>
        <div className="footer-col">
          <h4>Explore</h4>
          <a href="#services" onClick={goToSection('services')}>
            Services &amp; Transfers
          </a>
          <a href="#tour" onClick={goToSection('tour')}>
            Island Tour
          </a>
          <a href="#plan-your-tour" onClick={goToSection('plan-your-tour')}>
            Plan Your Tour
          </a>
          <a href="#how-it-works" onClick={goToSection('how-it-works')}>
            How It Works
          </a>
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              onBookNow();
            }}
          >
            Book a Ride
          </a>
        </div>
        <div className="footer-col">
          <h4>Contact</h4>
          <a href="mailto:waymakertaxiservices@gmail.com">
            waymakertaxiservices@gmail.com
          </a>
          <a href="https://www.instagram.com/waymakertaxiservice_995">
            @waymakertaxiservice_995
          </a>
        </div>
      </div>
      <div className="footer-bottom">
        <span>© 2026 Waymaker Taxi Services</span>
        <span>
          <a href="#" onClick={goToView('privacy')}>
            Privacy Policy
          </a>
          <a href="#" onClick={goToView('terms')}>
            Terms of Service
          </a>
        </span>
      </div>
    </footer>
  );
}
