import { expect, test } from "vitest";
import type { Scenario } from "./api";
import { strategyLabel } from "./StrategyBar";
import { strategyOf } from "./StrategyPanel";
import { SAMPLE } from "./testFixtures";

const st = strategyOf(SAMPLE);
const base: Scenario = {
  ...SAMPLE,
  spending: { ...SAMPLE.spending, strategy: { kind: "guardrails" } },
  market: { model: "lognormal" },
  strategy: {
    ...st,
    withdrawal: { ...st.withdrawal, kind: "bracket_fill", ceiling: "bracket_12" },
    roth_conversion: { ...st.roth_conversion, kind: "fixed", amount: "20000" },
  },
};

test("the one-line summary lists spending first, then the order of the strategy controls", () => {
  // Controls when expanded: spending strategy, withdrawal policy, Roth conversion, SS claim age, market model.
  expect(strategyLabel(base)).toBe(
    "Guardrails · Bracket fill · Roth $20,000/yr · SS 67 · Monte Carlo",
  );
});

test("the default spending strategy is named first too, and absent parts are skipped", () => {
  const plain: Scenario = {
    ...base,
    spending: { ...base.spending, strategy: undefined },
    market: undefined,
    taxpayer: { ...base.taxpayer, social_security: null },
    spouse: null,
    strategy: undefined,
  };
  const parts = strategyLabel(plain).split(" · ");
  expect(parts[0]).toBe("Fixed");
  expect(parts).not.toContain("SS");
});
