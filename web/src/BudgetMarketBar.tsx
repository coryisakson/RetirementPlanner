import { useEffect, useRef, useState } from "react";
import type { ProjectionResult, Scenario } from "./api";
import BudgetTotals, { budgetTotalSummary } from "./BudgetTotals";
import Explainer from "./Explainer";
import { Check, MoneyInput, PercentInput } from "./FormFields";
import { money, percent } from "./format";
import { SPENDING_FLOOR_NOTE, SPENDING_NOTE } from "./help";
import { Icon } from "./icons";
import { personNames } from "./labels";
import { collectInvalid, issueSignature, type FieldIssue } from "./issues";
import { StrategyFields } from "./MonteCarloPanel";
import OneOffSpendingFields from "./OneOffSpending";
import { RecountContext } from "./RepeatingList";
import { useStoredFlag } from "./Tabs";

const RETURN_CLASSES = [
  ["stocks", "Stocks"],
  ["bonds", "Bonds"],
  ["cash", "Cash"],
  ["real_estate", "Real estate"],
] as const;

const TITLE = "Budget and Market";

/** Spending and assumptions have values: the panel starts collapsed to its summary. A new or empty
 * plan (nothing to summarize) starts expanded so there is something to fill in. */
export function isPopulated(s: Scenario): boolean {
  const r = s.assumptions.returns;
  return (
    Number(s.spending.annual) > 0 &&
    s.assumptions.inflation !== "" &&
    RETURN_CLASSES.every(([k]) => r[k] != null && r[k] !== "")
  );
}

/** "Spend $90,000/yr, rises with inflation · Stocks 6.0%, Bonds 3.5% ... · Inflation 2.5%". */
export function budgetMarketSummary(s: Scenario): string {
  const r = s.assumptions.returns;
  const spend = `Spend ${money(Number(s.spending.annual))}/yr, ${
    s.spending.indexed ? "rises with inflation" : "stays flat"
  }`;
  const returns = RETURN_CLASSES.map(([k, name]) => `${name} ${percent(r[k] ?? "0")}`).join(", ");
  const hi = s.assumptions.health_inflation;
  const health = hi == null ? "" : `, health ${percent(hi)}`;
  const oneOffs = s.spending.one_off ?? [];
  const oneOff = oneOffs.length
    ? ` · ${oneOffs.length} one-off${oneOffs.length === 1 ? "" : "s"}, ${money(
        oneOffs.reduce((n, i) => n + Number(i.amount), 0),
      )} total`
    : "";
  return `${spend} · ${returns} · Inflation ${percent(s.assumptions.inflation)}${health}${oneOff}`;
}

/** Essentials vs discretionary needs at least one non-zero amount (the server rejects 0 and 0). */
export function essentialsError(s: Scenario): string | null {
  const st = s.spending.strategy;
  if (st?.kind !== "essentials") return null;
  return Number(st.essentials ?? 0) || Number(st.discretionary ?? 0)
    ? null
    : "Enter essential and discretionary spending: at least one must be above 0.";
}

type Strategy = NonNullable<Scenario["spending"]["strategy"]>;

/** The spending with `strategy`. Switching to essentials vs discretionary starts as a 70/30 split of
 * the plan's annual spending (whole dollars, summing to it), unless amounts are already entered. */
function withStrategy(s: Scenario, next: Strategy): Scenario["spending"] {
  const strategy = { ...next };
  const switched = (s.spending.strategy?.kind ?? "fixed") !== strategy.kind;
  const entered = Number(strategy.essentials ?? 0) || Number(strategy.discretionary ?? 0);
  if (switched && strategy.kind === "essentials" && !entered) {
    const annual = Math.round(Number(s.spending.annual) || 0);
    const essentials = Math.round(annual * 0.7);
    strategy.essentials = String(essentials);
    strategy.discretionary = String(annual - essentials);
  }
  return { ...s.spending, strategy };
}

/** The fields this panel edits, as one comparable string (this panel keeps no copy of them). */
function budgetMarketKey(s: Scenario): string {
  return JSON.stringify([
    s.spending.annual,
    s.spending.indexed,
    s.spending.strategy ?? null,
    s.assumptions.inflation,
    s.assumptions.health_inflation ?? null,
    ...RETURN_CLASSES.map(([k]) => s.assumptions.returns[k]),
  ]);
}

const shift = (value: string | undefined, by: number) =>
  String(Number((Number(value ?? "0") + by).toFixed(6)));

/** Spending and market assumptions to experiment with, on every plan page under the Active strategy
 * bar. The controls edit the plan's own scenario fields; the projection reruns through the editor's
 * debounced run, and the saved version's result gives the change line. */
export default function BudgetMarketBar({
  planId,
  scenario,
  onChange,
  saved,
  result,
  savedResult,
  real,
  onInvalid,
  onIssues,
  openSignal = 0,
  onOpenHealthCosts,
}: {
  planId: number;
  scenario: Scenario;
  onChange: (s: Scenario) => void;
  /** The last saved version's inputs: what "Reset to saved" restores. */
  saved: Scenario;
  result: ProjectionResult | null;
  /** The saved version's result, present only while the inputs are unsaved. */
  savedResult: ProjectionResult | null | undefined;
  real: boolean;
  /** Reports how many fields in the panel the browser rejects (for the header issue count). */
  onInvalid?: (count: number) => void;
  /** Reports each rejected field (for the issues fly-out). */
  onIssues?: (items: FieldIssue[]) => void;
  /** A counter the page bumps to ask for the panel to be opened and scrolled into view. */
  openSignal?: number;
  /** Goes to the Health costs area (the Health tab). */
  onOpenHealthCosts?: () => void;
}) {
  const [open, setOpen] = useStoredFlag(
    `budgetMarketOpen.${planId}`,
    false,
    `whatIfOpen.${planId}`,
  );
  const root = useRef<HTMLElement>(null);
  const [fields, setFields] = useState<FieldIssue[]>([]);
  const invalid = fields.length;
  const recount = () => {
    const next = collectInvalid(
      root.current?.querySelector("#budget-market-body"),
      "budget-market",
    );
    setFields((old) => (issueSignature(old) === issueSignature(next) ? old : next));
  };
  useEffect(recount);
  useEffect(() => onInvalid?.(invalid), [invalid]); // eslint-disable-line react-hooks/exhaustive-deps -- report on change
  const signature = issueSignature(fields);
  useEffect(() => onIssues?.(fields), [signature]); // eslint-disable-line react-hooks/exhaustive-deps -- report on change
  const first = useRef(openSignal);
  useEffect(() => {
    if (openSignal === first.current) return;
    setOpen(true);
    root.current?.scrollIntoView?.({ block: "start" });
  }, [openSignal]); // eslint-disable-line react-hooks/exhaustive-deps -- only on a new request
  // A problem is never hidden in a collapsed panel (the stored open state is left as it was).
  const shown = open || invalid > 0;
  const returns = scenario.assumptions.returns;
  const setSpending = (patch: Partial<Scenario["spending"]>) =>
    onChange({ ...scenario, spending: { ...scenario.spending, ...patch } });
  const setAssumptions = (patch: Partial<Scenario["assumptions"]>) =>
    onChange({ ...scenario, assumptions: { ...scenario.assumptions, ...patch } });
  const setReturn = (cls: string, v: string) =>
    setAssumptions({ returns: { ...returns, [cls]: v } });
  const changed = budgetMarketKey(scenario) !== budgetMarketKey(saved);

  const nudgeSpending = (factor: number) =>
    setSpending({ annual: String(Math.round(Number(scenario.spending.annual) * factor)) });
  const nudgeReturns = (by: number) =>
    setAssumptions({
      returns: {
        ...returns,
        ...Object.fromEntries(RETURN_CLASSES.map(([k]) => [k, shift(returns[k], by)])),
      },
    });
  const nudgeInflation = (by: number) =>
    setAssumptions({ inflation: shift(scenario.assumptions.inflation, by) });
  const reset = () =>
    onChange({
      ...scenario,
      spending: {
        ...scenario.spending,
        annual: saved.spending.annual,
        indexed: saved.spending.indexed,
        strategy: saved.spending.strategy,
      },
      assumptions: {
        ...scenario.assumptions,
        inflation: saved.assumptions.inflation,
        health_inflation: saved.assumptions.health_inflation ?? null,
        returns: {
          ...returns,
          ...Object.fromEntries(RETURN_CLASSES.map(([k]) => [k, saved.assumptions.returns[k]])),
        },
      },
    });

  const heirs = (r: ProjectionResult | null | undefined) =>
    r?.summary.net_to_heirs == null
      ? null
      : Number(real ? r.summary.net_to_heirs_real : r.summary.net_to_heirs);
  const nowHeirs = heirs(result);
  const savedHeirs = heirs(savedResult);
  const delta = nowHeirs !== null && savedHeirs !== null ? Math.round(nowHeirs - savedHeirs) : null;
  const deltaText =
    delta === 0
      ? "Net to heirs: no change vs saved"
      : `Net to heirs ${(delta ?? 0) > 0 ? "+" : "-"}${money(Math.abs(delta ?? 0))} vs saved`;

  const totalText = budgetTotalSummary(result, real);
  const summaryText = totalText
    ? `${budgetMarketSummary(scenario)} · ${totalText}`
    : budgetMarketSummary(scenario);
  const strategy: Strategy = scenario.spending.strategy ?? { kind: "fixed" };
  const essentialsProblem = essentialsError(scenario);

  return (
    <section className="budget-market assumption-bar" aria-label={TITLE} ref={root}>
      <div className="assumption-bar-head">
        <strong className="assumption-bar-label">
          <Icon name="flask" size={16} /> {TITLE}
        </strong>
        {!shown && (
          <span
            className="assumption-bar-summary"
            data-testid="budget-market-summary"
            title={summaryText}
          >
            {summaryText}
          </span>
        )}
        {shown && <span className="assumption-bar-summary" />}
        {!shown && delta !== null && changed && (
          <span className="budget-market-delta" data-testid="budget-market-delta-collapsed">
            {deltaText}
          </span>
        )}
        <button
          type="button"
          className="assumption-bar-toggle"
          aria-expanded={shown}
          aria-controls="budget-market-body"
          aria-label={TITLE}
          onClick={() => setOpen(!shown)}
        >
          <span aria-hidden="true">{shown ? "▴" : "▾"}</span>
        </button>
      </div>
      {/* Hidden, not unmounted: the fields keep their place and validity while collapsed. */}
      <div
        id="budget-market-body"
        className="budget-market-body"
        hidden={!shown}
        onChange={recount}
      >
        <div className="budget-market-cols">
          <fieldset className="budget-market-group">
            <legend>Spending</legend>
            <Explainer id="spending" />
            <p className="spending-note small" data-testid="spending-note">
              {SPENDING_NOTE}
            </p>
            <p className="spending-note small" data-testid="spending-floor-note">
              {SPENDING_FLOOR_NOTE}
            </p>
            <MoneyInput
              label="Yearly spending (today's $)"
              help="spending.annual"
              per="yr"
              value={scenario.spending.annual}
              onChange={(v) => setSpending({ annual: v })}
            />
            <Check
              label="Rises with inflation"
              help="spending.indexed"
              checked={scenario.spending.indexed}
              onChange={(on) => setSpending({ indexed: on })}
            />
            <StrategyFields
              label="Spending strategy"
              value={strategy}
              onChange={(next) =>
                onChange({ ...scenario, spending: withStrategy(scenario, next as Strategy) })
              }
            />
            {strategy.kind === "essentials" && (
              <p className="muted small">Starts as a 70/30 split of your annual spending</p>
            )}
            {onOpenHealthCosts && (
              <p className="muted small">
                Health premiums and out-of-pocket medical are not part of this amount:{" "}
                <button type="button" className="link" onClick={onOpenHealthCosts}>
                  enter them under Health costs
                </button>
                .
              </p>
            )}
            <RecountContext.Provider value={recount}>
              <OneOffSpendingFields
                scenario={scenario}
                onChange={(one_off) => setSpending({ one_off })}
              />
            </RecountContext.Provider>
          </fieldset>
          <fieldset className="budget-market-group">
            <legend>Assumptions</legend>
            <Explainer id="assumptions" />
            <PercentInput
              label="Inflation rate"
              help="assumptions.inflation"
              value={scenario.assumptions.inflation}
              onChange={(v) => setAssumptions({ inflation: v })}
            />
            <PercentInput
              label="Health inflation rate"
              help="assumptions.health_inflation"
              nullable
              placeholder="same as Inflation"
              value={scenario.assumptions.health_inflation}
              onChange={(v) => setAssumptions({ health_inflation: v === "" ? null : v })}
            />
            {RETURN_CLASSES.map(([k, name]) => (
              <PercentInput
                key={k}
                label={`${name} yearly return`}
                help={`assumptions.returns.${k}`}
                value={returns[k]}
                onChange={(v) => setReturn(k, v)}
              />
            ))}
          </fieldset>
        </div>
        <BudgetTotals
          result={result}
          real={real}
          onOpenHealthCosts={onOpenHealthCosts}
          names={personNames(scenario)}
        />
        <div className="budget-market-nudges" role="group" aria-label="Quick changes">
          <button type="button" className="secondary" onClick={() => nudgeSpending(0.9)}>
            Spending -10%
          </button>
          <button type="button" className="secondary" onClick={() => nudgeSpending(1.1)}>
            Spending +10%
          </button>
          <button type="button" className="secondary" onClick={() => nudgeReturns(-0.01)}>
            Returns -1 pt
          </button>
          <button type="button" className="secondary" onClick={() => nudgeReturns(0.01)}>
            Returns +1 pt
          </button>
          <button type="button" className="secondary" onClick={() => nudgeInflation(-0.005)}>
            Inflation -0.5 pt
          </button>
          <button type="button" className="secondary" onClick={() => nudgeInflation(0.005)}>
            Inflation +0.5 pt
          </button>
          {changed && (
            <button type="button" onClick={reset}>
              Reset to saved
            </button>
          )}
        </div>
        <p className="budget-market-delta-line" role="status" data-testid="budget-market-delta">
          {delta !== null
            ? deltaText
            : changed
              ? "Net to heirs: calculating the change versus the saved version..."
              : "Same as the saved version."}
        </p>
      </div>
      {/* Outside the body: a plan stored with both amounts at 0 shows why it does not run. */}
      {essentialsProblem && (
        <p role="alert" aria-label="Essentials vs discretionary" className="error">
          {essentialsProblem}
        </p>
      )}
    </section>
  );
}
