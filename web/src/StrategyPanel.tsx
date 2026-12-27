import { useState } from "react";
import HelpTip from "./HelpTip";
import NumberInput from "./NumberInput";
import {
  applyPreset,
  DEFAULT_STRATEGY,
  type BracketCeiling,
  type ConversionKind,
  type Scenario,
  type StrategyPlan,
  type StrategyPreset,
  type Threshold,
  type WithdrawalKind,
} from "./api";
import { fromPercent, money, toPercent } from "./format";
import { CAP_PRESETS, irmaaLimitLabel } from "./labels";
import { stableText } from "./sameStrategy";

/** Buffer a cap starts with: the near-cliff margin, so the plan never lands on the exact dollar. */
const DEFAULT_CAP_BUFFER = 5000;

export const WITHDRAWAL_OPTIONS: [WithdrawalKind, string][] = [
  ["baseline", "Simple order: cash → brokerage → pre-tax → Roth"],
  ["proportional", "Proportional: every account pro rata"],
  ["pretax_first", "Pre-tax first (401(k)/IRA bridge)"],
  ["bracket_fill", "Fill a low tax bracket from pre-tax first (then brokerage, then Roth)"],
  ["tax_minimizing", "Tax-minimizing: run the candidates, keep the cheapest"],
  ["cap_fill", "ACA cap fill: spend from cash, basis and Roth first, pre-tax only up to the cap"],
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
  ["irmaa_tier_1", "Stay out of the Medicare surcharge"],
  ["irmaa_tier_2", "Stay at or under Medicare surcharge tier 1"],
  ["aca_cliff", "Stay under the ACA subsidy cliff (ACA years)"],
  ["aca_target", "Stay under an ACA cap you choose (ACA years)"],
  ["medicaid", "Stay under the Medicaid line (Medicaid years)"],
];

export function strategyOf(s: Scenario): StrategyPlan {
  return { ...DEFAULT_STRATEGY, ...s.strategy };
}

/** A fixed conversion schedule (the optimizer's "apply to plan"): the amounts per year and the
 * limits kept as a safety cap. Run the optimizer again to change it. */
function ScheduleSummary({ c }: { c: StrategyPlan["roth_conversion"] }) {
  const years = Object.entries(c.schedule ?? {}).sort(([a], [b]) => Number(a) - Number(b));
  const l = c.limits ?? {};
  const limits = [
    l.irmaa_tier ? irmaaLimitLabel(l.irmaa_tier).toLowerCase() : "",
    l.bracket ? `under the ${l.bracket.replace("bracket_", "")}% bracket top` : "",
    l.aca_fpl_pct ? `under ${l.aca_fpl_pct}% of the poverty line (ACA)` : "",
    !l.aca_fpl_pct && l.aca_cliff ? "under the ACA cliff" : "",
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
  presets = [],
  onChange,
}: {
  scenario: Scenario;
  presets?: StrategyPreset[];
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

  // The ACA MAGI cap lives in two places the engine reads: the cap-fill withdrawal and the
  // conversion limits. The control keeps them equal.
  const cap = w.magi_cap_fpl_pct ?? c.limits?.aca_fpl_pct ?? null;
  const buffer = w.magi_buffer_usd ?? c.limits?.aca_buffer_usd ?? 0;
  const [customCap, setCustomCap] = useState(false);
  const capMode =
    customCap || (cap !== null && !CAP_PRESETS.some(([p]) => p === cap))
      ? "custom"
      : cap === null
        ? "off"
        : String(cap);
  const setCap = (pct: number | null, usd: number) =>
    set({
      withdrawal: {
        ...w,
        kind: pct === null ? (w.kind === "cap_fill" ? "baseline" : w.kind) : capKind(w.kind),
        magi_cap_fpl_pct: pct,
        magi_buffer_usd: pct === null ? 0 : usd,
      },
      roth_conversion: {
        ...c,
        ...(pct !== null && c.kind === "fill_to_threshold" && c.threshold === "aca_target"
          ? { aca_target_fpl_pct: pct }
          : {}),
        limits: { ...c.limits, aca_fpl_pct: pct, aca_buffer_usd: pct === null ? 0 : usd },
      },
    });
  const capKind = (k: WithdrawalKind): WithdrawalKind => (k === "baseline" ? "cap_fill" : k);

  const rule = WITHDRAWAL_OPTIONS.find(([k]) => k === w.kind)?.[1] ?? w.kind;

  // The settings are an input on a results page: folded, with the rule in force on the fold line.
  return (
    <details className="strategy-fold" data-testid="strategy-fold">
      <summary>
        Change the withdrawal rule <span className="muted small">({rule})</span>
      </summary>
      <fieldset className="strategy" aria-label="Strategy">
        <legend>Strategy</legend>
        <p className="help">
          The spending plan decides how much; the withdrawal policy decides from which accounts.
          Saved with the plan.
        </p>
        {presets.length > 0 && (
          <div className="segmented" role="group" aria-label="Strategy presets">
            {presets.map((p) => {
              const applied = applyPreset(scenario, p);
              const active =
                stableText({ s: strategyOf(applied), l: applied.law }) ===
                stableText({ s: st, l: scenario.law });
              return (
                <button
                  key={p.key}
                  type="button"
                  className={active ? "active" : "secondary"}
                  aria-pressed={active}
                  title={p.description}
                  onClick={() => {
                    setCustomCap(false);
                    onChange(applied);
                  }}
                >
                  {p.label}
                  {active && <span aria-hidden="true"> ✓</span>}
                </button>
              );
            })}
          </div>
        )}
        <div className="row">
          <label className="field">
            <span>Keep income under an ACA line</span>
            <select
              value={capMode}
              onChange={(e) => {
                const v = e.target.value;
                setCustomCap(v === "custom");
                if (v === "off") setCap(null, 0);
                else if (v !== "custom") setCap(Number(v), buffer || DEFAULT_CAP_BUFFER);
                else if (cap === null) setCap(300, buffer || DEFAULT_CAP_BUFFER);
              }}
            >
              <option value="off">No cap</option>
              {CAP_PRESETS.map(([pct, label]) => (
                <option key={pct} value={pct}>
                  {label}
                </option>
              ))}
              <option value="custom">Custom cap…</option>
            </select>
          </label>
          {capMode === "custom" && (
            <label className="field">
              <span>Cap (% of poverty line)</span>
              <NumberInput
                nullable
                min={100}
                max={800}
                step={10}
                value={cap}
                onValue={(n) => setCap(n, buffer)}
              />
            </label>
          )}
          {cap !== null && (
            <label className="field">
              <span>Safety buffer under the cap ($)</span>
              <NumberInput min={0} step={500} value={buffer} onValue={(n) => setCap(cap, n)} />
            </label>
          )}
        </div>
        {cap !== null && (
          <p className="help">
            Keeps ACA income under {cap}% of the poverty line less the buffer, in years on a
            marketplace plan. Conversions always respect it; withdrawals do when the policy is ACA
            cap fill. Years without ACA coverage are unaffected.
          </p>
        )}
        <div className="row">
          <label className="field">
            <span>Withdrawal policy</span>
            <select
              value={w.kind}
              onChange={(e) => setW({ kind: e.target.value as WithdrawalKind })}
            >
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
                Fill past the need before RMDs (the extra is invested in your brokerage account)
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
              <NumberInput
                min={0}
                step={1000}
                value={c.amount}
                onValue={(_, text) => setC({ amount: text })}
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
              {c.threshold === "aca_target" && (
                <label className="field">
                  <span>ACA target (% of poverty line)</span>
                  <NumberInput
                    min={100}
                    max={800}
                    step={10}
                    value={c.aca_target_fpl_pct ?? 400}
                    onValue={(n) => setC({ aca_target_fpl_pct: n })}
                  />
                </label>
              )}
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
                <NumberInput
                  nullable
                  placeholder={String(scenario.start_year)}
                  value={c.start_year}
                  onValue={(n) => setC({ start_year: n })}
                />
              </label>
              <label className="field">
                <span>To year (blank: before RMDs)</span>
                <NumberInput nullable value={c.end_year} onValue={(n) => setC({ end_year: n })} />
              </label>
              <label className="field">
                <span>Pay the conversion tax from</span>
                <select
                  value={c.tax_paid_from ?? "leftover"}
                  onChange={(e) =>
                    setC({ tax_paid_from: e.target.value as "withdrawals" | "leftover" })
                  }
                >
                  <option value="leftover">Spending leftover while working (default)</option>
                  <option value="withdrawals">Withdrawals (years with no leftover)</option>
                </select>
                <HelpTip id="conversion.tax_paid_from" label="Pay the conversion tax from" />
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
            <NumberInput
              min={0}
              step={500}
              value={Number(st.charitable_giving)}
              onValue={(_, text) => set({ charitable_giving: text })}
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
        </div>
        <details className="advanced">
          <summary>Advanced</summary>
          <div className="row">
            <label className="field">
              <span>Tax rate your heirs pay on leftover pre-tax money (%)</span>
              <NumberInput
                min={0}
                max={60}
                step={1}
                value={toPercent(st.terminal_tax_rate)}
                onValue={(_, text) => set({ terminal_tax_rate: fromPercent(text) })}
              />
              <HelpTip
                id="strategy.terminal_tax_rate"
                label="Tax rate your heirs pay on leftover pre-tax money"
              />
            </label>
          </div>
        </details>
      </fieldset>
    </details>
  );
}
