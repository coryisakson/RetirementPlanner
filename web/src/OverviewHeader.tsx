import type { ReactNode } from "react";
import type { ProjectionResult } from "./api";
import { money } from "./format";
import { INCOME_TAX_LABEL, incomeTaxParts, lifetimeIncomeTax } from "./incomeTax";
import { shortfallLabel } from "./shortfall";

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
  /** Names of background jobs in progress (Monte Carlo, optimizer...): a cue that stays visible
   * when the navigation drawer, which holds the per-tab "running" badges, is closed. */
  jobs?: string[];
}

const STATUS_LABEL: Record<RunStatus, string> = {
  calculating: "Calculating...",
  updated: "Updated",
  error: "Error",
};

function Metric({
  name,
  label,
  className = "",
  children,
}: {
  name: string;
  label: string;
  /** Extra class: `ov-secondary` marks the metric that hides first on narrow screens. */
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`ov-metric ${className}`.trim()} aria-label={name} title={name} role="group">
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
  jobs = [],
}: OverviewHeaderProps) {
  const s = result?.summary;
  // Income tax is nominal whatever the toggle says (the summary has no real figure for it).
  const tax = s ? lifetimeIncomeTax(s) : null;
  const units = real ? "real (start-year) dollars" : "nominal dollars";
  const dollars = (v: string | null | undefined) => (v == null ? "-" : money(Number(v)));
  const shortfall = s?.shortfall_years.length ?? 0;
  const funded = !result
    ? "-"
    : shortfall > 0
      ? shortfallLabel(s?.shortfall_years ?? [])
      : `Funded through ${result.end_year}`;
  // "Funded" means the projection has no shortfall year at all, through its last year.
  const fundedNote = !result
    ? "No projection has run yet."
    : shortfall > 0
      ? `Spending is not covered in ${shortfall} projected year${shortfall === 1 ? "" : "s"}, from ${Math.min(...(s?.shortfall_years ?? []))}.`
      : `No projected year through ${result.end_year} has a spending shortfall.`;
  const netToHeirs = dollars(real ? s?.net_to_heirs_real : s?.net_to_heirs);
  const endingBalance = dollars(real ? s?.ending_balance_real : s?.ending_balance);
  // Ending balance is shown only when it adds a figure the Net to heirs metric does not already give.
  const showEnding = !!result && endingBalance !== netToHeirs;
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
          {netToHeirs}
        </Metric>
        {showEnding && (
          <Metric name={`Ending balance, ${units}`} label="Ending balance" className="ov-secondary">
            {endingBalance}
          </Metric>
        )}
        <Metric
          name={`${INCOME_TAX_LABEL}, nominal dollars${tax ? `: ${incomeTaxParts(tax)}` : ""}`}
          label="Lifetime income tax (nominal)"
        >
          {tax ? money(tax.total) : "-"}
        </Metric>
      </div>
      <div
        className={`ov-funded${shortfall > 0 ? " bad" : ""}`}
        role="group"
        aria-label="Funded state"
        aria-describedby="ov-funded-note"
        title={fundedNote}
      >
        <span className="ov-value">{funded}</span>
        <span id="ov-funded-note" className="visually-hidden">
          {fundedNote}
        </span>
      </div>
      <div className="ov-end">
        <button
          type="button"
          className={`ov-issues${issues > 0 ? " has-issues" : ""}`}
          onClick={onOpenIssues}
          aria-label={
            issues > 0
              ? `${issues} issue${issues === 1 ? "" : "s"} to review, open the first`
              : "No issues, open recommendations"
          }
          title="Warnings and validation issues to review"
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
        {jobs.length > 0 && (
          <span className="ov-chip calculating ov-job" data-testid="ov-job">
            <span className="spinner" aria-hidden="true" /> {jobs.join(", ")} running
          </span>
        )}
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
