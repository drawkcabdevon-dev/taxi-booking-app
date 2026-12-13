import { useState } from 'react';
import { TOUR_STOPS } from './tourStops';
import { createBooking } from '../services/api';

/**
 * Plan Your Tour — the tour planner.
 *
 * Visitors pick the spots they want to see in advance, choose their dates
 * and party size, and send the plan in as a request. Bryan & Marcia
 * review it, quote the rate and confirm by email or phone. Submits
 * through the same POST /api/bookings endpoint as the booking form
 * (service: island-tour, chosen stops in the notes). If the submit
 * fails, the visitor gets an honest error and a WhatsApp handoff with
 * the plan filled in — never a made-up reference.
 */

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

type SubmitState =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'booked'; reference: string }
  | { status: 'error'; whatsappUrl: string };

export default function PlanYourTour() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [tourDate, setTourDate] = useState('');
  const [passengers, setPassengers] = useState(2);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [extraNotes, setExtraNotes] = useState('');
  const [submit, setSubmit] = useState<SubmitState>({ status: 'idle' });

  const toggleStop = (stopName: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(stopName)) next.delete(stopName);
      else next.add(stopName);
      return next;
    });

  const selectAll = () =>
    setSelected(new Set(TOUR_STOPS.map((s) => s.name)));
  const clearAll = () => setSelected(new Set());

  const valid =
    selected.size >= 1 &&
    tourDate !== '' &&
    passengers >= 1 &&
    passengers <= 13 &&
    name.trim().length >= 2 &&
    email.includes('@') &&
    phone.trim().length >= 7;

  const submitPlan = async () => {
    if (!valid || submit.status === 'sending') return;
    setSubmit({ status: 'sending' });
    const stops = TOUR_STOPS.filter((s) => selected.has(s.name)).map(
      (s) => s.name,
    );
    const notes = [
      `Planned stops: ${stops.join(', ')}.`,
      'Tour plan request — please quote the rate and confirm.',
      extraNotes.trim(),
    ]
      .filter(Boolean)
      .join(' ');
    try {
      const res = await createBooking({
        service_id: 'island-tour',
        pickup_location: 'Island tour — pickup to be arranged',
        dropoff_location: 'Island tour — planned stops',
        trip_date: tourDate,
        trip_time: '09:00',
        passengers,
        customer_name: name.trim(),
        customer_email: email.trim(),
        customer_phone: phone.trim(),
        notes,
      });
      setSubmit({ status: 'booked', reference: res.booking_id });
    } catch {
      // Nothing was sent — say so plainly and hand the plan to WhatsApp
      // with the details filled in, addressed to Marcia's business line.
      const text = [
        `Hi Marcia, I'd like to plan an island tour.`,
        `Stops: ${stops.join(', ')}`,
        `Date: ${tourDate} · Passengers: ${passengers}`,
        `Name: ${name.trim()} · Email: ${email.trim()} · Phone: ${phone.trim()}`,
        extraNotes.trim(),
      ]
        .filter(Boolean)
        .join('\n');
      setSubmit({
        status: 'error',
        whatsappUrl: `https://wa.me/12462397278?text=${encodeURIComponent(text)}`,
      });
    }
  };

  const chosenNames = TOUR_STOPS.filter((s) => selected.has(s.name)).map(
    (s) => s.name,
  );

  return (
    <section id="plan-your-tour" className="section plan-section">
      <div className="plan-panel">
        <div className="section-header">
          <h2>Plan your tour</h2>
          <p className="section-subhead">
            Pick the spots you want to see and the date you&apos;re looking
            at. Bryan &amp; Marcia review the plan, quote the rate and
            confirm by email or phone.
          </p>
        </div>

        {submit.status === 'booked' ? (
          <div className="plan-confirm">
            <h3>Your tour plan is in</h3>
            <p>
              Reference: <strong>{submit.reference}</strong>
            </p>
            <p>
              {chosenNames.join(', ')} — {tourDate}, {passengers} passenger(s).
            </p>
            <p className="muted">
              This is a request, not a confirmed tour. Bryan &amp; Marcia review
              it, quote the rate and confirm the details by email or phone.
            </p>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setSubmit({ status: 'idle' });
                setSelected(new Set());
                setTourDate('');
                setExtraNotes('');
              }}
            >
              Plan another tour
            </button>
          </div>
        ) : (
          <>
            <div className="plan-step">
              <div className="plan-step-head">
                <h3>
                  <span className="plan-step-num">1</span> Choose your stops
                </h3>
                <span className="plan-step-actions">
                  <button type="button" className="plan-link" onClick={selectAll}>
                    Select all
                  </button>
                  {' · '}
                  <button type="button" className="plan-link" onClick={clearAll}>
                    Clear
                  </button>
                </span>
              </div>
              <div className="plan-stops">
                {TOUR_STOPS.map((stop) => {
                  const on = selected.has(stop.name);
                  return (
                    <button
                      key={stop.name}
                      type="button"
                      className={`plan-stop${on ? ' selected' : ''}`}
                      aria-pressed={on}
                      onClick={() => toggleStop(stop.name)}
                    >
                      <span
                        className="plan-stop-photo"
                        style={{ backgroundImage: `url(${stop.image})` }}
                        role="img"
                        aria-label={stop.alt}
                      />
                      <span className="plan-stop-name">{stop.name}</span>
                      <span className="plan-stop-check" aria-hidden="true">
                        {on ? '✓' : '+'}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="plan-count">
                {selected.size === 0
                  ? 'Tap the stops you want on your tour.'
                  : `${selected.size} stop${selected.size === 1 ? '' : 's'} chosen: ${chosenNames.join(', ')}`}
              </p>
            </div>

            <div className="plan-step">
              <h3>
                <span className="plan-step-num">2</span> When &amp; how many
              </h3>
              <div className="plan-row">
                <div className="field">
                  <label htmlFor="plan-date">Tour date</label>
                  <input
                    id="plan-date"
                    type="date"
                    min={todayIso()}
                    value={tourDate}
                    onChange={(e) => setTourDate(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="plan-passengers">
                    Passengers (max 13)
                  </label>
                  <input
                    id="plan-passengers"
                    type="number"
                    min={1}
                    max={13}
                    value={passengers}
                    onChange={(e) => setPassengers(Number(e.target.value))}
                  />
                </div>
              </div>
            </div>

            <div className="plan-step">
              <h3>
                <span className="plan-step-num">3</span> Your details
              </h3>
              <div className="plan-row">
                <div className="field">
                  <label htmlFor="plan-name">Full name</label>
                  <input
                    id="plan-name"
                    name="name"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Your name"
                  />
                </div>
                <div className="field">
                  <label htmlFor="plan-email">Email</label>
                  <input
                    id="plan-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    spellCheck={false}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                  />
                </div>
                <div className="field">
                  <label htmlFor="plan-phone">Phone</label>
                  <input
                    id="plan-phone"
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    inputMode="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+1 (246) ..."
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="plan-notes">
                  Anything else? (optional)
                </label>
                <textarea
                  id="plan-notes"
                  rows={2}
                  value={extraNotes}
                  onChange={(e) => setExtraNotes(e.target.value)}
                  placeholder="Extra stops, accessibility needs, a second date if the first is full…"
                />
              </div>
            </div>

            {submit.status === 'error' && (
              <div className="error" role="alert">
                <p>
                  Your plan didn&apos;t go through — nothing was sent. Try
                  again, or send it to Marcia on WhatsApp with the details
                  filled in:
                </p>
                <a
                  href={submit.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Send my tour plan on WhatsApp
                </a>
              </div>
            )}

            <button
              type="button"
              className="plan-submit"
              onClick={submitPlan}
              disabled={!valid || submit.status === 'sending'}
            >
              {submit.status === 'sending'
                ? 'Sending your plan…'
                : 'Send my tour plan'}
            </button>
            <p className="plan-fineprint">
              {valid
                ? 'No payment now. Bryan & Marcia review your plan, quote the rate and confirm by email or phone.'
                : 'Choose at least one stop, a date and your details to send your plan.'}
            </p>
          </>
        )}
      </div>
    </section>
  );
}
