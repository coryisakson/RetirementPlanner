import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type Ref } from "react";
import {
  fetchSimulationDefaults,
  getSimulationJob,
  startSimulation,
  type MarketModel,
  type MarketSettings,
  type MonteCarloParameters,
  type PathSummary,
  type Scenario,
  type SimulationJob,
  type SimulationResult,
  type SpendingKind,
  type SpendingStrategy,
  type StrategyRun,
} from "./api";
import { accountNameMap } from "./BalanceChart";
import FanChart from "./FanChart";
import { WithHelp } from "./FormFields";
import { fromPercent, money, percent, toPercent } from "./format";
import Explainer from "./Explainer";
import { useFocusResultOnFinish } from "./focusOnFinish";
import { monteCarloLead } from "./jobSummaries";
import HelpTip from "./HelpTip";
import { withoutRepoPaths } from "./labels";
import NumberInput, { BlockedNote, useNumberBlocked } from "./NumberInput";
import { JobVersionNote, POLL_MS } from "./OptimizerPanel";
import PageAnswer from "./PageAnswer";
import YearTable from "./YearTable";

export const SPENDING_LABELS: Record<SpendingKind, string> = {
  fixed: "Fixed (the plan's spending, indexed)",
  fixed_real: "4% rule (fixed real)",
  constant_percent: "Constant percentage",
  buckets: "Buckets (cash / bonds / growth)",
  guardrails: "Guardrails: cut after bad years, raise after good",
  floor_ceiling: "Floor and ceiling",
  vpw: "VPW (variable percentage)",
  rmd: "RMD-based (IRS divisor)",
  essentials: "Essentials vs discretionary",
};

export const MODEL_LABELS: Record<MarketModel, string> = {
  fixed: "Fixed returns (no paths)",
  lognormal: "Random returns (Monte Carlo)",
  bootstrap: "Shuffled history",
  historical: "Every historical start year",
  stress: "Stress tests only",
};

type Strategy = Partial<SpendingStrategy>;

const pct = (v: string) => percent(v, 1);

/** The dataset's volatility and correlation with the plan's fixed returns and inflation as the
 * means, so random paths centre on the plan's own assumptions (saved as `market.parameters`). */
export function planAverages(scenario: Scenario, defaults: MonteCarloParameters) {
  const { returns, inflation } = scenario.assumptions;
  return {
    ...defaults,
    mean: { ...defaults.mean, ...returns, inflation },
    source:
      "Means: the plan's fixed returns and inflation. Volatility and correlation: the bundled dataset.",
  };
}

const sameMeans = (a: MonteCarloParameters, b: MonteCarloParameters) =>
  Object.keys({ ...a.mean, ...b.mean }).every(
    (k) => Number(a.mean[k] ?? NaN) === Number(b.mean[k] ?? NaN),
  );

/** Says which averages the paths use against the plan's fixed returns, with a switch between the
 * dataset's means and the plan's (lognormal only; history models replay the dataset itself). */
function MeansNote({
  scenario,
  market,
  defaults,
  onChange,
}: {
  scenario: Scenario;
  market: Partial<MarketSettings>;
  defaults: MonteCarloParameters;
  onChange: (m: Partial<MarketSettings>) => void;
}) {
  const model = market.model ?? "fixed";
  if (model === "stress") return null;
  const planStocks = pct(scenario.assumptions.returns.stocks ?? "0");
  const dataStocks = pct(defaults.mean.stocks ?? "0");
  if (model === "bootstrap" || model === "historical") {
    return (
      <p className="small" data-testid="mc-means-note">
        {MODEL_LABELS[model]} uses the dataset&apos;s own returns (stocks averaged {dataStocks} a
        year), not your plan&apos;s {planStocks}.
      </p>
    );
  }
  const mine = planAverages(scenario, defaults);
  const own = market.parameters ?? null;
  const useMine = () =>
    onChange({ ...market, model: model === "fixed" ? "lognormal" : model, parameters: mine });
  const useData = () => onChange({ ...market, parameters: null });
  const means = (p: MonteCarloParameters) =>
    `stocks ${pct(p.mean.stocks ?? "0")}, bonds ${pct(p.mean.bonds ?? "0")}, inflation ${pct(p.mean.inflation ?? "0")}`;
  return (
    <p className="small" data-testid="mc-means-note">
      {own === null ? (
        <>
          Random returns average {dataStocks} a year for stocks, not your plan&apos;s {planStocks}.{" "}
          <button type="button" className="secondary" onClick={useMine}>
            Use my plan&apos;s averages
          </button>
        </>
      ) : (
        <>
          {sameMeans(own, mine)
            ? `Random returns centre on your plan's averages: ${means(own)}.`
            : `Random returns use the averages saved with this plan: ${means(own)}.`}{" "}
          <button type="button" className="secondary" onClick={useData}>
            Use the dataset&apos;s averages
          </button>
        </>
      )}
      <HelpTip id="mc.plan_averages" label="Plan averages" />
    </p>
  );
}

/** A dataset note for people: web addresses become links, repository paths are left out. */
export function SourceText({ text }: { text: string }) {
  const parts = withoutRepoPaths(text).split(/(https?:\/\/[^\s)]+)/);
  return (
    <>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a key={i} href={p} rel="noreferrer noopener">
            {new URL(p).hostname}
          </a>
        ) : (
          p
        ),
      )}
    </>
  );
}

function PercentField({
  label,
  value,
  fallback,
  onChange,
  help,
}: {
  label: string;
  value: string | null | undefined;
  fallback: string;
  onChange: (v: string) => void;
  help: string;
}) {
  return (
    <WithHelp help={help} label={`${label} (%)`}>
      <label className="field">
        <span>{label} (%)</span>
        <NumberInput
          step="any"
          value={toPercent(value ?? fallback)}
          onValue={(_, text) => onChange(fromPercent(text))}
        />
      </label>
    </WithHelp>
  );
}

function MoneyField({
  label,
  value,
  onChange,
  help,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (v: string | null) => void;
  help: string;
}) {
  return (
    <WithHelp help={help} label={label}>
      <label className="field">
        <span>{label}</span>
        <NumberInput
          nullable
          min={0}
          step={1000}
          value={value}
          onValue={(n, text) => onChange(n === null ? null : text)}
        />
      </label>
    </WithHelp>
  );
}

/** Essentials vs discretionary amounts, the share of the starting portfolio below which the
 * discretionary part is cut, and the size of the cut. */
export function EssentialsFields({
  value,
  onChange,
}: {
  value: Strategy;
  onChange: (s: Strategy) => void;
}) {
  const set = (next: Strategy) => onChange({ ...value, ...next });
  return (
    <div className="row">
      <MoneyField
        help="mc.essentials"
        label="Essentials (today's $)"
        value={value.essentials}
        onChange={(v) => set({ essentials: v ?? "0" })}
      />
      <MoneyField
        help="mc.discretionary"
        label="Discretionary (today's $)"
        value={value.discretionary}
        onChange={(v) => set({ discretionary: v ?? "0" })}
      />
      <PercentField
        help="mc.threshold"
        label="Cut below this share of the starting portfolio (real)"
        value={value.threshold}
        fallback="0.75"
        onChange={(v) => set({ threshold: v })}
      />
      <PercentField
        help="mc.discretionary_cut"
        label="Discretionary cut"
        value={value.discretionary_cut}
        fallback="0.5"
        onChange={(v) => set({ discretionary_cut: v })}
      />
    </div>
  );
}

/** A spending strategy and the parameters its rule uses (all saved with the plan). */
export function StrategyFields({
  value,
  onChange,
  label,
}: {
  value: Strategy;
  onChange: (s: Strategy) => void;
  label: string;
}) {
  const kind = value.kind ?? "fixed";
  const set = (next: Strategy) => onChange({ ...value, ...next });
  const usesRate = ["fixed_real", "constant_percent", "buckets", "guardrails", "floor_ceiling"];
  return (
    <fieldset aria-label={label}>
      <legend>{label}</legend>
      <div className="row">
        <WithHelp help="mc.strategy" label="Strategy">
          <label className="field">
            <span>Strategy</span>
            <select value={kind} onChange={(e) => set({ kind: e.target.value as SpendingKind })}>
              {(Object.keys(SPENDING_LABELS) as SpendingKind[]).map((k) => (
                <option key={k} value={k}>
                  {SPENDING_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
        </WithHelp>
        {kind !== "fixed" && (
          <WithHelp help="mc.start_year" label="From year (blank: first year nobody works)">
            <label className="field">
              <span>From year (blank: first year nobody works)</span>
              <NumberInput
                nullable
                value={value.start_year}
                onValue={(n) => set({ start_year: n })}
              />
            </label>
          </WithHelp>
        )}
        {usesRate.includes(kind) && (
          <PercentField
            help="mc.rate"
            label={
              kind === "constant_percent" || kind === "floor_ceiling" ? "Rate" : "First-year rate"
            }
            value={value.rate}
            fallback="0.04"
            onChange={(v) => set({ rate: v })}
          />
        )}
        {(kind === "fixed_real" || kind === "buckets" || kind === "guardrails") && (
          <MoneyField
            help="mc.initial_amount"
            label="Or first-year amount (today's $)"
            value={value.initial_amount}
            onChange={(v) => set({ initial_amount: v })}
          />
        )}
      </div>
      {kind === "guardrails" && (
        <div className="row">
          <PercentField
            help="mc.upper_guardrail"
            label="Upper guardrail"
            value={value.upper_guardrail}
            fallback="0.2"
            onChange={(v) => set({ upper_guardrail: v })}
          />
          <PercentField
            help="mc.lower_guardrail"
            label="Lower guardrail"
            value={value.lower_guardrail}
            fallback="0.2"
            onChange={(v) => set({ lower_guardrail: v })}
          />
          <PercentField
            help="mc.cut"
            label="Cut"
            value={value.cut}
            fallback="0.1"
            onChange={(v) => set({ cut: v })}
          />
          <PercentField
            help="mc.raise"
            label="Raise"
            value={value.raise_by}
            fallback="0.1"
            onChange={(v) => set({ raise_by: v })}
          />
          <WithHelp help="mc.no_cut_final_years" label="No cuts in the final years">
            <label className="field">
              <span>No cuts in the final years</span>
              <NumberInput
                min={0}
                value={value.no_cut_final_years ?? 15}
                onValue={(n) => set({ no_cut_final_years: n })}
              />
            </label>
          </WithHelp>
        </div>
      )}
      {kind === "floor_ceiling" && (
        <div className="row">
          <MoneyField
            help="mc.floor"
            label="Floor (today's $)"
            value={value.floor}
            onChange={(v) => set({ floor: v })}
          />
          <MoneyField
            help="mc.ceiling"
            label="Ceiling (today's $)"
            value={value.ceiling}
            onChange={(v) => set({ ceiling: v })}
          />
        </div>
      )}
      {kind === "vpw" && (
        <div className="row">
          <PercentField
            help="mc.stock_return"
            label="Stock real return"
            value={value.stock_return}
            fallback="0.05"
            onChange={(v) => set({ stock_return: v })}
          />
          <PercentField
            help="mc.bond_return"
            label="Bond real return"
            value={value.bond_return}
            fallback="0.019"
            onChange={(v) => set({ bond_return: v })}
          />
          <WithHelp help="mc.final_age" label="Final age">
            <label className="field">
              <span>Final age</span>
              <NumberInput value={value.final_age ?? 100} onValue={(n) => set({ final_age: n })} />
            </label>
          </WithHelp>
        </div>
      )}
      {kind === "buckets" && (
        <div className="row">
          <WithHelp help="mc.cash_years" label="Cash bucket (years)">
            <label className="field">
              <span>Cash bucket (years)</span>
              <NumberInput
                min={0}
                value={value.cash_years ?? "2"}
                onValue={(_, text) => set({ cash_years: text })}
              />
            </label>
          </WithHelp>
          <WithHelp help="mc.bond_years" label="Bond bucket (years)">
            <label className="field">
              <span>Bond bucket (years)</span>
              <NumberInput
                min={0}
                value={value.bond_years ?? "6"}
                onValue={(_, text) => set({ bond_years: text })}
              />
            </label>
          </WithHelp>
          <WithHelp help="mc.refill" label="Refill">
            <label className="field">
              <span>Refill</span>
              <select
                value={value.refill ?? "after_up_years"}
                onChange={(e) => set({ refill: e.target.value as SpendingStrategy["refill"] })}
              >
                <option value="after_up_years">From growth only after up years</option>
                <option value="annual">Every year</option>
              </select>
            </label>
          </WithHelp>
        </div>
      )}
      {kind === "essentials" && <EssentialsFields value={value} onChange={onChange} />}
    </fieldset>
  );
}

function MarketFields({
  value,
  onChange,
}: {
  value: Partial<MarketSettings>;
  onChange: (m: Partial<MarketSettings>) => void;
}) {
  const model = value.model ?? "fixed";
  const set = (next: Partial<MarketSettings>) => onChange({ ...value, ...next });
  return (
    <fieldset aria-label="Market model">
      <legend>Market model</legend>
      <div className="row">
        <WithHelp help="mc.model" label="Model">
          <label className="field">
            <span>Model</span>
            <select value={model} onChange={(e) => set({ model: e.target.value as MarketModel })}>
              {(Object.keys(MODEL_LABELS) as MarketModel[]).map((k) => (
                <option key={k} value={k}>
                  {MODEL_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
        </WithHelp>
        {(model === "lognormal" || model === "bootstrap") && (
          <>
            <WithHelp help="mc.paths" label="Paths">
              <label className="field">
                <span>Paths</span>
                <NumberInput
                  min={1}
                  max={10000}
                  value={value.paths ?? 1000}
                  onValue={(n) => set({ paths: n })}
                />
              </label>
            </WithHelp>
            <WithHelp help="mc.seed" label="Seed">
              <label className="field">
                <span>Seed</span>
                <NumberInput min={0} value={value.seed ?? 1} onValue={(n) => set({ seed: n })} />
              </label>
            </WithHelp>
          </>
        )}
        {model === "lognormal" && (
          <>
            <WithHelp
              help="mc.student_t_df"
              label="Fat tails: Student-t degrees of freedom (blank: normal)"
            >
              <label className="field">
                <span>Fat tails: Student-t degrees of freedom (blank: normal)</span>
                <NumberInput
                  nullable
                  min={3}
                  value={value.student_t_df}
                  onValue={(n) => set({ student_t_df: n })}
                />
              </label>
            </WithHelp>
            <PercentField
              help="mc.shock_probability"
              label="Bear-shock chance a year"
              value={value.shock_probability}
              fallback="0"
              onChange={(v) => set({ shock_probability: v })}
            />
            <PercentField
              help="mc.shock_return"
              label="Bear-shock stock return"
              value={value.shock_return}
              fallback="-0.25"
              onChange={(v) => set({ shock_return: v })}
            />
          </>
        )}
        {model === "bootstrap" && (
          <WithHelp help="mc.bootstrap_block" label="Block length (years)">
            <label className="field">
              <span>Block length (years)</span>
              <NumberInput
                min={1}
                max={30}
                value={value.bootstrap_block ?? 5}
                onValue={(n) => set({ bootstrap_block: n })}
              />
            </label>
          </WithHelp>
        )}
        {model === "historical" && (
          <>
            <WithHelp help="mc.replay_start_year" label="One start year (blank: every start year)">
              <label className="field">
                <span>One start year (blank: every start year)</span>
                <NumberInput
                  nullable
                  value={value.replay_start_year}
                  onValue={(n) => set({ replay_start_year: n })}
                />
              </label>
            </WithHelp>
            <WithHelp help="mc.replay_wrap" label="Wrap around to the dataset's first year">
              <label className="check">
                <input
                  type="checkbox"
                  checked={value.replay_wrap ?? false}
                  onChange={(e) => set({ replay_wrap: e.target.checked })}
                />
                Wrap around to the dataset&apos;s first year
              </label>
            </WithHelp>
          </>
        )}
      </div>
    </fieldset>
  );
}

function RunSummary({ run, title }: { run: StrategyRun; title: string }) {
  const s = run.stability;
  return (
    <dl className="tiles" aria-label={title}>
      <div>
        <dt>
          Success rate
          <HelpTip id="mc.success_rate" label="Success rate" />
        </dt>
        <dd data-testid="success-rate">{pct(run.success_rate)}</dd>
      </div>
      <div>
        <dt>
          Ending balance, median (10th)
          <HelpTip id="mc.ending_balance" label="Ending balance, median (10th)" />
        </dt>
        <dd>
          {money(Number(run.ending_balance.p50))}{" "}
          <span className="muted">({money(Number(run.ending_balance.p10))})</span>
        </dd>
      </div>
      <div>
        <dt>
          Left to heirs, median (10th)
          <HelpTip id="mc.net_to_heirs" label="Left to heirs, median (10th)" />
        </dt>
        <dd>
          {run.net_to_heirs
            ? `${money(Number(run.net_to_heirs.p50))} (${money(Number(run.net_to_heirs.p10))})`
            : "—"}
        </dd>
      </div>
      <div>
        <dt>
          Paths with a spending cut
          <HelpTip id="mc.cut_paths" label="Paths with a spending cut" />
        </dt>
        <dd>
          {pct(s.share_of_paths_with_a_cut)}{" "}
          <span className="muted">(deepest {pct(s.deepest_cut)})</span>
        </dd>
      </div>
      <div>
        <dt>
          Lowest real spend (any year; 10th pct of paths)
          <HelpTip id="mc.lowest_spend" label="Lowest real spend (any year; 10th pct of paths)" />
        </dt>
        <dd>
          {money(Number(s.lowest_spending_real))}{" "}
          <span className="muted">({money(Number(s.lowest_spending_real_p10))})</span>
        </dd>
      </div>
      <div>
        <dt>
          Worst path
          <HelpTip id="mc.worst_path" label="Worst path" />
        </dt>
        <dd className="small">
          {run.worst.label}:{" "}
          {run.worst.first_shortfall_year
            ? `short from ${run.worst.first_shortfall_year}`
            : `ends at ${money(Number(run.worst.ending_balance_real))}`}
        </dd>
      </div>
    </dl>
  );
}

function PathTable({ rows, label }: { rows: PathSummary[]; label: string }) {
  return (
    <div className="table-wrap">
      <table aria-label={label}>
        <thead>
          <tr>
            <th>Path</th>
            <th>Outcome</th>
            <th>Ending balance (real)</th>
            <th>Lowest real spend</th>
            <th>Left to heirs (real)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.index}>
              <td>{p.origin_year ?? p.label}</td>
              <td>{p.success ? "Lasts" : `Short from ${p.first_shortfall_year}`}</td>
              <td>{money(Number(p.ending_balance_real))}</td>
              <td>{money(Number(p.lowest_spending_real))}</td>
              <td>{p.net_to_heirs_real == null ? "—" : money(Number(p.net_to_heirs_real))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const worstFirst = (a: PathSummary, b: PathSummary) =>
  Number(a.success) - Number(b.success) ||
  (a.first_shortfall_year ?? 1e9) - (b.first_shortfall_year ?? 1e9) ||
  Number(a.ending_balance_real) - Number(b.ending_balance_real);

function Results({
  r,
  scenario,
  headingRef,
}: {
  r: SimulationResult;
  scenario: Scenario;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const m = r.main;
  const lead = monteCarloLead(r);
  const [traced, setTraced] = useState(m.traced[0]?.name ?? "");
  const shown = m.traced.find((t) => t.name === traced);
  const labels = shown
    ? accountNameMap(scenario.accounts, shown.result.account_info ?? {}, {
        taxpayer: scenario.taxpayer.name ?? "",
        spouse: scenario.spouse?.name ?? "",
      })
    : undefined;
  return (
    <section aria-label="Monte Carlo results">
      <h3 className="job-result-heading" tabIndex={-1} ref={headingRef}>
        Monte Carlo results
      </h3>
      <p className="small muted" data-testid="mc-lead-note">
        {lead.contrast}
      </p>
      <p className="muted" data-testid="mc-run-facts">
        {MODEL_LABELS[r.model]}, seed {r.seed}, {r.paths_completed} of {r.paths_requested} paths
        {r.truncated && " (stopped by the time limit)"}, {r.start_year}–{r.end_year}
        {r.runtime_seconds && `, ${r.runtime_seconds} s`}. All amounts in start-year dollars.
      </p>
      {r.dataset && (
        <p className="small" data-testid="mc-dataset">
          Historical data: {r.dataset}
        </p>
      )}
      <RunSummary run={m} title={`Results: ${m.description}`} />
      <p className="small">
        Balance fan chart <HelpTip id="mc.balance_fan" label="Balance fan chart" />
      </p>
      <FanChart
        bands={m.balance_bands}
        label="Balance fan chart"
        title="Portfolio at year end across paths (start-year dollars)"
      />
      <p className="small">
        Spending fan chart <HelpTip id="mc.spending_fan" label="Spending fan chart" />
      </p>
      <FanChart
        bands={m.spending_bands}
        label="Spending fan chart"
        title="Funded spending each year across paths (start-year dollars): spending stability"
      />
      <p className="small">
        {m.stability.explanation} Year-over-year real change: 10th{" "}
        {pct(m.stability.yearly_change.p10)}, median {pct(m.stability.yearly_change.p50)}, 90th{" "}
        {pct(m.stability.yearly_change.p90)}; on average {m.stability.mean_cut_years} cut years per
        path.
      </p>
      {r.comparison && r.paired && (
        <section aria-label="Strategy comparison">
          <h3>
            A: {r.paired.a} vs B: {r.paired.b} (same {r.paths_completed} paths)
          </h3>
          <RunSummary run={r.comparison} title={`Results: ${r.comparison.description}`} />
          <ul className="small">
            <li>
              Both last: {r.paired.both_succeed}; only A: {r.paired.only_a}; only B:{" "}
              {r.paired.only_b}; neither: {r.paired.neither}
            </li>
            <li>
              Ending balance B − A, median {money(Number(r.paired.ending_balance_difference.p50))}{" "}
              (10th {money(Number(r.paired.ending_balance_difference.p10))}, 90th{" "}
              {money(Number(r.paired.ending_balance_difference.p90))})
            </li>
            <li>
              Lowest real spend B − A, median{" "}
              {money(Number(r.paired.lowest_spending_difference.p50))}
            </li>
          </ul>
          <FanChart
            bands={r.comparison.spending_bands}
            label="Strategy B spending fan chart"
            title={`B: ${r.paired.b} — funded spending across the same paths (start-year dollars)`}
          />
        </section>
      )}
      {r.model === "historical" && (
        <>
          <h3>Worst historical start years</h3>
          <PathTable
            rows={[...m.path_summaries].sort(worstFirst).slice(0, 10)}
            label="Worst historical start years"
          />
        </>
      )}
      {r.stress.length > 0 && (
        <>
          <h3>
            Stress tests <HelpTip id="mc.stress_table" label="Stress tests" />
          </h3>
          <div className="table-wrap">
            <table aria-label="Stress tests">
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>Outcome</th>
                  <th>Ending balance (real)</th>
                  <th>Lowest real spend</th>
                </tr>
              </thead>
              <tbody>
                {r.stress.map((s) => (
                  <tr key={s.name} title={s.description}>
                    <td>
                      {s.label}
                      <div className="small muted">{s.description}</div>
                    </td>
                    <td>{s.success ? "Lasts" : `Short from ${s.first_shortfall_year}`}</td>
                    <td>{money(Number(s.ending_balance_real))}</td>
                    <td>{money(Number(s.lowest_spending_real))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {m.traced.length > 0 && (
        <>
          <h3>
            Show the math for one path{" "}
            <HelpTip id="mc.trace_path" label="Show the math for one path" />
          </h3>
          <label className="field">
            <span>Path</span>
            <select value={traced} onChange={(e) => setTraced(e.target.value)}>
              {m.traced.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name === "worst" ? "Worst path" : `${t.name.slice(1)}th percentile ending`}:{" "}
                  {t.result.return_path}
                </option>
              ))}
            </select>
          </label>
          {shown && <YearTable rows={shown.result.rows} real={true} labels={labels} />}
        </>
      )}
      <details>
        <summary>Method and parameters</summary>
        <p className="small">{r.method}</p>
        {r.parameters && (
          <p className="small" data-testid="mc-parameters">
            Means:{" "}
            {Object.entries(r.parameters.mean)
              .map(([k, v]) => `${k} ${pct(v)}`)
              .join(", ")}
            . Volatility:{" "}
            {Object.entries(r.parameters.vol)
              .map(([k, v]) => `${k} ${pct(v)}`)
              .join(", ")}
            . {r.parameters.source}
          </p>
        )}
      </details>
    </section>
  );
}

/** Monte Carlo, historical replay and stress tests for a saved version: the spending strategy
 * (edited in Budget and Market) and market model are plan inputs (saved with the version); a
 * second strategy can be compared on the same paths. */
export default function MonteCarloPanel({
  scenario,
  onChange,
  saved,
  onOpenBudgetMarket,
  onStatus,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
  saved: { planId: number; version: number } | null;
  /** Opens the Budget and Market panel, where the spending strategy is edited. */
  onOpenBudgetMarket?: () => void;
  /** Running state and the success rate of the last finished run (tab badge, headline). */
  onStatus?: (s: { running: boolean; successRate: string | null }) => void;
}) {
  const defaults = useQuery({
    queryKey: ["simulation-defaults"],
    queryFn: fetchSimulationDefaults,
    staleTime: Infinity,
  });
  const [compare, setCompare] = useState<Strategy | null>(null);
  const [stress, setStress] = useState(true);
  const [jobId, setJobId] = useState<number | null>(null);
  const strategy: Strategy = scenario.spending.strategy ?? { kind: "fixed" };
  const market: Partial<MarketSettings> = scenario.market ?? { model: "fixed" };
  // With no model chosen, the run button uses random returns for this run only (stored with
  // the job's request); the saved version keeps its own market settings.
  const noModel = market.model === undefined || market.model === "fixed";
  const start = useMutation({
    mutationFn: () =>
      startSimulation(saved!.planId, saved!.version, {
        compare_strategy: compare,
        stress,
        ...(noModel ? { market: { ...market, model: "lognormal" as const } } : {}),
      }),
    onSuccess: (j) => setJobId(j.id),
  });
  const job = useQuery<SimulationJob>({
    queryKey: ["simulation-job", jobId],
    queryFn: () => getSimulationJob(jobId!),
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
  const d = defaults.data;
  const done = j?.status === "done" ? (j.result ?? null) : null;
  const successRate = done?.main.success_rate ?? null;
  const { headingRef, markStart } = useFocusResultOnFinish(j?.status === "done" && !!j.result);
  useEffect(() => {
    onStatus?.({ running, successRate });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report changes only
  }, [running, successRate]);
  const paths = (market.paths ?? 1000).toLocaleString("en-US");
  const actions = saved && (
    <div className="actions">
      <button
        type="button"
        onClick={() => {
          markStart();
          start.mutate();
        }}
        disabled={running || blocked}
      >
        {running ? "Running…" : noModel ? `Run ${paths} random paths` : "Run Monte Carlo"}
      </button>
      <BlockedNote what="Running" />
      {j && running && (
        <label className="field">
          <span>
            Progress: {j.paths_done} of {j.paths_total} paths
          </span>
          <progress value={j.paths_done} max={Math.max(j.paths_total, 1)} />
        </label>
      )}
    </div>
  );
  return (
    <section className="panel" aria-label="Monte Carlo">
      {done ? (
        <PageAnswer live testId="mc-lead">
          {monteCarloLead(done).paths}
        </PageAnswer>
      ) : (
        <PageAnswer live>
          Not run yet: Market risk shows how often your savings last if returns vary.
          {saved !== null && !noModel && " Run paths below."}
        </PageAnswer>
      )}
      {noModel && actions}
      <p className="help">
        The spending strategy decides how much to spend each year; the tax engine still decides
        which accounts it comes from. Each path runs the full projection. Return, volatility and
        correlation defaults are statistics of the bundled historical dataset, used as assumptions,
        not forecasts.
      </p>
      <Explainer id="montecarlo" />
      <p data-testid="mc-spending-strategy">
        Spending strategy: {SPENDING_LABELS[strategy.kind ?? "fixed"]}.{" "}
        {onOpenBudgetMarket ? (
          <button type="button" className="link" onClick={onOpenBudgetMarket}>
            Change it in Budget and Market
          </button>
        ) : (
          "Change it in Budget and Market"
        )}
        .
      </p>
      <MarketFields value={market} onChange={(m) => onChange({ ...scenario, market: m })} />
      {d && (
        <MeansNote
          scenario={scenario}
          market={market}
          defaults={d.parameters}
          onChange={(m) => onChange({ ...scenario, market: m })}
        />
      )}
      {d && (
        <details>
          <summary>About the data</summary>
          <p className="small muted" data-testid="mc-defaults">
            Dataset: <SourceText text={d.dataset.source} /> Default means: stocks{" "}
            {pct(d.parameters.mean.stocks)}, bonds {pct(d.parameters.mean.bonds)}, inflation{" "}
            {pct(d.parameters.mean.inflation)}
            <HelpTip id="mc.mean" label="Default means" />; stock volatility{" "}
            {pct(d.parameters.vol.stocks)}
            <HelpTip id="mc.volatility" label="Volatility" />.
          </p>
        </details>
      )}
      <WithHelp help="mc.compare" label="Compare with a second strategy on the same paths">
        <label className="check">
          <input
            type="checkbox"
            checked={compare !== null}
            onChange={(e) => setCompare(e.target.checked ? { kind: "guardrails" } : null)}
          />
          Compare with a second strategy on the same paths
        </label>
      </WithHelp>
      {compare && (
        <StrategyFields label="Second strategy (B)" value={compare} onChange={setCompare} />
      )}
      <WithHelp help="mc.stress" label="Also run the stress tests">
        <label className="check">
          <input type="checkbox" checked={stress} onChange={(e) => setStress(e.target.checked)} />
          Also run the stress tests
        </label>
      </WithHelp>
      {saved === null ? (
        <p className="muted">Save the plan first: Monte Carlo runs on a saved version.</p>
      ) : (
        !noModel && actions
      )}
      {/* One fixed sentence per state: the poll updates the progress counts, not this text. */}
      <p className="visually-hidden" aria-live="polite">
        {running ? "Monte Carlo is running." : j?.status === "done" ? "Monte Carlo finished." : ""}
      </p>
      {j && saved && <JobVersionNote jobVersion={j.version} current={saved.version} />}
      {(start.error ?? job.error) && (
        <p role="alert" className="error">
          {(start.error ?? job.error)?.message}
        </p>
      )}
      {j?.status === "failed" && (
        <p role="alert" className="error">
          Monte Carlo failed: {j.error}
        </p>
      )}
      {j?.status === "done" && j.result && (
        <Results r={j.result} scenario={scenario} headingRef={headingRef} />
      )}
    </section>
  );
}
