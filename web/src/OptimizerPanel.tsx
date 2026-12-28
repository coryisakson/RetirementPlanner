import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useState, type Ref } from "react";
import {
  applyOptimizerJob,
  getOptimizerJob,
  startOptimizer,
  type BracketCeiling,
  type OptimizerJob,
  type OptimizerRequest,
  type OptimizerResult,
  type Scenario,
} from "./api";
import ConversionChart from "./ConversionChart";
import { useFocusResultOnFinish } from "./focusOnFinish";
import { money, percent } from "./format";
import { irmaaLimitLabel } from "./labels";
import NumberInput, { BlockedNote, useNumberBlocked } from "./NumberInput";
import { optimizerTrade } from "./jobSummaries";
import { Trace } from "./YearTable";

/** How often a running job is polled (ms). */
export const POLL_MS = 1000;

const BRACKETS: [BracketCeiling, string][] = [
  ["bracket_12", "Top of the 12% bracket"],
  ["bracket_22", "Top of the 22% bracket"],
  ["bracket_24", "Top of the 24% bracket"],
  ["bracket_32", "Top of the 32% bracket"],
];

export const DEFAULT_REQUEST: OptimizerRequest = {
  limits: { irmaa_tier: 1 },
  ending_value_weight: "0",
  optimize_claiming: false,
  optimize_withdrawal: false,
  max_evaluations: 400,
  max_passes: 3,
};

/** Which saved version a job's results belong to, against the version the user is on now. */
export function JobVersionNote({ jobVersion, current }: { jobVersion: number; current: number }) {
  return (
    <p className={jobVersion === current ? "small muted" : "small"} data-testid="job-version">
      These results are for version {jobVersion}; you are on version {current}.
    </p>
  );
}

const num = (v: string) => (v === "" ? null : Number(v));

function ConstraintForm({
  request,
  onChange,
  scenario,
}: {
  request: OptimizerRequest;
  onChange: (r: OptimizerRequest) => void;
  scenario: Scenario;
}) {
  const l = request.limits;
  const setL = (next: Partial<OptimizerRequest["limits"]>) =>
    onChange({ ...request, limits: { ...l, ...next } });
  return (
    <fieldset aria-label="Optimizer constraints">
      <legend>Constraints</legend>
      <div className="row">
        <label className="field">
          <span>Medicare surcharge limit (income 2 years back)</span>
          <select
            value={l.irmaa_tier ?? ""}
            onChange={(e) => setL({ irmaa_tier: num(e.target.value) })}
          >
            <option value="">No Medicare surcharge limit</option>
            {[1, 2, 3, 4, 5].map((t) => (
              <option key={t} value={t}>
                {irmaaLimitLabel(t)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Keep conversions inside a tax bracket</span>
          <select
            value={l.bracket ?? ""}
            onChange={(e) => setL({ bracket: (e.target.value || null) as BracketCeiling | null })}
          >
            <option value="">No bracket limit</option>
            {BRACKETS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Max per year (today&apos;s $)</span>
          <NumberInput
            nullable
            min={0}
            step={5000}
            value={l.max_per_year}
            onValue={(n, text) => setL({ max_per_year: n === null ? null : text })}
          />
        </label>
      </div>
      <div className="row">
        <label className="check">
          <input
            type="checkbox"
            checked={l.aca_cliff ?? false}
            onChange={(e) => setL({ aca_cliff: e.target.checked })}
          />
          Stay under the ACA subsidy cliff (ACA years)
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={l.medicaid ?? false}
            onChange={(e) => setL({ medicaid: e.target.checked })}
          />
          Stay under the Medicaid line (Medicaid years)
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={l.tax_from_taxable ?? false}
            onChange={(e) => setL({ tax_from_taxable: e.target.checked })}
          />
          Pay the tax from savings, not from the converted money
        </label>
      </div>
      <div className="row">
        <label className="field">
          <span>Convert from year</span>
          <NumberInput
            nullable
            placeholder={String(scenario.start_year)}
            value={request.start_year}
            onValue={(n) => onChange({ ...request, start_year: n })}
          />
        </label>
        <label className="field">
          <span>To year (blank: before RMDs)</span>
          <NumberInput
            nullable
            value={request.end_year}
            onValue={(n) => onChange({ ...request, end_year: n })}
          />
        </label>
        <label className="field">
          <span>Care about: lower tax (0) ↔ more left at the end (1)</span>
          <NumberInput
            min={0}
            max={1}
            step={0.1}
            value={request.ending_value_weight}
            onValue={(_, text) => onChange({ ...request, ending_value_weight: text })}
          />
        </label>
        <label className="field">
          <span>Value weighted</span>
          <select
            value={request.value_measure ?? "after_tax_ending_balance"}
            onChange={(e) =>
              onChange({
                ...request,
                value_measure: e.target.value as OptimizerRequest["value_measure"],
              })
            }
          >
            <option value="after_tax_ending_balance">Left at the end, after tax</option>
            <option value="net_to_heirs">Left to heirs, after all tax (needs heirs)</option>
          </select>
        </label>
      </div>
      <div className="row">
        <label className="check">
          <input
            type="checkbox"
            checked={request.optimize_claiming}
            onChange={(e) => onChange({ ...request, optimize_claiming: e.target.checked })}
          />
          Also search Social Security claim ages (62/67/70)
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={request.optimize_withdrawal}
            onChange={(e) => onChange({ ...request, optimize_withdrawal: e.target.checked })}
          />
          Also search the withdrawal order
        </label>
        <label className="field">
          <span>Search depth (more = slower, better)</span>
          <NumberInput
            min={1}
            max={5000}
            step={50}
            value={request.max_evaluations}
            onValue={(n) => onChange({ ...request, max_evaluations: n })}
          />
        </label>
      </div>
    </fieldset>
  );
}

function BeforeAfter({ r }: { r: OptimizerResult }) {
  const rows: [string, string, string][] = [
    ["Objective", r.before_objective, r.after_objective],
    ["Lifetime federal tax", r.before.lifetime_federal_tax, r.after.lifetime_federal_tax],
    ["Lifetime income-cliff effect", r.before.lifetime_cliff_costs, r.after.lifetime_cliff_costs],
    ["Medicare surcharges", r.before.lifetime_irmaa_surcharge, r.after.lifetime_irmaa_surcharge],
    ["Roth conversions", r.before.lifetime_conversions, r.after.lifetime_conversions],
    [
      "Left at the end, after tax",
      r.before.after_tax_ending_balance,
      r.after.after_tax_ending_balance,
    ],
  ];
  if (r.before.net_to_heirs != null && r.after.net_to_heirs != null)
    rows.push(["Left to heirs, after all tax", r.before.net_to_heirs, r.after.net_to_heirs]);
  return (
    <div className="table-wrap">
      <table className="compare" aria-label="Before and after">
        <thead>
          <tr>
            <th scope="col">Lifetime</th>
            <th scope="col">Plan as entered</th>
            <th scope="col">Optimized</th>
            <th scope="col">Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, a, b]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{money(Number(a))}</td>
              <td>{money(Number(b))}</td>
              <td>
                {Number(b) - Number(a) >= 0 ? "+" : ""}
                {money(Number(b) - Number(a))}
              </td>
            </tr>
          ))}
          <tr>
            <th scope="row">Shortfall years</th>
            <td>{r.before.shortfall_years.length}</td>
            <td>{r.after.shortfall_years.length}</td>
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function ScheduleTable({ r, real }: { r: OptimizerResult; real: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const m = (v: string, d: string) => money(real ? Number(v) / Number(d) : Number(v));
  const rows = r.schedule.filter((y) => r.years.includes(y.year) || Number(y.conversion) > 0);
  return (
    <div className="table-wrap">
      <table className="years" aria-label="Conversion schedule">
        <thead>
          <tr>
            <th scope="col">Year</th>
            <th scope="col">Action</th>
            <th scope="col">Convert</th>
            <th scope="col">Plan as entered</th>
            <th scope="col">Ordinary taxable income</th>
            <th scope="col">IRMAA MAGI</th>
            <th scope="col">Limits</th>
            <th scope="col">Federal tax</th>
            <th scope="col">Marginal</th>
            <th scope="col">
              <span className="visually-hidden">Math</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((y) => (
            <Fragment key={y.year}>
              <tr>
                <th scope="row">{y.year}</th>
                <td>{y.action}</td>
                <td>{m(y.conversion, y.deflator)}</td>
                <td>{m(y.before, y.deflator)}</td>
                <td>{m(y.ordinary_taxable_income, y.deflator)}</td>
                <td>{m(y.irmaa_magi, y.deflator)}</td>
                <td className="small">
                  {Object.entries(y.limits)
                    .map(([label, v]) => `${label}: ${m(v, y.deflator)}`)
                    .join("; ") || "—"}
                </td>
                <td>{m(y.federal_tax, y.deflator)}</td>
                <td>{percent(y.marginal_rate, 0)}</td>
                <td>
                  {y.trace.length > 0 && (
                    <button
                      type="button"
                      className="link"
                      aria-expanded={open === y.year}
                      onClick={() => setOpen(open === y.year ? null : y.year)}
                    >
                      {open === y.year ? "Hide math" : "Show math"}
                    </button>
                  )}
                </td>
              </tr>
              {open === y.year && (
                <tr>
                  <td colSpan={10}>
                    <Trace entries={y.trace} />
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Result({
  job,
  real,
  currentVersion,
  onApplied,
  headingRef,
}: {
  job: OptimizerJob;
  real: boolean;
  currentVersion: number;
  onApplied: (n: number) => void;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const r = job.result!;
  const apply = useMutation({
    mutationFn: () => applyOptimizerJob(job.id),
    onSuccess: (v) => onApplied(v.number),
  });
  const stale = job.version !== currentVersion;
  const onApply = () => {
    if (
      stale &&
      !window.confirm(
        `This result was computed on version ${job.version}, but you have since saved version ${currentVersion}. ` +
          `Applying saves a new version built from version ${job.version}, so the newer saved changes will not be in it. Apply anyway?`,
      )
    )
      return;
    apply.mutate();
  };
  const newBreaches = r.breaches.filter((b) => !b.unavoidable);
  return (
    <section aria-label="Optimizer result">
      <h4 className="job-result-heading" tabIndex={-1} ref={headingRef}>
        Optimizer result
      </h4>
      <p data-testid="optimizer-trade">{optimizerTrade(r, real)}</p>
      {!r.verified && (
        <p role="alert" className="error">
          WARNING: a year breaks a constraint
          {r.breaches.length > 0 &&
            ` (${r.breaches.length - newBreaches.length} year(s) over without any conversion: not caused by them)`}
        </p>
      )}
      {r.trade_off && (
        <p>
          <strong>Trade-off:</strong> the after-tax ending balance falls by more than the tax saved.
          Raise the ending-value weight to weigh it.
        </p>
      )}
      <details>
        <summary>Search trace</summary>
        <p data-testid="optimizer-reason">{r.reason}</p>
        <ul className="small">
          <li>Constraints: {r.limits_text}</li>
          <li>
            {r.evaluations} engine runs
            {r.truncated ? (
              <strong> — search truncated: {r.truncated_reason}</strong>
            ) : (
              " (search finished)"
            )}
          </li>
          {r.verified && (
            <li>
              Re-verified: no year breaks a constraint
              {r.breaches.length > 0 &&
                ` (${r.breaches.length - newBreaches.length} year(s) over without any conversion: not caused by them)`}
            </li>
          )}
          {r.best_lever && (
            <li>
              Best 9a policy under the same constraints: {r.best_lever.label} (
              {money(Number(r.best_lever.objective))})
            </li>
          )}
          {r.runner_up && (
            <li>
              Runner-up: {r.runner_up} ({money(Number(r.score_gap ?? "0"))} higher)
            </li>
          )}
          {r.claim_ages && (
            <li>
              Claim ages:{" "}
              {Object.entries(r.claim_ages)
                .map(([o, a]) => `${o} ${a}`)
                .join(", ")}
            </li>
          )}
        </ul>
      </details>
      <BeforeAfter r={r} />
      <ConversionChart
        real={real}
        afterLabel="Optimized"
        points={r.schedule.map((y) => ({
          year: y.year,
          deflator: y.deflator,
          conversion: y.conversion,
          before: y.before,
        }))}
      />
      <div className="table-wrap">
        <ScheduleTable r={r} real={real} />
      </div>
      <details>
        <summary>Objective, algorithm and search space</summary>
        <p className="small">{r.objective}</p>
        <p className="small">{r.algorithm}</p>
        <p className="small">{r.search_space}</p>
      </details>
      {stale && !job.applied_version && (
        <p role="note" className="error">
          Version {currentVersion} has newer saved changes than the version these results were
          computed on ({job.version}). Applying builds the new version from version {job.version}{" "}
          and drops those newer saved changes.
        </p>
      )}
      <div className="actions">
        {job.applied_version ? (
          <span className="muted">Applied as version {job.applied_version}.</span>
        ) : (
          <button type="button" onClick={onApply} disabled={apply.isPending}>
            {apply.isPending ? "Saving…" : "Apply to plan (saves a new version)"}
          </button>
        )}
      </div>
      {apply.error && (
        <p role="alert" className="error">
          {apply.error.message}
        </p>
      )}
    </section>
  );
}

/** Roth-conversion optimizer for a saved version: constraints, run with progress, the schedule
 * with the math per year, before/after, and "apply to plan" as a new version. */
export default function OptimizerPanel({
  scenario,
  saved,
  real,
  onApplied,
  onRunning,
}: {
  scenario: Scenario;
  saved: { planId: number; version: number } | null;
  real: boolean;
  onApplied: (n: number) => void;
  /** Reports a running job (spinner on the output tab). */
  onRunning?: (running: boolean) => void;
}) {
  const [request, setRequest] = useState<OptimizerRequest>(DEFAULT_REQUEST);
  const [jobId, setJobId] = useState<number | null>(null);
  const start = useMutation({
    mutationFn: () => startOptimizer(saved!.planId, saved!.version, request),
    onSuccess: (j) => setJobId(j.id),
  });
  const job = useQuery({
    queryKey: ["optimizer-job", jobId],
    queryFn: () => getOptimizerJob(jobId!),
    enabled: jobId !== null,
    // A finished job never changes: no refetch on focus/reconnect (a failed one would show an
    // alert beside the finished results).
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: (q) =>
      q.state.data && (q.state.data.status === "done" || q.state.data.status === "failed")
        ? false
        : POLL_MS,
  });
  const j = job.data;
  const blocked = useNumberBlocked();
  const running =
    start.isPending || (j !== undefined && (j.status === "queued" || j.status === "running"));
  const { headingRef, markStart } = useFocusResultOnFinish(j?.status === "done" && !!j.result);
  useEffect(() => {
    onRunning?.(running);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report changes only
  }, [running]);
  return (
    <section className="panel" aria-label="Roth conversion optimizer">
      <h3>Search for a better conversion schedule</h3>
      <p className="help">
        Searches a conversion amount for each year that lowers lifetime tax and the income-cliff
        effect under your constraints, running the full projection for every candidate. The result
        is checked year by year; applying it saves a new version (this one is never changed).
      </p>
      {saved === null ? (
        <p className="muted">Save the plan first: the optimizer runs on a saved version.</p>
      ) : (
        <>
          <ConstraintForm request={request} onChange={setRequest} scenario={scenario} />
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                markStart();
                start.mutate();
              }}
              disabled={running || blocked}
            >
              {running ? "Optimizing…" : "Run optimizer"}
            </button>
            <BlockedNote what="Running" />
            {j && running && (
              <label className="field">
                <span>
                  Progress: {j.evaluations} of up to {j.max_evaluations} runs
                  {j.best_objective ? `, best ${money(Number(j.best_objective))}` : ""}
                </span>
                <progress value={j.evaluations} max={j.max_evaluations} />
              </label>
            )}
          </div>
        </>
      )}
      {/* One fixed sentence per state: the poll updates the progress counts, not this text. */}
      <p className="visually-hidden" aria-live="polite">
        {running
          ? "The optimizer is running."
          : j?.status === "done"
            ? "The optimizer finished."
            : ""}
      </p>
      {j && saved && <JobVersionNote jobVersion={j.version} current={saved.version} />}
      {(start.error ?? job.error) && (
        <p role="alert" className="error">
          {(start.error ?? job.error)?.message}
        </p>
      )}
      {j?.status === "failed" && (
        <p role="alert" className="error">
          Optimizer failed: {j.error}
        </p>
      )}
      {j?.status === "done" && j.result && (
        <Result
          job={j}
          real={real}
          currentVersion={saved?.version ?? j.version}
          onApplied={onApplied}
          headingRef={headingRef}
        />
      )}
    </section>
  );
}
