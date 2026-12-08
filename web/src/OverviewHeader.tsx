import type { ReactNode } from "react";
import type { ProjectionResult } from "./api";
import { money } from "./format";

export type RunStatus = "calculating" | "updated" | "error";

export interface OverviewHeaderProps {
  /** The editor's live projection result; null until one has run. */
  result: ProjectionResult | null;
  /** Show real (start-year) dollars instead of nominal. */
  real: boolean;
  status: RunStatus;
  /** The server answered the last run from its cache (shown next to "Updated"). */
  cached?: boolean;
  /** Inputs differ from the saved version. */
  dirty: boolean;
  /** Validation errors across the input tabs, plus warnings the plan raised. */
  issues: number;
  onOpenIssues: () => void;
  /** Runs the projection again. The Re-run button shows only after an error or when `stale`. */
  onRerun?: () => void;
  /** The inputs changed and the (debounced) run has not returned yet. */
  stale?: boolean;
  /** The "Menu" button that opens the navigation drawer on narrow screens. */
  menu?: ReactNode;
}

const STATUS_LABEL: Record<RunStatus, string> = {
  calculating: "Calculating...",
  updated: "Updated",
  error: "Error",
};

function Metric({ name, label, children }: { name: string; label: string; children: ReactNode }) {
  return (
    <div className="ov-metric" aria-label={name} title={name} role="group">
      <span className="ov-label" aria-hidden="true">
        {label}
      </span>
      <span className="ov-value">{children}</span>
    </div>
  );
}

/** Pinned at the top of every plan page: the live headline of the projection being edited. */
export default function OverviewHeader({
  result,
  real,
  status,
  cached = false,
  dirty,
  issues,
  onOpenIssues,
  onRerun,
  stale = false,
  menu,
}: OverviewHeaderProps) {
  const s = result?.summary;
  const units = real ? "real (start-year) dollars" : "nominal dollars";
  const dollars = (v: string | null | undefined) => (v == null ? "-" : money(Number(v)));
  const shortfall = s?.shortfall_years.length ?? 0;
  const funded = !result
    ? "-"
    : shortfall > 0
      ? `Shortfall in ${shortfall} year${shortfall === 1 ? "" : "s"}`
      : `Funded through ${result.end_year}`;
  const showCached = cached && status === "updated";
  const showRerun = !!onRerun && (status === "error" || stale);
  return (
    <section className="overview-header" aria-label="Plan overview">
      {menu}
      <div className="ov-metrics">
        <Metric
          name={`Net to heirs, ${units}`}
          label={`Net to heirs (${real ? "real" : "nominal"})`}
        >
          {dollars(real ? s?.net_to_heirs_real : s?.net_to_heirs)}
        </Metric>
        <Metric name={`Ending balance, ${units}`} label="Ending balance">
          {dollars(real ? s?.ending_balance_real : s?.ending_balance)}
        </Metric>
        <Metric name={`Lifetime federal tax, ${units}`} label="Lifetime federal tax">
          {dollars(s?.lifetime_federal_tax)}
        </Metric>
        <div
          className={`ov-metric ov-funded${shortfall > 0 ? " bad" : ""}`}
          role="group"
          aria-label="Funded state"
          title="Funded state: whether spending is covered through the end of the plan"
        >
          <span className="ov-value">{funded}</span>
        </div>
      </div>
      <div className="ov-end">
        <button
          type="button"
          className={`ov-issues${issues > 0 ? " has-issues" : ""}`}
          onClick={onOpenIssues}
          aria-label={
            issues > 0
              ? `${issues} issue${issues === 1 ? "" : "s"}, open the first`
              : "No issues, open recommendations"
          }
          title="Warnings and validation issues"
        >
          {issues > 0 ? `${issues} issue${issues === 1 ? "" : "s"}` : "No issues"}
        </button>
        <span
          className={`ov-chip ${status}${showCached ? " cached" : ""}`}
          aria-live="polite"
          title={showCached ? "Projection status: served from the cache" : "Projection status"}
        >
          {STATUS_LABEL[status]}
          {showCached ? <span className="ov-cached"> · cached</span> : null}
        </span>
        {showRerun && (
          <button
            type="button"
            className="ov-rerun"
            onClick={onRerun}
            disabled={status === "calculating"}
            title="Run the projection again"
          >
            Re-run
          </button>
        )}
        <span className={`ov-saved${dirty ? " dirty" : ""}`} title="Save state of the inputs">
          {dirty ? "Unsaved changes" : "Saved"}
        </span>
      </div>
    </section>
  );
}
