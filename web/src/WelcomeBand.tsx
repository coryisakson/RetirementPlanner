/** The home page's welcome band: a time-of-day greeting, a headline for the list's state, and a
 * decorative sun-over-hills drawing (inline SVG, hidden from assistive tech). The greeting comes
 * from the browser clock on render; nothing is stored or fetched. */

/** "loading" also covers a failed list: the band never waits on the plans. */
export type BandState = "loading" | "first" | "returning" | "archived";

/** 05:00–11:59 morning, 12:00–17:59 afternoon, otherwise evening (local time). */
export function greeting(now: Date): string {
  const h = now.getHours();
  if (h >= 5 && h < 12) return "Good morning";
  if (h >= 12 && h < 18) return "Good afternoon";
  return "Good evening";
}

const COPY: Record<BandState, { headline: string; sub: string }> = {
  loading: {
    headline: "Welcome to your retirement plans.",
    sub: "Everything stays on your own server.",
  },
  first: {
    headline: "Let’s sketch your retirement, one year at a time.",
    sub: "See how savings, taxes and Social Security play out — and which choices leave the most for you and your family.",
  },
  returning: {
    headline: "Welcome back. Your plans are right where you left them.",
    sub: "Everything stays on your own server.",
  },
  archived: {
    headline: "Welcome back. All your plans are tucked away in the archive.",
    sub: "Everything stays on your own server.",
  },
};

export default function WelcomeBand({ state, now = new Date() }: { state: BandState; now?: Date }) {
  const { headline, sub } = COPY[state];
  return (
    <section className="welcome-band" aria-labelledby="welcome-title">
      <div className="welcome-text">
        <p className="welcome-eyebrow">{state === "first" ? "Welcome" : greeting(now)}</p>
        <h2 id="welcome-title">{headline}</h2>
        <p className="welcome-sub">{sub}</p>
      </div>
      <svg className="welcome-sun" viewBox="188 4 148 118" aria-hidden="true" focusable="false">
        <g stroke="var(--home-sun)" strokeWidth="3" strokeLinecap="round" opacity="0.7">
          <line x1="262" y1="22" x2="262" y2="8" />
          <line x1="222" y1="38" x2="212" y2="28" />
          <line x1="302" y1="38" x2="312" y2="28" />
          <line x1="206" y1="74" x2="192" y2="74" />
          <line x1="318" y1="74" x2="332" y2="74" />
        </g>
        <circle cx="262" cy="80" r="40" fill="var(--home-sun)" />
      </svg>
      <svg
        className="welcome-hills"
        viewBox="0 80 352 70"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M0 120 C70 82 140 92 200 112 S310 96 352 86 V150 H0Z" fill="var(--home-hill-1)" />
        <path
          d="M0 138 C90 108 180 116 250 134 S330 124 352 118 V150 H0Z"
          fill="var(--home-hill-2)"
        />
      </svg>
    </section>
  );
}
