import type { CostNotice } from "./costWarnings";

const LABEL: Record<CostNotice["key"], string> = {
  "timeline-from-location": "Location timeline note",
  "home-tax-not-calculated": "Home property tax notice",
  "escrow-replaces-home-tax": "Escrow property tax note",
  "ownership-after-payoff": "Ownership costs after payoff note",
};

/** Notes on how housing and location inputs are counted: a warning (⚠) when a cost is left
 * out, a plain note otherwise. */
export default function CostNotices({ notices }: { notices: CostNotice[] }) {
  return (
    <>
      {notices.map((n) => (
        <p
          key={n.key}
          className={n.level === "warn" ? "warn" : "muted help"}
          role="note"
          aria-label={LABEL[n.key]}
        >
          {n.level === "warn" ? "⚠ " : ""}
          {n.text}
          {n.detail ? ` ${n.detail}` : ""}
        </p>
      ))}
    </>
  );
}
