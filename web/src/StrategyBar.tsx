import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  compareVersions,
  type ConversionKind,
  type MarketModel,
  type PersonPlan,
  type ProjectionResult,
  type Scenario,
  type SpendingKind,
  type Threshold,
  type WithdrawalKind,
} from "./api";
import { ComparisonTable } from "./ComparePage";
import { money } from "./format";
import { Icon } from "./icons";
import { EssentialsFields, MODEL_LABELS, SPENDING_LABELS } from "./MonteCarloPanel";
import { Field } from "./FormFields";
import NumberInput from "./NumberInput";
import { SocialSecuritySwitches, SurplusSwitches } from "./PlanSwitches";
import StrategyGlossary from "./StrategyGlossary";
import { CONVERSION_OPTIONS, strategyOf, WITHDRAWAL_OPTIONS } from "./StrategyPanel";
import { useStoredFlag } from "./Tabs";

/** At most this many options can be pinned for comparison. */
export const MAX_PINS = 4;

/** A saved version pinned for side-by-side comparison, with the headline seen when pinned. */
export interface Pin {
  plan_id: number;
  version: number;
  label: string;
  lifetime_tax: string | null;
}

const short = (label: string) => label.split(/[:(]/)[0].trim();

/** Essentials vs discretionary needs at least one non-zero amount (the server rejects 0 and 0). */
export function essentialsError(s: Scenario): string | null {
  const st = s.spending.strategy;
  if (st?.kind !== "essentials") return null;
  return Number(st.essentials ?? 0) || Number(st.discretionary ?? 0)
    ? null
    : "Enter essential and discretionary spending: at least one must be above 0.";
}

/** The spending strategy after picking `kind`. Essentials vs discretionary starts as a 70/30 split of
 * the plan's annual spending (whole dollars, summing to it), unless amounts are already entered. */
function withSpendingKind(s: Scenario, kind: SpendingKind): Scenario["spending"] {
  const strategy = { ...s.spending.strategy, kind };
  const entered = Number(strategy.essentials ?? 0) || Number(strategy.discretionary ?? 0);
  if (kind === "essentials" && !entered) {
    const annual = Math.round(Number(s.spending.annual) || 0);
    const essentials = Math.round(annual * 0.7);
    strategy.essentials = String(essentials);
    strategy.discretionary = String(annual - essentials);
  }
  return { ...s.spending, strategy };
}

/** Where a fill-to-threshold conversion stops, in a few words. */
const CONVERSION_STOPS: Record<Threshold, string> = {
  irmaa_tier_1: "Roth below the Medicare surcharge",
  irmaa_tier_2: "Roth to Medicare surcharge tier 1",
  aca_cliff: "Roth to the ACA cliff",
  aca_target: "Roth to your ACA cap",
  medicaid: "Roth to the Medicaid line",
};

/** "Guardrails · Bracket fill · Roth below the Medicare surcharge · SS 67/70 · Random returns". */
export function strategyLabel(s: Scenario): string {
  const st = strategyOf(s);
  const w = WITHDRAWAL_OPTIONS.find(([k]) => k === st.withdrawal.kind)?.[1] ?? st.withdrawal.kind;
  const c = st.roth_conversion;
  const conv =
    c.kind === "none"
      ? "no conversions"
      : c.kind === "fill_to_threshold"
        ? CONVERSION_STOPS[c.threshold ?? "irmaa_tier_1"]
        : c.kind === "fill_to_bracket"
          ? `Roth to ${(c.ceiling ?? "bracket_22").replace("bracket_", "")}% top`
          : c.kind === "fixed"
            ? `Roth ${money(Number(c.amount ?? 0))}/yr`
            : "Roth schedule";
  const ages = [s.taxpayer, s.spouse]
    .filter((p): p is PersonPlan => !!p?.social_security)
    .map((p) => p.social_security!.claim_age_years)
    .join("/");
  // Never claim wins over the claim-at-62 switch (the form keeps them exclusive).
  const ss = s.never_claim_social_security
    ? "no Social Security"
    : s.ss_claim_early_reinvest
      ? "SS 62, invested"
      : ages
        ? `SS ${ages}`
        : "";
  const surplus = s.reinvest_surplus ? "surplus invested" : "";
  // Only an override is worth a word; "as in the tax rules" is the default.
  const cliff = s.law?.aca_subsidy_cliff;
  const law = cliff == null ? "" : `ACA cliff ${cliff ? "on" : "off"}`;
  const spend = short(SPENDING_LABELS[s.spending.strategy?.kind ?? "fixed"]);
  const model = short(MODEL_LABELS[s.market?.model ?? "fixed"]);
  // Same order as the controls in the expanded bar: spending first.
  return [spend, short(w), conv, ss, surplus, law, model].filter(Boolean).join(" · ");
}

function Headline({
  result,
  real,
  successRate,
}: {
  result: ProjectionResult | undefined;
  real: boolean;
  successRate: string | null;
}) {
  const s = result?.summary;
  const v = (x: string | null | undefined) => (x == null ? "—" : money(Number(x)));
  const items: [string, string][] = [
    ["Lifetime federal tax", v(s?.lifetime_federal_tax)],
    [
      `Ending balance${real ? " (real)" : ""}`,
      v(real ? s?.ending_balance_real : s?.ending_balance),
    ],
    ["Success rate", successRate == null ? "—" : `${(Number(successRate) * 100).toFixed(1)}%`],
    ["Net to heirs", v(real ? s?.net_to_heirs_real : s?.net_to_heirs)],
    ["First RMD year", s ? String(s.first_rmd_year ?? "None") : "—"],
    ["RMD alone taxed from", result ? String(result.rmd_outlook.threshold_year ?? "Never") : "—"],
  ];
  return (
    <dl className="headline" aria-label="Headline metrics">
      {items.map(([k, val]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{val}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The active strategy with quick-change controls, the headline metrics, and pinned options. */
export function StrategyBar({
  scenario,
  onChange,
  result,
  real,
  onReal,
  successRate,
  pins,
  onPin,
  onUnpin,
  pinState,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
  result: ProjectionResult | undefined;
  real: boolean;
  onReal: (real: boolean) => void;
  successRate: string | null;
  pins: Pin[];
  onPin: () => void;
  onUnpin: (p: Pin) => void;
  /** Why pinning is not possible now (null: it is), or that it saves first. */
  pinState: { disabled: string | null; savesFirst: boolean; pending: boolean };
}) {
  const st = strategyOf(scenario);
  const setSt = (next: Partial<typeof st>) =>
    onChange({ ...scenario, strategy: { ...st, ...next } });
  const setPlan = (patch: Partial<Scenario>) => onChange({ ...scenario, ...patch });
  const cliff = scenario.law?.aca_subsidy_cliff ?? null;
  const people = (["taxpayer", "spouse"] as const).filter((k) => scenario[k]?.social_security);
  const [open, setOpen] = useStoredFlag("strategyBarOpen", false);
  const [glossary, setGlossary] = useState(false);
  return (
    <section className="strategy-bar assumption-bar" aria-label="Strategy bar">
      <div className="assumption-bar-head">
        <strong className="assumption-bar-label">Active strategy:</strong>
        <span
          className="assumption-bar-summary"
          data-testid="active-strategy"
          title={strategyLabel(scenario)}
        >
          {strategyLabel(scenario)}
        </span>
        <button
          type="button"
          className="assumption-bar-toggle"
          aria-expanded={open}
          aria-controls="strategy-bar-body"
          aria-label="Change strategy"
          onClick={() => setOpen(!open)}
        >
          <span aria-hidden="true">{open ? "▴" : "▾"}</span>
        </button>
      </div>
      {/* Hidden, not unmounted: the fields stay in the page and keep their state. */}
      <div id="strategy-bar-body" hidden={!open}>
        <div className="quick">
          <label className="field">
            <span>Spending strategy</span>
            <select
              value={scenario.spending.strategy?.kind ?? "fixed"}
              onChange={(e) =>
                onChange({
                  ...scenario,
                  spending: withSpendingKind(scenario, e.target.value as SpendingKind),
                })
              }
            >
              {(Object.keys(SPENDING_LABELS) as SpendingKind[]).map((k) => (
                <option key={k} value={k}>
                  {SPENDING_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          {scenario.spending.strategy?.kind === "essentials" && (
            <div className="essentials-fields">
              <EssentialsFields
                value={scenario.spending.strategy}
                onChange={(strategy) =>
                  onChange({ ...scenario, spending: { ...scenario.spending, strategy } })
                }
              />
              <p className="muted small">Starts as a 70/30 split of your annual spending</p>
            </div>
          )}
          <label className="field">
            <span>Withdrawal policy</span>
            <select
              value={st.withdrawal.kind}
              onChange={(e) =>
                setSt({ withdrawal: { ...st.withdrawal, kind: e.target.value as WithdrawalKind } })
              }
            >
              {WITHDRAWAL_OPTIONS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Roth conversion policy</span>
            <select
              value={st.roth_conversion.kind}
              onChange={(e) => {
                const kind = e.target.value as ConversionKind;
                const c = st.roth_conversion;
                setSt({
                  roth_conversion:
                    kind === "fixed" && !c.amount
                      ? { ...c, kind, amount: "25000" }
                      : { ...c, kind },
                });
              }}
            >
              {CONVERSION_OPTIONS.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {people.map((k) => {
            const p = scenario[k]!;
            const ss = p.social_security!;
            return (
              <label className="field narrow" key={k}>
                <span>{p.name || k} SS claim age</span>
                <NumberInput
                  min={62}
                  max={70}
                  value={ss.claim_age_years}
                  onValue={(n) =>
                    onChange({
                      ...scenario,
                      [k]: {
                        ...p,
                        social_security: { ...ss, claim_age_years: n },
                      },
                    })
                  }
                />
              </label>
            );
          })}
          <label className="field">
            <span>Market model</span>
            <select
              value={scenario.market?.model ?? "fixed"}
              onChange={(e) =>
                onChange({
                  ...scenario,
                  market: { ...scenario.market, model: e.target.value as MarketModel },
                })
              }
            >
              {(Object.keys(MODEL_LABELS) as MarketModel[]).map((k) => (
                <option key={k} value={k}>
                  {MODEL_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="switches">
          <legend>Social Security</legend>
          <SocialSecuritySwitches scenario={scenario} set={setPlan} />
        </fieldset>
        <fieldset className="switches">
          <legend>Surplus</legend>
          <SurplusSwitches scenario={scenario} set={setPlan} />
        </fieldset>
        <fieldset className="switches">
          <legend>Tax law assumptions</legend>
          <Field label="ACA 400% FPL subsidy cliff (law scenario)" help="health.aca_cliff">
            <select
              value={cliff == null ? "rules" : cliff ? "on" : "off"}
              onChange={(e) =>
                setPlan({
                  law: {
                    ...scenario.law,
                    aca_subsidy_cliff: e.target.value === "rules" ? null : e.target.value === "on",
                  },
                })
              }
            >
              <option value="rules">As in the tax rules</option>
              <option value="on">On (no credit above 400% FPL)</option>
              <option value="off">Off (credit continues above 400%)</option>
            </select>
          </Field>
        </fieldset>
        <p className="glossary-link">
          <button
            type="button"
            className="link"
            aria-haspopup="dialog"
            onClick={() => setGlossary(true)}
          >
            <Icon name="book" size={16} /> What do these mean?
          </button>
        </p>
        <div className="actions">
          <fieldset className="toggle">
            <legend className="visually-hidden">Dollars</legend>
            <label>
              <input type="radio" name="dollars" checked={!real} onChange={() => onReal(false)} />
              Nominal
            </label>
            <label>
              <input type="radio" name="dollars" checked={real} onChange={() => onReal(true)} />
              Real (start-year $)
            </label>
          </fieldset>
          <button
            type="button"
            className="secondary"
            onClick={onPin}
            disabled={pinState.disabled !== null || pinState.pending}
            title={pinState.disabled ?? (pinState.savesFirst ? "Saves a new version first" : "")}
          >
            {pinState.pending ? "Keeping…" : "Keep this option to compare"}
          </button>
          <span className="muted small">
            {pinState.disabled ??
              (pinState.savesFirst ? "Pinning saves the edits as a new version." : "")}
          </span>
        </div>
        <Headline result={result} real={real} successRate={successRate} />
      </div>
      {glossary && (
        <StrategyGlossary
          selected={{
            spending: scenario.spending.strategy?.kind ?? "fixed",
            withdrawal: st.withdrawal.kind,
            conversion: st.roth_conversion.kind,
            market: scenario.market?.model ?? "fixed",
            switches: [
              scenario.never_claim_social_security && "never_claim",
              scenario.ss_claim_early_reinvest && "claim_early",
              scenario.reinvest_surplus && "reinvest_surplus",
              scenario.law?.aca_subsidy_cliff != null && "aca_cliff",
            ].filter((k): k is string => !!k),
            dollars: real ? "real" : "nominal",
          }}
          onClose={() => setGlossary(false)}
        />
      )}
      {essentialsError(scenario) && (
        <p role="alert" aria-label="Essentials vs discretionary" className="error">
          {essentialsError(scenario)}
        </p>
      )}
      {pins.length > 0 && (
        <ul className="chips" aria-label="Pinned options">
          {pins.map((p) => (
            <li key={`${p.plan_id}:${p.version}`} className="chip">
              <span>
                v{p.version}: {p.label}
                {p.lifetime_tax && (
                  <span className="muted"> · tax {money(Number(p.lifetime_tax))}</span>
                )}
              </span>
              <button
                type="button"
                className="link"
                aria-label={`Unpin version ${p.version}`}
                onClick={() => onUnpin(p)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The pinned options side by side through the comparison endpoint (winner per metric). The
 * result is cached by the pinned set, so switching tabs does not run it again. */
export function PinnedComparison({ pins }: { pins: Pin[] }) {
  const items = pins.map((p) => ({ plan_id: p.plan_id, version: p.version }));
  const [enabled, setEnabled] = useState(false);
  const cmp = useQuery({
    queryKey: ["pinned-compare", items],
    queryFn: () => compareVersions(items, null),
    enabled: enabled && items.length >= 2,
    staleTime: Infinity,
    retry: false,
  });
  return (
    <section aria-label="Pinned options comparison" className="panel">
      <h3>Pinned options side by side</h3>
      {pins.length < 2 ? (
        <p className="muted">
          Pin at least two options with &quot;Keep this option to compare&quot; on the strategy bar
          (up to {MAX_PINS}). Each pin is a saved version, so it can be reopened later.
        </p>
      ) : (
        <>
          <p className="muted">{pins.map((p) => `v${p.version}: ${p.label}`).join(" | ")}</p>
          {!enabled && (
            <button type="button" onClick={() => setEnabled(true)}>
              Compare pinned options
            </button>
          )}
        </>
      )}
      {cmp.isFetching && <p className="muted">Comparing…</p>}
      {cmp.error && (
        <p role="alert" className="error">
          {cmp.error.message}
        </p>
      )}
      {cmp.data && items.length >= 2 && (
        <>
          <p data-testid="pinned-reason">{cmp.data.comparison.reason}</p>
          <ComparisonTable data={cmp.data} />
        </>
      )}
    </section>
  );
}
