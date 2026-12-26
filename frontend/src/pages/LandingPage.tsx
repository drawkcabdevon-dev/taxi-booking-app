import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Service } from '../services/api';
import { SERVICE_IMAGES } from '../components/serviceImages';
import vanFront from '../assets/van-front.jpg';
import { TOUR_STOPS, type TourStop } from '../components/tourStops';
import PlanYourTour from '../components/PlanYourTour';
import WelcomeSignDesigner from '../components/WelcomeSignDesigner';
import CateringMenu from '../components/CateringMenu';

interface Props {
  services: Service[];
  onBookNow: () => void;
  onBookAirportWithSign: (sign: string) => void;
}

// Per-service presentation for the landing cards. Keyed by service id;
// services without an entry render plainly with a generic link. Only the
// island tour carries a badge — the other cards' facts are in their copy.
const SERVICE_META: Record<
  string,
  { badge?: string; link: string; href?: string }
> = {
  'airport-transfer': { link: 'Request transfer' },
  'island-tour': { badge: 'Most popular', link: 'See the tour', href: '#tour' },
  'other-function': { link: 'Request private hire' },
};

function priceLabel(service: Service): string | null {
  if (service.rate_tbd || service.price_bbd === null) return null;
  return `Bds$${service.price_bbd.toFixed(2)} ${service.pricing_basis}`;
}

// Small inline SVG icon (24×24 stroke icons, currentColor).
function Icon({
  children,
  size = 18,
}: {
  children: ReactNode;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const ICONS = {
  pin: (
    <>
      <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
      <circle cx="12" cy="10" r="3" />
    </>
  ),
  chevronLeft: <path d="M15 18l-6-6 6-6" />,
  chevronRight: <path d="M9 18l6-6-6-6" />,
  mail: (
    <>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 6-10 7L2 6" />
    </>
  ),
  instagram: (
    <>
      <rect x="2" y="2" width="20" height="20" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </>
  ),
};

const HOW_STEPS = [
  {
    title: 'Pick a service',
    text: 'Airport transfer, guided island tour, or private hire for your family or group.',
  },
  {
    title: 'Tell us the trip',
    text: 'Pickup, drop-off, date, time and how many are travelling — plus your flight number if you have one.',
  },
  {
    title: 'Bryan & Marcia confirm',
    text: 'They review your request, quote the rate, and confirm by email or phone. Nothing is booked until they do.',
  },
];

// One tour stop as a flip card: photo + name on the front, the description
// and a "Learn more" link on the back. Click, tap, Enter or Space flips it;
// the link stops propagation so following it never re-flips the card.
function TourStopCard({ stop, num }: { stop: TourStop; num: number }) {
  const [flipped, setFlipped] = useState(false);
  const toggle = () => setFlipped((f) => !f);
  return (
    <div
      className={`flip-card${flipped ? ' flipped' : ''}`}
      role="button"
      tabIndex={0}
      aria-pressed={flipped}
      aria-label={`${stop.name} — flip card, tap for details`}
      onClick={toggle}
      onKeyDown={(e) => {
        // Let the "Learn more" link handle its own keys.
        if ((e.target as HTMLElement).closest('a')) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      }}
    >
      <div className="flip-card-inner">
        {/* Photo as a background image, not an <img>: Safari mis-sizes
            object-fit images inside 3D-transformed faces (on iPhone the
            photo rendered at ~40% of the card width). Backgrounds with
            cover sizing render full-bleed in every browser. */}
        <div
          className="flip-face flip-front"
          style={{ backgroundImage: `url(${stop.image})` }}
          role="img"
          aria-label={stop.alt}
        >
          <div className="flip-front-label">
            <span className="tour-stop-num">{num}</span>
            <h4>{stop.name}</h4>
            <span className="flip-hint">Details</span>
          </div>
        </div>
        <div className="flip-face flip-back">
          <span className="tour-stop-num">{num}</span>
          <h4>{stop.name}</h4>
          <p>{stop.blurb}</p>
          {stop.link && (
            <a
              href={stop.link}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
            >
              Learn more →
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

// The 8 stops in a single horizontally scrolling row, so the section takes
// no more vertical room than one card. Dot indicators below the cards (all
// widths) show there is more to see and jump straight to a stop; arrow
// buttons flank the row on desktop and sit with the dots on mobile.
// Swipe/scroll works natively on touch. The active dot follows the scroll.
function TourStopsCarousel() {
  const trackRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);

  // Width of one card plus the 1rem gap, measured from the live layout so
  // arrows and dots land on the same stops at every viewport width.
  const cardStep = () => {
    const track = trackRef.current;
    if (!track) return 276;
    const card = track.querySelector('.flip-card');
    return (card?.getBoundingClientRect().width ?? 260) + 16;
  };

  const scrollBehavior = (): ScrollBehavior =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth';

  const scrollStops = (dir: number) => {
    trackRef.current?.scrollBy({
      left: dir * cardStep(),
      behavior: scrollBehavior(),
    });
  };

  const scrollToStop = (index: number) => {
    trackRef.current?.scrollTo({
      left: index * cardStep(),
      behavior: scrollBehavior(),
    });
  };

  const onTrackScroll = () => {
    const track = trackRef.current;
    if (!track) return;
    const index = Math.round(track.scrollLeft / cardStep());
    const clamped = Math.max(0, Math.min(TOUR_STOPS.length - 1, index));
    setActive((prev) => (prev === clamped ? prev : clamped));
  };

  return (
    <div className="tour-carousel">
      <div className="tour-track-row">
        <button
          type="button"
          className="carousel-arrow carousel-arrow-side"
          aria-label="Previous tour stops"
          onClick={() => scrollStops(-1)}
        >
          <Icon size={20}>{ICONS.chevronLeft}</Icon>
        </button>
        <div
          className="tour-stops"
          ref={trackRef}
          role="region"
          aria-label="Island tour stops"
          onScroll={onTrackScroll}
        >
          {TOUR_STOPS.map((stop, i) => (
            <TourStopCard key={stop.name} stop={stop} num={i + 1} />
          ))}
        </div>
        <button
          type="button"
          className="carousel-arrow carousel-arrow-side"
          aria-label="Next tour stops"
          onClick={() => scrollStops(1)}
        >
          <Icon size={20}>{ICONS.chevronRight}</Icon>
        </button>
      </div>
      <div className="tour-carousel-controls">
        <button
          type="button"
          className="carousel-arrow carousel-arrow-inline"
          aria-label="Previous tour stops"
          onClick={() => scrollStops(-1)}
        >
          <Icon size={20}>{ICONS.chevronLeft}</Icon>
        </button>
        <div className="tour-dots" aria-label="Tour stops">
          {TOUR_STOPS.map((stop, i) => (
            <button
              key={stop.name}
              type="button"
              className={`tour-dot${i === active ? ' active' : ''}`}
              aria-label={`Go to stop ${i + 1}: ${stop.name}`}
              aria-current={i === active}
              onClick={() => scrollToStop(i)}
            />
          ))}
        </div>
        <button
          type="button"
          className="carousel-arrow carousel-arrow-inline"
          aria-label="Next tour stops"
          onClick={() => scrollStops(1)}
        >
          <Icon size={20}>{ICONS.chevronRight}</Icon>
        </button>
      </div>
    </div>
  );
}

export default function LandingPage({
  services,
  onBookNow,
  onBookAirportWithSign,
}: Props) {
  // Scroll reveals: content is readable by default; only when
  // IntersectionObserver exists and motion is welcome do sections
  // start offset and fade/slide in once as they enter view.
  useEffect(() => {
    if (
      typeof IntersectionObserver === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    const targets = document.querySelectorAll(
      '.section-header, .svc-card, .tour-panel, .plan-panel, ' +
        '.sign-panel, .cater-panel, .how-card, .cta-band',
    );
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' },
    );
    targets.forEach((el) => {
      el.classList.add('reveal');
      observer.observe(el);
    });
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <header className="topnav">
        <div className="topnav-inner">
          <a className="topnav-brand" href="#top">
            Waymaker Taxi Services
          </a>
          <nav className="topnav-links" aria-label="Sections">
            <a href="#services">Services</a>
            <a href="#tour">Island Tour</a>
            <a href="#plan-your-tour">Plan Your Tour</a>
            <a href="#how-it-works">How It Works</a>
          </nav>
          <button className="topnav-cta" onClick={onBookNow}>
            Book Now
          </button>
        </div>
      </header>

      <section className="hero" id="top">
        <img
          className="hero-image"
          src={vanFront}
          alt="The Waymaker 13-seat air-conditioned van, ZM 995"
          fetchPriority="high"
        />
        <div className="hero-content">
          <div className="hero-card">
            <p className="hero-kicker">
              Family owned &amp; operated by Bryan &amp; Marcia · ZM 995
            </p>
            <h1>
              Barbados,
              <br />
              <em>on your schedule.</em>
            </h1>
            <p className="hero-subhead">
              Island tours, airport pick-ups and private hire in a 13-seat
              air-conditioned van. Send a request online — Bryan &amp; Marcia
              review it and quote your rate.
            </p>
            <div className="hero-actions">
              <button className="hero-cta" onClick={onBookNow}>
                Request a ride
              </button>
              <a className="hero-secondary" href="#tour">
                <Icon size={16}>{ICONS.pin}</Icon> Explore the island tour
              </a>
            </div>
          </div>
        </div>
      </section>

      <div className="container">
        <section id="services" className="section">
          <div className="section-header">
            <h2>Friendly, reliable island transportation</h2>
            <p className="section-subhead">
              Bryan behind the wheel, Marcia coordinating. Rates are quoted
              on request for every trip.
            </p>
          </div>
          <div className="grid svc-grid">
            {services.map((service) => {
              const image = SERVICE_IMAGES[service.id];
              const meta = SERVICE_META[service.id];
              const note =
                service.extras.length > 0
                  ? service.extras.join(' · ')
                  : 'Up to 13 passengers';
              const price = priceLabel(service);
              return (
                <article key={service.id} className="svc-card">
                  <div className="svc-card-media">
                    {image && (
                      <img
                        src={image.src}
                        alt={image.alt}
                        loading="lazy"
                        decoding="async"
                      />
                    )}
                    {meta?.badge && (
                      <span className="svc-badge">{meta.badge}</span>
                    )}
                  </div>
                  <div className="svc-card-body">
                    <h3>{service.name}</h3>
                    <p>{service.description}</p>
                    <div className="svc-footer">
                      <span className="svc-note">
                        {price ? `${price} · ${note}` : note}
                      </span>
                      {meta?.href ? (
                        <a className="svc-link" href={meta.href}>
                          {meta.link}
                        </a>
                      ) : (
                        <button
                          type="button"
                          className="svc-link"
                          onClick={onBookNow}
                        >
                          {meta?.link ?? 'Request a ride'}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <WelcomeSignDesigner onBookWithSign={onBookAirportWithSign} />

        <section id="tour" className="section">
          <div className="tour-panel">
            <div className="tour-head">
              <div>
                <h2>A day around Barbados with Bryan</h2>
                <p className="tour-intro">
                  A guided day around Barbados with Bryan, from Historic
                  Bridgetown to the east coast.
                </p>
              </div>
              <aside className="tour-callout">
                <div>
                  <h3>Snacks &amp; Marcia&apos;s rum punch included</h3>
                  <p>
                    Good Time corn curls, peanuts, cashews and raisin &amp; nut
                    mix — proper Bajan snacks — plus Marcia&apos;s rum punch,
                    served along the way.
                  </p>
                </div>
              </aside>
            </div>
            <h3 className="tour-stops-heading">Eight stops around the island</h3>
            <TourStopsCarousel />
            <div className="tour-flex">
              <div className="tour-flex-text">
                <div>
                  <strong>The route bends to you</strong>
                  <p>
                    More beach time, an extra photo stop, a family visit on
                    the way — tell Bryan and the day adjusts.
                  </p>
                </div>
              </div>
              <button onClick={onBookNow}>Request this tour</button>
            </div>
          </div>
        </section>

        <CateringMenu />

        <PlanYourTour />

        <section id="how-it-works" className="section">
          <div className="section-header">
            <h2>How it works</h2>
            <p className="section-subhead">
              Every trip starts as a request. Bryan &amp; Marcia quote the
              rate and confirm with you directly.
            </p>
          </div>
          <ol className="grid how-steps">
            {HOW_STEPS.map((s, i) => (
              <li key={s.title} className="how-card">
                <span className="how-num" aria-hidden="true">
                  {i + 1}
                </span>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="section">
          <div className="cta-band">
            <h2>Ready to explore Barbados with Bryan &amp; Marcia?</h2>
            <p className="cta-copy">
              Send a request for an airport pick-up, an island tour or
              private hire. Bryan &amp; Marcia review it, quote your rate and
              confirm by email or phone.
            </p>
            <button className="cta-button" onClick={onBookNow}>
              Request a ride
            </button>
            <div className="cta-contacts">
              <div className="cta-contact">
                <span className="cta-contact-icon">
                  <Icon size={18}>{ICONS.mail}</Icon>
                </span>
                <span className="cta-contact-text">
                  <small>Email</small>
                  <a href="mailto:waymakertaxiservices@gmail.com">
                    waymakertaxiservices@gmail.com
                  </a>
                </span>
              </div>
              <div className="cta-contact">
                <span className="cta-contact-icon">
                  <Icon size={18}>{ICONS.instagram}</Icon>
                </span>
                <span className="cta-contact-text">
                  <small>Instagram</small>
                  <a href="https://www.instagram.com/waymakertaxiservice_995">
                    @waymakertaxiservice_995
                  </a>
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
