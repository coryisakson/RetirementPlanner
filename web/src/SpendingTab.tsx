import type { Scenario } from "./api";
import Advanced from "./Advanced";
import Explainer from "./Explainer";
import { Check, MoneyInput } from "./FormFields";
import { SPENDING_FLOOR_NOTE, SPENDING_NOTE } from "./help";
import { StrategyFields } from "./MonteCarloPanel";
import OneOffSpendingFields from "./OneOffSpending";
import PhoneFold from "./PhoneFold";

type Strategy = NonNullable<Scenario["spending"]["strategy"]>;

/** The spending with `strategy`. Switching to essentials vs discretionary starts as a 70/30 split of
 * the plan's annual spending (whole dollars, summing to it), unless amounts are already entered. */
export function withStrategy(s: Scenario, next: Strategy): Scenario["spending"] {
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

/** The Spending tab: yearly living costs, big one-time costs, and (folded) how spending adjusts. */
export default function SpendingTab({
  scenario,
  onChange,
  onOpenHealthCosts,
  onOpenAccounts,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
  /** Goes to the Health costs area (the Health tab). */
  onOpenHealthCosts?: () => void;
  /** Goes to the Accounts tab, where a yearly contribution is entered. */
  onOpenAccounts?: () => void;
}) {
  const setSpending = (patch: Partial<Scenario["spending"]>) =>
    onChange({ ...scenario, spending: { ...scenario.spending, ...patch } });
  const strategy: Strategy = scenario.spending.strategy ?? { kind: "fixed" };
  return (
    <fieldset className="spending">
      <legend>Spending</legend>
      <Explainer id="spending" />
      <PhoneFold summary="Before you enter spending: what the plan already counts">
        <p className="spending-note small" data-testid="spending-note">
          {SPENDING_NOTE}
        </p>
        <p className="spending-note small" data-testid="spending-floor-note">
          {SPENDING_FLOOR_NOTE}
        </p>
      </PhoneFold>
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
      {onOpenHealthCosts && (
        <p className="muted small">
          Health premiums and out-of-pocket medical are not part of this amount:{" "}
          <button type="button" className="link" onClick={onOpenHealthCosts}>
            enter them under Health costs
          </button>
          .
        </p>
      )}
      <OneOffSpendingFields scenario={scenario} onChange={(one_off) => setSpending({ one_off })} />
      <p className="muted small" data-testid="leftover-rule">
        While you are still working, money left after tax, saving and spending is spent, not saved.{" "}
        {onOpenAccounts ? (
          <button type="button" className="link" onClick={onOpenAccounts}>
            To invest more, add a yearly contribution on an account
          </button>
        ) : (
          "To invest more, add a yearly contribution on an account"
        )}
        .
      </p>
      <Advanced id="spending-strategy" title="More options: how spending adjusts over time">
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
      </Advanced>
    </fieldset>
  );
}
