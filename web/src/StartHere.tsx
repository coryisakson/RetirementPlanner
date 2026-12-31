import { useStoredFlag } from "./Tabs";

/** Orientation card for a plan's first minute: results, headline, make it yours. Shown only
 * while the plan has no saved versions of its own and the user has not dismissed it. The
 * projection runs automatically on open (and re-runs on input edits), so the card describes
 * that instead of offering a redundant Run button. */
export default function StartHere({
  planId,
  hasVersions,
  onOpenTab,
}: {
  planId: number;
  hasVersions: boolean;
  onOpenTab: (tab: string) => void;
}) {
  const [dismissed, setDismissed] = useStoredFlag(`startHere.dismissed.${planId}`, false);
  if (hasVersions || dismissed) return null;

  const dismiss = () => setDismissed(true);

  return (
    <section className="start-here" aria-labelledby="start-here-heading">
      <div className="start-here-head">
        <h2 id="start-here-heading">Start here</h2>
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
          <strong>Results fill in automatically.</strong> The projection runs as soon as the plan
          opens and re-runs when you edit an input — the year-by-year table, charts and cliff
          warnings are below.
        </li>
        <li>
          <strong>Read the headline numbers.</strong> Net to heirs, lifetime tax and whether the
          plan is funded (
          <button type="button" className="link" onClick={() => onOpenTab("overview")}>
            Overview
          </button>
          ).
        </li>
        <li>
          <strong>Make it yours, then save a version.</strong> Edit household, accounts and spending
          on the Inputs tabs; Save version keeps a snapshot you can compare and restore.
        </li>
      </ol>
    </section>
  );
}
