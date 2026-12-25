import { useState } from "react";

const key = (planId: number) => `rp.startHere.dismissed.${planId}`;

function wasDismissed(planId: number): boolean {
  try {
    return localStorage.getItem(key(planId)) === "1";
  } catch {
    return false;
  }
}

/** Orientation card for a plan's first minute: run, read the headline, make it yours. Shown only
 * while the plan has no saved versions of its own and the user has not dismissed it. */
export default function StartHere({
  planId,
  hasVersions,
  onRun,
  onOpenTab,
  running = false,
}: {
  planId: number;
  hasVersions: boolean;
  onRun: () => void;
  onOpenTab: (tab: string) => void;
  running?: boolean;
}) {
  const [dismissed, setDismissed] = useState(() => wasDismissed(planId));
  if (hasVersions || dismissed) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(key(planId), "1");
    } catch {
      // Storage unavailable: the card just hides for this visit.
    }
    setDismissed(true);
  };

  return (
    <section className="start-here" aria-labelledby="start-here-heading">
      <div className="start-here-head">
        <h3 id="start-here-heading">Start here</h3>
        <button
          type="button"
          className="secondary"
          aria-label="Dismiss start here"
          onClick={dismiss}
        >
          Dismiss
        </button>
      </div>
      <ol>
        <li>
          <button type="button" onClick={onRun} disabled={running}>
            Run your first projection
          </button>{" "}
          The year-by-year table, charts and cliff warnings fill in below.
        </li>
        <li>
          <button type="button" className="link" onClick={() => onOpenTab("overview")}>
            Read the headline numbers
          </button>{" "}
          Net to heirs, ending balance, lifetime tax and whether the plan is funded. A shortfall
          headline says when it starts.
        </li>
        <li>
          <strong>Make it yours, then save a version.</strong> Edit household, accounts and spending
          on the Inputs tabs; Save version keeps a snapshot you can compare and restore.
        </li>
      </ol>
    </section>
  );
}
