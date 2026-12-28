import { useMutation } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import {
  compareStrategies,
  runClaiming,
  runEarlyClaimCompare,
  runLevers,
  storeClaiming,
  storeEarlyClaim,
  storeLevers,
  type BalanceAt,
  type EarlyClaimSide,
  type LeverAnalysis,
  type ProjectionSummary,
  type RmdOutlook,
  type Scenario,
  type StrategyPlan,
  type StrategySearch,
  type TaxOutlook,
  type YearRow,
} from "./api";
import { BUCKET_LABEL, BUCKETS, budgetBuckets, type Bucket } from "./costBuckets";
import EarlyClaimChart from "./EarlyClaimChart";
import { money } from "./format";
import { measureLabel, roomText, thresholdLabel } from "./labels";
import PageAnswer from "./PageAnswer";
import { SAME_STRATEGY_REASON, stableText } from "./sameStrategy";
import { cell, colHead, row, rowgroup, rowHead, stackTable } from "./stackTable";
import { CEILING_OPTIONS, strategyOf, WITHDRAWAL_OPTIONS } from "./StrategyPanel";

const m = (v: string | null | undefined) => (v == null ? "—" : money(Number(v)));
const signed = (v: string | null | undefined) => {
  if (v == null) return "—";
  const n = Number(v);
  return `${n > 0 ? "+" : ""}${money(n)}`;
};

/** Income waterfall for one year: RMD + taxable SS + other - deductions = taxable income. */
export function WaterfallView({ rows }: { rows: YearRow[] }) {
  const firstRmd = rows.find((r) => Number(r.rmd_required) > 0)?.year;
  const [year, setYear] = useState<number>(firstRmd ?? rows[0]?.year);
  const row = rows.find((r) => r.year === year) ?? rows[0];
  if (!row) return null;
  const w = row.waterfall;
  const lines: [string, string, string][] = [
    ["RMD (taxable)", "+", w.rmd],
    [`Taxable Social Security (of ${m(w.social_security)})`, "+", w.taxable_social_security],
    ["Roth conversions", "+", w.conversions],
    ["Other ordinary income (wages, pensions, interest, other withdrawals)", "+", w.other_ordinary],
    ["Qualified dividends and capital gains", "+", w.preferential],
    ["Total income (Form 1040 line 9)", "=", w.total_income],
    ["Adjustments", "−", w.adjustments],
    ["AGI (line 11)", "=", w.agi],
    ["Standard deduction incl. 65+ (line 12)", "−", w.standard_deduction],
    ["Senior deduction (line 13b)", "−", w.senior_deduction],
    ["Taxable income (line 15)", "=", w.taxable_income],
  ];
  return (
    <section className="waterfall" aria-label="Income waterfall">
      <h3>Why this year is taxed: the income waterfall</h3>
      <label className="field inline">
        <span>Year</span>
        <select value={row.year} onChange={(e) => setYear(Number(e.target.value))}>
          {rows.map((r) => (
            <option key={r.year} value={r.year}>
              {r.year}
              {Number(r.rmd_required) > 0 ? " (RMD)" : ""}
            </option>
          ))}
        </select>
      </label>
      <div className="table-wrap">
        <table className="mini" aria-label={`Income waterfall ${row.year}`}>
          <tbody>
            {lines.map(([label, op, v]) => (
              <tr key={label} className={op === "=" ? "total" : undefined}>
                <td>{op}</td>
                <th scope="row">{label}</th>
                <td>{m(v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p data-testid="waterfall-explanation">{w.explanation}</p>
      <dl className="tiles">
        <div>
          <dt>Income you can have tax-free (your deductions)</dt>
          <dd>{m(w.tax_free_zone)}</dd>
        </div>
        <div>
          <dt>Tax-free room left</dt>
          <dd>{m(w.zone_left)}</dd>
        </div>
        <div>
          <dt>RMD above the tax-free amount</dt>
          <dd>{m(w.rmd_alone_over_zone)}</dd>
        </div>
        <div>
          <dt>Income tax</dt>
          <dd>{m(w.income_tax)}</dd>
        </div>
      </dl>
      <div className="table-wrap">
        <table className="stack-table" role="table" aria-label="Thresholds near the household">
          <caption>Thresholds near the household ({row.year})</caption>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader">Income line</th>
              <th role="columnheader">Measured on</th>
              <th role="columnheader">Household</th>
              <th role="columnheader">Threshold</th>
              <th role="columnheader">Room</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {w.thresholds.map((t) => (
              <tr key={t.key} role="row" aria-current={t.key === w.nearest ? "true" : undefined}>
                <th scope="row" role="rowheader">
                  {thresholdLabel(t.label)}
                  {t.key === w.nearest && <span className="badge warn">nearest</span>}
                </th>
                <td role="cell" data-label="Measured on">
                  {measureLabel(t.measure)}
                </td>
                <td role="cell" data-label="Household">
                  {m(t.value)}
                </td>
                <td role="cell" data-label="Threshold">
                  {m(t.threshold)}
                </td>
                <td role="cell" data-label="Room">
                  {roomText(Number(t.distance), money)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary>Show the math: rules behind these thresholds</summary>
        <dl className="lines">
          {w.thresholds.map((t) => (
            <Fragment key={t.key}>
              <dt>{thresholdLabel(t.label)}</dt>
              <dd>
                {t.label} ({t.measure}): <code>{t.rule}</code>
              </dd>
            </Fragment>
          ))}
        </dl>
      </details>
    </section>
  );
}

/** The RMD tax threshold and why tax never goes away. */
export function RmdCard({ rmd, tax }: { rmd: RmdOutlook; tax: TaxOutlook }) {
  return (
    <section className="rmd-card" aria-label="RMD tax threshold">
      <h3>RMD tax threshold</h3>
      <dl className="tiles">
        <div>
          <dt>First RMD</dt>
          <dd>
            {rmd.first_rmd_year ?? "None"}
            {rmd.first_rmd_age != null && ` (age ${rmd.first_rmd_age})`}
          </dd>
        </div>
        <div>
          <dt>Pre-tax balance at which RMDs alone become taxable</dt>
          <dd data-testid="rmd-threshold">
            {m(rmd.threshold_balance)}
            {rmd.threshold_balance_real && (
              <span className="muted"> ({m(rmd.threshold_balance_real)} today)</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Pre-tax balance now / at first RMD</dt>
          <dd>
            {m(rmd.pretax_balance_now)} / {m(rmd.pretax_at_first_rmd)}
          </dd>
        </div>
        <div>
          <dt>RMDs alone become taxable from</dt>
          <dd data-testid="rmd-threshold-year">{rmd.threshold_year ?? "Never"}</dd>
        </div>
      </dl>
      <p>{rmd.explanation}</p>
      <p>{tax.explanation}</p>
      {rmd.years.length > 0 && (
        <details>
          <summary>Projected RMDs ({rmd.years.length} years)</summary>
          <div className="table-wrap">
            <table className="mini" aria-label="Projected RMDs">
              <thead>
                <tr>
                  <th>Year</th>
                  <th>RMD</th>
                  <th>Balance (prior Dec 31)</th>
                  <th>Divisor</th>
                  <th>Tax-free amount</th>
                  <th>Threshold balance</th>
                  <th>RMD alone taxed</th>
                </tr>
              </thead>
              <tbody>
                {rmd.years.map((y) => (
                  <tr key={y.year}>
                    <td>{y.year}</td>
                    <td>{m(y.rmd)}</td>
                    <td>{m(y.rmd_base)}</td>
                    <td>{y.divisor ?? "—"}</td>
                    <td>{m(y.tax_free_zone)}</td>
                    <td>{m(y.threshold_balance)}</td>
                    <td>{y.over ? "yes" : "no"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}

/** Plain-language withdrawal order for a candidate: which accounts come out first. */
export function withdrawalOrder(strategy: StrategyPlan): string {
  const kind = strategy.withdrawal.kind;
  const parts = [WITHDRAWAL_OPTIONS.find(([k]) => k === kind)?.[1] ?? kind];
  const ceiling = CEILING_OPTIONS.find(([k]) => k === strategy.withdrawal.ceiling)?.[1];
  if (kind === "bracket_fill" && ceiling) parts.push(`ceiling: ${ceiling}`);
  if (kind === "bracket_fill" && strategy.withdrawal.fill_beyond_need) {
    parts.push("fills the ceiling even past the spending need");
  }
  if (strategy.ltcg_harvest) parts.push("plus 0% capital-gains harvesting");
  return parts.join("; ");
}

/** The candidates the tax-minimizing policy ran, and which one it chose. */
export function SearchTable({ search }: { search: StrategySearch }) {
  const chosen = search.candidates.find((c) => c.label === search.chosen);
  return (
    <section aria-label="Tax-minimizing search">
      <h3>Tax-minimizing policy: candidates run</h3>
      <div className="callout" aria-label="Chosen withdrawal policy">
        <p>
          <strong>Chosen: {search.chosen}</strong>
        </p>
        {chosen && <p>Withdrawal order: {withdrawalOrder(chosen.strategy)}</p>}
        <p>{search.reason}</p>
        <p>
          Runner-up: {search.runner_up ?? "none"}
          {search.score_gap != null && <> (score gap {m(search.score_gap)})</>}
        </p>
      </div>
      <p className="muted">
        Objective: {search.objective}. Searched: {search.search_space}
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Candidate</th>
              <th>Score</th>
              <th>Federal tax</th>
              <th>Income-cliff effect</th>
              <th>ACA credit</th>
              <th>Ending balance</th>
              <th>Left at the end, after tax</th>
              <th>Shortfall years</th>
            </tr>
          </thead>
          <tbody>
            {search.candidates.map((c) => (
              <tr
                key={c.label}
                aria-current={c.label === search.chosen ? "true" : undefined}
                className={c.label === search.chosen ? "chosen" : undefined}
              >
                <th scope="row">
                  {c.label}
                  {c.label === search.chosen && <span className="badge">chosen</span>}
                  {c.label === search.runner_up && <span className="badge">runner-up</span>}
                  {c.trade_off && <span className="badge warn">trades ending balance</span>}
                </th>
                <td>{m(c.score)}</td>
                <td>{m(c.lifetime_federal_tax)}</td>
                <td>{m(c.lifetime_cliff_costs)}</td>
                <td>{m(c.lifetime_aca_credit)}</td>
                <td>{m(c.ending_balance)}</td>
                <td>{m(c.after_tax_ending_balance)}</td>
                <td>{c.shortfall_years}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Why the early-claim comparison cannot run, or null when it can. */
function earlyClaimBlocker(scenario: Scenario): string | null {
  if (scenario.never_claim_social_security)
    return 'Not available while "Never claim Social Security" is on: there is no benefit to claim at 62.';
  const people = [scenario.taxpayer, scenario.spouse];
  if (!people.some((p) => p?.social_security?.pia_monthly != null))
    return "Enter a Social Security PIA for at least one person to compare claiming at 62.";
  return null;
}

const NA = "n/a";

/** A saved version, when the inputs on screen are one. */
type SavedRef = { planId: number; version: number } | null;

/** The one save rule of the lever tools (UX P-S7): a saved version's run is stored with its
 * inputs; unsaved edits run but store nothing. */
export function saveRuleText(saved: SavedRef): string {
  return saved
    ? `Runs saved version ${saved.version}; the result is stored with its inputs.`
    : "Runs the unsaved edits; save a version to store the result.";
}

/** Claim at 62 and invest the net benefit, against claiming at the plan's ages and spending it. */
const EARLY_TAX = "Lifetime federal tax";
const EARLY_SHORT = "Shortfall years";
const EARLY_BREAKEVEN = "Breakeven age";
const EARLY_REINVESTED = "Of which reinvested Social Security (75 / 85 / 95)";

export function EarlyClaimPanel({
  scenario,
  saved = null,
  real = false,
}: {
  scenario: Scenario;
  saved?: SavedRef;
  real?: boolean;
}) {
  const run = useMutation({
    mutationFn: () =>
      saved ? storeEarlyClaim(saved.planId, saved.version) : runEarlyClaimCompare(scenario),
  });
  const blocker = earlyClaimBlocker(scenario);
  const c = run.data;
  const at = (side: EarlyClaimSide, age: number): BalanceAt | undefined =>
    side.balances.find((b) => b.age === age);
  const value = (b: BalanceAt | undefined) => (real ? b?.real : b?.nominal);
  const bal = (b: BalanceAt | undefined) => {
    const v = value(b);
    return v == null ? NA : m(v);
  };
  const diff = (age: number) => {
    if (!c) return NA;
    const a = value(at(c.baseline, age));
    const e = value(at(c.early, age));
    return a == null || e == null ? NA : signed(String(Number(e) - Number(a)));
  };
  const reinvestedCell = (side: EarlyClaimSide) =>
    [75, 85, 95]
      .map((age) => {
        const b = at(side, age);
        const v = real ? b?.reinvested_real : b?.reinvested;
        return v == null ? NA : m(v);
      })
      .join(" / ");
  const cells = (side: EarlyClaimSide, breakeven: string, reinvested: string) => (
    <>
      {[75, 85, 95].map((age) => (
        <td key={age} {...cell(`At ${age}`)}>
          {bal(at(side, age))}
        </td>
      ))}
      <td {...cell(EARLY_TAX)}>{m(side.lifetime_federal_tax)}</td>
      <td {...cell(EARLY_SHORT)}>{side.shortfall_years.length}</td>
      <td {...cell(EARLY_BREAKEVEN)}>{breakeven}</td>
      <td {...cell(EARLY_REINVESTED)}>{reinvested}</td>
    </>
  );
  return (
    <section aria-label="Claim at 62 and reinvest comparison">
      <h3>Claim at 62 and reinvest, or spend the benefit directly</h3>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          onClick={() => run.mutate()}
          disabled={run.isPending || blocker != null}
        >
          {run.isPending
            ? "Running both plans…"
            : "Compare: claim at 62 and reinvest vs spend directly"}
        </button>
        <span className="muted">{saveRuleText(saved)}</span>
      </div>
      {blocker && (
        <p className="muted" data-testid="early-claim-blocker">
          {blocker}
        </p>
      )}
      {run.error && (
        <p role="alert" className="error">
          {run.error.message}
        </p>
      )}
      {c && (
        <>
          <p data-testid="early-claim-note">{c.note}</p>
          <p data-testid="early-claim-breakeven">
            {c.breakeven_age != null
              ? `Breakeven age: ${c.breakeven_age}`
              : "Breakeven age: never within the plan"}
            {c.overtaken_age != null && `; the baseline overtakes at age ${c.overtaken_age}`}
          </p>
          <EarlyClaimChart data={c} real={real} />
          <div className="table-wrap">
            <table
              className="stack-table"
              aria-label="Claim at 62 and reinvest vs baseline"
              {...stackTable}
            >
              <caption>
                Total portfolio at your age 75, 85 and 95 ({real ? "start-year" : "nominal"}{" "}
                dollars)
              </caption>
              <thead {...rowgroup}>
                <tr {...row}>
                  <th {...colHead} />
                  <th {...colHead}>At 75</th>
                  <th {...colHead}>At 85</th>
                  <th {...colHead}>At 95</th>
                  <th {...colHead}>{EARLY_TAX}</th>
                  <th {...colHead}>{EARLY_SHORT}</th>
                  <th {...colHead}>{EARLY_BREAKEVEN}</th>
                  <th {...colHead}>{EARLY_REINVESTED}</th>
                </tr>
              </thead>
              <tbody {...rowgroup}>
                <tr {...row}>
                  <th {...rowHead}>Early claim &amp; reinvest</th>
                  {cells(
                    c.early,
                    c.breakeven_age != null ? String(c.breakeven_age) : "never",
                    reinvestedCell(c.early),
                  )}
                </tr>
                <tr {...row}>
                  <th {...rowHead}>Baseline (spend directly)</th>
                  {cells(c.baseline, "—", "—")}
                </tr>
                <tr {...row}>
                  <th {...rowHead}>Difference</th>
                  {[75, 85, 95].map((age) => (
                    <td key={age} {...cell(`At ${age}`)}>
                      {diff(age)}
                    </td>
                  ))}
                  <td {...cell(EARLY_TAX)}>
                    {signed(
                      String(
                        Number(c.early.lifetime_federal_tax) -
                          Number(c.baseline.lifetime_federal_tax),
                      ),
                    )}
                  </td>
                  <td {...cell(EARLY_SHORT)}>
                    {c.early.shortfall_years.length - c.baseline.shortfall_years.length}
                  </td>
                  <td {...cell(EARLY_BREAKEVEN)}>—</td>
                  <td {...cell(EARLY_REINVESTED)}>—</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** Lever analysis: run candidate plans and rank them against the plan as entered. */
/** Lifetime costs in the five buckets (major-costs §6.1): the plan in dollars, each lever run as
 * the change against it. Nothing for an analysis stored before the engine carried them. */
export function LeverCostTable({ analysis }: { analysis: LeverAnalysis }) {
  const plan = budgetBuckets(analysis.baseline_budget);
  if (!plan) return null;
  const total = (b: Record<Bucket, number>) => BUCKETS.reduce((s, k) => s + b[k], 0);
  const dollars = (c: number) => money(c / 100);
  const change = (c: number) => `${c > 0 ? "+" : ""}${dollars(c)}`;
  const rows = analysis.rows.flatMap((r) => {
    const b = r.ran ? budgetBuckets(r.lifetime_budget) : null;
    return b ? [{ label: r.label, b }] : [];
  });
  return (
    <details className="fold">
      <summary>Lifetime costs by lever (nominal $)</summary>
      <div className="table-wrap">
        <table className="mini stack-table" aria-label="Lifetime costs by lever" {...stackTable}>
          <thead {...rowgroup}>
            <tr {...row}>
              <th {...colHead}>Option</th>
              {BUCKETS.map((k) => (
                <th key={k} {...colHead}>
                  {BUCKET_LABEL[k]}
                </th>
              ))}
              <th {...colHead}>Yearly costs</th>
            </tr>
          </thead>
          <tbody {...rowgroup}>
            <tr {...row}>
              <th {...rowHead}>Plan as entered</th>
              {BUCKETS.map((k) => (
                <td key={k} {...cell(BUCKET_LABEL[k])}>
                  {dollars(plan[k])}
                </td>
              ))}
              <td {...cell("Yearly costs")}>{dollars(total(plan))}</td>
            </tr>
            {rows.map(({ label, b }) => (
              <tr key={label} {...row}>
                <th {...rowHead}>{label}</th>
                {BUCKETS.map((k) => (
                  <td key={k} {...cell(BUCKET_LABEL[k])}>
                    {change(b[k] - plan[k])}
                  </td>
                ))}
                <td {...cell("Yearly costs")}>{change(total(b) - total(plan))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Lever rows show the change against the plan. Health care holds the income-cliff effect;
        property tax is in Housing.
      </p>
    </details>
  );
}

/** The ranked-levers columns after the lever; on a phone card the saving comes first. */
const LEVER_COLS = [
  "Lowers federal tax and cliff effects by",
  "Federal tax",
  "Health-premium effect",
  "Ending balance",
  "Left to heirs (change)",
  "Total tax on the way to heirs (change)",
  "Shortfall years",
];

const CLAIM_COLS = [
  "Left at the end, after tax (today's $)",
  "Lifetime SS",
  "Federal tax",
  "Income-cliff effect",
  "Shortfall years",
];

export function LeverPanel({ scenario, saved }: { scenario: Scenario; saved: SavedRef }) {
  const levers = useMutation({
    mutationFn: () => (saved ? storeLevers(saved.planId, saved.version) : runLevers(scenario)),
  });
  const claiming = useMutation({
    mutationFn: () => (saved ? storeClaiming(saved.planId, saved.version) : runClaiming(scenario)),
  });
  const a = levers.data;
  const c = claiming.data;
  return (
    <section aria-label="Lever analysis">
      {a ? (
        <PageAnswer live testId="lever-recommendation">
          <strong>{a.recommendation ? "Recommendation: " : ""}</strong>
          {a.reason}
          {a.recommendation?.runner_up &&
            ` Runner-up: ${a.recommendation.runner_up} (${m(a.recommendation.score_gap)} less saved).`}
        </PageAnswer>
      ) : (
        <PageAnswer live>
          Not run yet: Analyze levers tries one change at a time and ranks the changes by how much
          each lowers lifetime tax and the income-cliff effect.
        </PageAnswer>
      )}
      <h3>What one change helps most?</h3>
      <div className="actions">
        <button type="button" onClick={() => levers.mutate()} disabled={levers.isPending}>
          {levers.isPending ? "Running candidates…" : "Analyze levers"}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => claiming.mutate()}
          disabled={claiming.isPending}
        >
          {claiming.isPending ? "Running 62–70…" : "Compare Social Security claiming ages"}
        </button>
        <span className="muted">{saveRuleText(saved)}</span>
      </div>
      {(levers.error ?? claiming.error) && (
        <p role="alert" className="error">
          {(levers.error ?? claiming.error)?.message}
        </p>
      )}
      {a && (
        <>
          <p className="muted">
            Against: {a.baseline_label} (score {m(a.baseline_score)}). Objective: {a.objective}.
            Input snapshot {a.input_hash.slice(0, 12)}.
          </p>
          <div className="table-wrap">
            <table className="stack-table" aria-label="Levers ranked" {...stackTable}>
              <thead {...rowgroup}>
                <tr {...row}>
                  <th {...colHead}>Lever</th>
                  {LEVER_COLS.map((h) => (
                    <th key={h} {...colHead}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody {...rowgroup}>
                {a.rows
                  .filter((r) => r.ran)
                  .map((r) => (
                    <tr key={r.label} {...row}>
                      <th {...rowHead}>
                        {r.label}
                        {r.label === a.recommendation?.label && (
                          <span className="badge">recommended</span>
                        )}
                        {r.trade_off && <span className="badge warn">trades ending balance</span>}
                        {!r.feasible && <span className="badge danger">more shortfalls</span>}
                        <div className="muted">{r.description}</div>
                      </th>
                      {[
                        signed(r.savings),
                        signed(r.tax_change),
                        signed(r.cliff_change),
                        m(r.ending_balance),
                        r.net_to_heirs_change == null ? "—" : signed(r.net_to_heirs_change),
                        r.tax_on_heirs_change == null ? "—" : signed(r.tax_on_heirs_change),
                        r.shortfall_years,
                      ].map((v, i) => (
                        <td key={LEVER_COLS[i]} {...cell(LEVER_COLS[i]!)}>
                          {v}
                        </td>
                      ))}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <LeverCostTable analysis={a} />
          {a.rows.some((r) => !r.ran) && (
            <ul className="muted" aria-label="Levers not run">
              {a.rows
                .filter((r) => !r.ran)
                .map((r) => (
                  <li key={r.label}>
                    {r.label}: not run ({r.not_applicable})
                  </li>
                ))}
            </ul>
          )}
        </>
      )}
      {c && (
        <>
          <p data-testid="claiming-reason">{c.reason}</p>
          <div className="table-wrap">
            <table
              className="stack-table"
              aria-label="Social Security claiming ages"
              {...stackTable}
            >
              <caption>Ranked by {c.ranked_by} (top 10)</caption>
              <thead {...rowgroup}>
                <tr {...row}>
                  <th {...colHead}>Claim ages</th>
                  {CLAIM_COLS.map((h) => (
                    <th key={h} {...colHead}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody {...rowgroup}>
                {c.rows.slice(0, 10).map((r) => {
                  const ages = Object.entries(r.claim_ages)
                    .map(([who, age]) => `${who} ${age}`)
                    .join(", ");
                  const current = Object.entries(c.current).every(
                    ([who, age]) => r.claim_ages[who] === age,
                  );
                  return (
                    <tr key={ages} {...row}>
                      <th {...rowHead}>
                        {ages}
                        {current && <span className="badge">current</span>}
                      </th>
                      {[
                        m(r.after_tax_ending_real),
                        m(r.lifetime_social_security),
                        m(r.lifetime_federal_tax),
                        m(r.lifetime_cliff_costs),
                        r.shortfall_years,
                      ].map((v, i) => (
                        <td key={CLAIM_COLS[i]} {...cell(CLAIM_COLS[i]!)}>
                          {v}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

export const COMPARE_PRESETS: [string, Partial<StrategyPlan>][] = [
  ["Baseline order", { withdrawal: { kind: "baseline" } }],
  ["Proportional", { withdrawal: { kind: "proportional" } }],
  ["Pre-tax first (401(k) bridge)", { withdrawal: { kind: "pretax_first" } }],
  ["Bracket fill to the 12% top", { withdrawal: { kind: "bracket_fill", ceiling: "bracket_12" } }],
  [
    "Bracket fill to the 12% top, past the need",
    { withdrawal: { kind: "bracket_fill", ceiling: "bracket_12", fill_beyond_need: true } },
  ],
  ["Tax-minimizing", { withdrawal: { kind: "tax_minimizing" } }],
  [
    "Roth conversions up to the Medicare surcharge",
    { roth_conversion: { kind: "fill_to_threshold", threshold: "irmaa_tier_1" } },
  ],
  [
    "Roth conversions to the 12% top",
    { roth_conversion: { kind: "fill_to_bracket", ceiling: "bracket_12" } },
  ],
  ["0% gains harvest", { ltcg_harvest: true }],
];

const SUMMARY_COLS = [
  "Federal tax",
  "Income-cliff effect",
  "ACA credit",
  "Score",
  "Roth conversions",
  "Ending balance",
  "Left at the end, after tax",
];

function SummaryCells({ s }: { s: ProjectionSummary }) {
  return [
    s.lifetime_federal_tax,
    s.lifetime_cliff_costs,
    s.lifetime_aca_credit,
    s.score,
    s.lifetime_conversions,
    s.ending_balance,
    s.after_tax_ending_balance,
  ].map((v, i) => (
    <td key={i} {...cell(SUMMARY_COLS[i]!)}>
      {m(v)}
    </td>
  ));
}

/** Two strategies side by side on the same inputs. */
export function ComparePanel({ scenario }: { scenario: Scenario }) {
  const current = strategyOf(scenario);
  const withPreset = (i: number) => ({ ...current, ...COMPARE_PRESETS[i][1] });
  const differs = (i: number) => stableText(withPreset(i)) !== stableText(current);
  // Start on the first preset that is not the current strategy, so the first click compares two
  // different things.
  const [preset, setPreset] = useState(() => {
    const i = COMPARE_PRESETS.findIndex((_, k) => differs(k));
    return i < 0 ? 0 : i;
  });
  const other = withPreset(preset);
  const same = !differs(preset);
  const cmp = useMutation({ mutationFn: () => compareStrategies(scenario, current, other) });
  const d = cmp.data;
  return (
    <section aria-label="Compare strategies">
      <h3>Compare two strategies</h3>
      <div className="actions">
        <label className="field inline">
          <span>Current strategy against</span>
          <select value={preset} onChange={(e) => setPreset(Number(e.target.value))}>
            {COMPARE_PRESETS.map(([label], i) => (
              <option key={label} value={i}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => cmp.mutate()}
          disabled={cmp.isPending || same}
          aria-describedby={same ? "strategy-same" : undefined}
        >
          {cmp.isPending ? "Comparing…" : "Compare strategies"}
        </button>
      </div>
      {same && (
        <p id="strategy-same" className="muted">
          {SAME_STRATEGY_REASON}
        </p>
      )}
      {cmp.error && (
        <p role="alert" className="error">
          {cmp.error.message}
        </p>
      )}
      {d && (
        <div className="table-wrap">
          <table className="stack-table" aria-label="Strategy comparison" {...stackTable}>
            <thead {...rowgroup}>
              <tr {...row}>
                <th {...colHead}>Strategy</th>
                {SUMMARY_COLS.map((h) => (
                  <th key={h} {...colHead}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody {...rowgroup}>
              <tr {...row}>
                <th {...rowHead}>
                  A: {d.a.summary.strategy}
                  {d.better === "a" && <span className="badge">lower score</span>}
                </th>
                <SummaryCells s={d.a.summary} />
              </tr>
              <tr {...row}>
                <th {...rowHead}>
                  B: {d.b.summary.strategy}
                  {d.b.chosen && <div className="muted">kept: {d.b.chosen}</div>}
                  {d.better === "b" && <span className="badge">lower score</span>}
                </th>
                <SummaryCells s={d.b.summary} />
              </tr>
            </tbody>
          </table>
          <p className="muted">Score difference B − A: {signed(d.score_difference)}</p>
        </div>
      )}
    </section>
  );
}
