import type { CostNotice } from "./costWarnings";

const LABEL: Record<CostNotice["key"], string> = {
  "location-no-timeline": "Location timeline notice",
  "home-tax-not-calculated": "Home property tax notice",
  "escrow-double-count": "Escrow double-count notice",
  "escrow-after-payoff": "Escrow after payoff notice",
};

/** Warnings about costs the planner leaves out or counts twice, one note each. */
export default function CostNotices({ notices }: { notices: CostNotice[] }) {
  return (
    <>
      {notices.map((n) => (
        <p key={n.key} className="warn" role="note" aria-label={LABEL[n.key]}>
          ⚠ {n.text}
          {n.detail ? ` ${n.detail}` : ""}
        </p>
      ))}
    </>
  );
}
