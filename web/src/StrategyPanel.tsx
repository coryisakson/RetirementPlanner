import {
  DEFAULT_STRATEGY,
  type BracketCeiling,
  type ConversionKind,
  type Scenario,
  type StrategyPlan,
  type Threshold,
  type WithdrawalKind,
} from "./api";
import { fromPercent, money, toPercent } from "./format";

export const WITHDRAWAL_OPTIONS: [WithdrawalKind, string][] = [
  ["baseline", "Baseline order: cash, taxable, pre-tax, Roth"],
  ["proportional", "Proportional: every account pro rata"],
  ["pretax_first", "Pre-tax first (401(k)/IRA bridge)"],
  ["bracket_fill", "Bracket fill: pre-tax to a ceiling, then taxable, then Roth"],
  ["tax_minimizing", "Tax-minimizing: run the candidates, keep the cheapest"],
];
export const CEILING_OPTIONS: [BracketCeiling, string][] = [
  ["deduction", "Standard + senior deduction (0% bracket, leaves 0% gains room)"],
  ["bracket_10", "Top of the 10% bracket"],
  ["bracket_12", "Top of the 12% bracket"],
  ["bracket_22", "Top of the 22% bracket"],
  ["bracket_24", "Top of the 24% bracket"],
  ["bracket_32", "Top of the 32% bracket"],
  ["bracket_35", "Top of the 35% bracket"],
];
export const CONVERSION_OPTIONS: [ConversionKind, string][] = [
  ["none", "No Roth conversions"],
  ["fixed", "Fixed amount a year"],
  ["fill_to_bracket", "Fill to a bracket"],
  ["fill_to_threshold", "Fill to a threshold"],
  ["schedule", "Fixed schedule (from the optimizer)"],
];
const THRESHOLD_OPTIONS: [Threshold, string][] = [
  ["irmaa_tier_1", "Stay under IRMAA tier 1"],
  ["irmaa_tier_2", "Stay under IRMAA tier 2"],
  ["aca_cliff", "Stay under the ACA subsidy cliff (ACA years)"],
  ["medicaid", "Stay under the Medicaid line (Medicaid years)"],
];

export function strategyOf(s: Scenario): StrategyPlan {
  return { ...DEFAULT_STRATEGY, ...s.strategy };
}

function year(v: string): number | null {
  return v === "" ? null : Number(v);
}

/** A fixed conversion schedule (the optimizer's "apply to plan"): the amounts per year and the
 * limits kept as a safety cap. Run the optimizer again to change it. */
function ScheduleSummary({ c }: { c: StrategyPlan["roth_conversion"] }) {
  const years = Object.entries(c.schedule ?? {}).sort(([a], [b]) => Number(a) - Number(b));
  const l = c.limits ?? {};
  const limits = [
    l.irmaa_tier ? `under IRMAA tier ${l.irmaa_tier}` : "",
    l.bracket ? `under the ${l.bracket.replace("bracket_", "")}% bracket top` : "",
    l.aca_cliff ? "under the ACA cliff" : "",
    l.medicaid ? "under the Medicaid line" : "",
    l.max_per_year ? `at most ${money(Number(l.max_per_year))}/yr (today's $)` : "",
    l.tax_from_taxable ? "tax paid from taxable" : "",
  ].filter(Boolean);
  return (
    <div className="field" data-testid="conversion-schedule">
      <span>
        {years.length} year{years.length === 1 ? "" : "s"} (nominal $)
        {limits.length > 0 && `; capped: ${limits.join(", ")}`}
      </span>
      <span className="small">
        {years.map(([y, v]) => `${y}: ${money(Number(v))}`).join(" · ") || "no conversions"}
      </span>
    </div>
  );
}

export default function StrategyPanel({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
}) {
  const st = strategyOf(scenario);
  const w = st.withdrawal;
  const c = st.roth_conversion;
  const set = (next: Partial<StrategyPlan>) =>
    onChange({ ...scenario, strategy: { ...st, ...next } });
  const setW = (next: Partial<StrategyPlan["withdrawal"]>) =>
    set({ withdrawal: { ...w, ...next } });
  const setC = (next: Partial<StrategyPlan["roth_conversion"]>) =>
    set({ roth_conversion: { ...c, ...next } });

  return (
    <fieldset className="strategy" aria-label="Strategy">
      <legend>Strategy</legend>
      <p className="help">
        The spending plan decides how much; the withdrawal policy decides from which accounts. Saved
        with the plan.
      </p>
      <div className="row">
        <label className="field">
          <span>Withdrawal policy</span>
          <select value={w.kind} onChange={(e) => setW({ kind: e.target.value as WithdrawalKind })}>
            {WITHDRAWAL_OPTIONS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {w.kind === "bracket_fill" && (
          <>
            <label className="field">
              <span>Fill pre-tax up to</span>
              <select
                value={w.ceiling ?? "bracket_12"}
                onChange={(e) => setW({ ceiling: e.target.value as BracketCeiling })}
              >
                {CEILING_OPTIONS.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={w.fill_beyond_need ?? false}
                onChange={(e) => setW({ fill_beyond_need: e.target.checked })}
              />
              Fill past the need before RMDs (surplus to brokerage)
            </label>
          </>
        )}
      </div>
      <div className="row">
        <label className="field">
          <span>Roth conversions</span>
          <select
            value={c.kind}
            onChange={(e) => {
              const kind = e.target.value as ConversionKind;
              setC(kind === "fixed" && !c.amount ? { kind, amount: "25000" } : { kind });
            }}
          >
            {CONVERSION_OPTIONS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {c.kind === "fixed" && (
          <label className="field">
            <span>Amount a year (today&apos;s $)</span>
            <input
              type="number"
              min={0}
              step={1000}
              value={c.amount ?? ""}
              onChange={(e) => setC({ amount: e.target.value })}
            />
          </label>
        )}
        {c.kind === "fill_to_bracket" && (
          <label className="field">
            <span>Convert up to</span>
            <select
              value={c.ceiling ?? "bracket_22"}
              onChange={(e) => setC({ ceiling: e.target.value as BracketCeiling })}
            >
              {CEILING_OPTIONS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {c.kind === "fill_to_threshold" && (
          <>
            <label className="field">
              <span>Threshold</span>
              <select
                value={c.threshold ?? "irmaa_tier_1"}
                onChange={(e) => setC({ threshold: e.target.value as Threshold })}
              >
                {THRESHOLD_OPTIONS.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Other years</span>
              <select
                value={c.fallback_ceiling ?? ""}
                onChange={(e) =>
                  setC({ fallback_ceiling: (e.target.value || null) as BracketCeiling | null })
                }
              >
                <option value="">No conversion</option>
                {CEILING_OPTIONS.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {c.kind === "schedule" && <ScheduleSummary c={c} />}
        {c.kind !== "none" && c.kind !== "schedule" && (
          <>
            <label className="field">
              <span>From year</span>
              <input
                type="number"
                placeholder={String(scenario.start_year)}
                value={c.start_year ?? ""}
                onChange={(e) => setC({ start_year: year(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>To year (blank: before RMDs)</span>
              <input
                type="number"
                value={c.end_year ?? ""}
                onChange={(e) => setC({ end_year: year(e.target.value) })}
              />
            </label>
          </>
        )}
      </div>
      <div className="row">
        <label className="check">
          <input
            type="checkbox"
            checked={st.ltcg_harvest}
            onChange={(e) => set({ ltcg_harvest: e.target.checked })}
          />
          Harvest gains in the 0% bracket
        </label>
        <label className="field">
          <span>Charitable giving inside spending ($/yr, today&apos;s $)</span>
          <input
            type="number"
            min={0}
            step={500}
            value={Number(st.charitable_giving)}
            onChange={(e) => set({ charitable_giving: e.target.value || "0" })}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={st.use_qcd}
            onChange={(e) => set({ use_qcd: e.target.checked })}
          />
          Give through QCDs from IRAs (70½+)
        </label>
        <label className="field">
          <span>Tax on pre-tax money left at the end (%)</span>
          <input
            type="number"
            min={0}
            max={60}
            step={1}
            value={toPercent(st.terminal_tax_rate)}
            onChange={(e) => set({ terminal_tax_rate: fromPercent(e.target.value || "0") })}
          />
        </label>
      </div>
    </fieldset>
  );
}
