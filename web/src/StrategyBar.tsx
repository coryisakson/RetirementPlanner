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
  type WithdrawalKind,
} from "./api";
import { ComparisonTable } from "./ComparePage";
import { money } from "./format";
import { MODEL_LABELS, SPENDING_LABELS } from "./MonteCarloPanel";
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

/** "Guardrails · Bracket fill · Roth to IRMAA tier 1 · SS 67/70 · Monte Carlo". */
export function strategyLabel(s: Scenario): string {
  const st = strategyOf(s);
  const w = WITHDRAWAL_OPTIONS.find(([k]) => k === st.withdrawal.kind)?.[1] ?? st.withdrawal.kind;
  const c = st.roth_conversion;
  const conv =
    c.kind === "none"
      ? "no conversions"
      : c.kind === "fill_to_threshold"
        ? `Roth to ${(c.threshold ?? "irmaa_tier_1").replace(/_/g, " ")}`
        : c.kind === "fill_to_bracket"
          ? `Roth to ${(c.ceiling ?? "bracket_22").replace("bracket_", "")}% top`
          : c.kind === "fixed"
            ? `Roth ${money(Number(c.amount ?? 0))}/yr`
            : "Roth schedule";
  const ages = [s.taxpayer, s.spouse]
    .filter((p): p is PersonPlan => !!p?.social_security)
    .map((p) => p.social_security!.claim_age_years)
    .join("/");
  const spend = short(SPENDING_LABELS[s.spending.strategy?.kind ?? "fixed"]);
  const model = short(MODEL_LABELS[s.market?.model ?? "fixed"]);
  // Same order as the controls in the expanded bar: spending first.
  return [spend, short(w), conv, ages ? `SS ${ages}` : "", model].filter(Boolean).join(" · ");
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
  running,
  onRun,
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
  running: boolean;
  onRun: () => void;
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
  const people = (["taxpayer", "spouse"] as const).filter((k) => scenario[k]?.social_security);
  const [open, setOpen] = useStoredFlag("strategyBarOpen", false);
  return (
    <section className="strategy-bar" aria-label="Strategy bar">
      <p className="strategy-line">
        <strong>Active strategy:</strong>{" "}
        <span data-testid="active-strategy">{strategyLabel(scenario)}</span>{" "}
        <button
          type="button"
          className="link"
          aria-expanded={open}
          aria-controls="strategy-bar-body"
          aria-label="Change strategy"
          onClick={() => setOpen(!open)}
        >
          Change <span aria-hidden="true">{open ? "▴" : "▾"}</span>
        </button>
      </p>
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
                  spending: {
                    ...scenario.spending,
                    strategy: {
                      ...scenario.spending.strategy,
                      kind: e.target.value as SpendingKind,
                    },
                  },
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
                <input
                  type="number"
                  min={62}
                  max={70}
                  value={ss.claim_age_years}
                  onChange={(e) =>
                    onChange({
                      ...scenario,
                      [k]: {
                        ...p,
                        social_security: { ...ss, claim_age_years: Number(e.target.value) },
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
        <div className="actions">
          <button type="button" onClick={onRun} disabled={running}>
            {running ? "Running…" : "Run projection"}
          </button>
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
            {pinState.pending ? "Pinning…" : "Pin for comparison"}
          </button>
          <span className="muted small">
            {pinState.disabled ??
              (pinState.savesFirst ? "Pinning saves the edits as a new version." : "")}
          </span>
        </div>
        <Headline result={result} real={real} successRate={successRate} />
      </div>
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
          Pin at least two options with &quot;Pin for comparison&quot; on the strategy bar (up to{" "}
          {MAX_PINS}). Each pin is a saved version, so it can be reopened later.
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
