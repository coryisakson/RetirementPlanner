import Drawer from "./Drawer";
import type { IssueRow } from "./issues";

function Rows({ rows, label }: { rows: IssueRow[]; label: string }) {
  return (
    <ul className="issue-list" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key} className="issue-row" data-testid="issue-row">
          <strong className="issue-label">
            {r.severity && (
              <span className={`issue-severity ${r.severity.toLowerCase()}`}>{r.severity}</span>
            )}{" "}
            {r.label}
          </strong>
          <span className="issue-message">{r.message}</span>
          {r.go && (
            <button type="button" className="link" onClick={r.go}>
              {r.goLabel ?? "Go to field"}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The issues fly-out: every validation error and projection warning in readable form, grouped.
 * Non-modal (a Drawer), so the page stays usable while it is open. */
export default function IssuesPanel({
  errors,
  warnings,
  onClose,
  onRecommendations,
}: {
  errors: IssueRow[];
  warnings: IssueRow[];
  onClose: () => void;
  onRecommendations: () => void;
}) {
  return (
    <Drawer title="Issues" onClose={onClose}>
      {errors.length === 0 && warnings.length === 0 && (
        <>
          <p className="ov-ok">✓ No issues</p>
          <button type="button" className="link" onClick={onRecommendations}>
            Open recommendations
          </button>
        </>
      )}
      {errors.length > 0 && (
        <section aria-label="Fix these first">
          <h4>Fix these first ({errors.length})</h4>
          <Rows rows={errors} label="Errors" />
        </section>
      )}
      {warnings.length > 0 && (
        <section aria-label="Heads up">
          <h4>Heads up ({warnings.length})</h4>
          <Rows rows={warnings} label="Warnings" />
        </section>
      )}
    </Drawer>
  );
}
