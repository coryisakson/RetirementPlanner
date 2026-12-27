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
    "Guardrails · Fill a low tax bracket from pre-tax first · Roth $20,000/yr · SS 67 · Random returns",
  );
});

test("a conversion to a threshold is named in words, with the one IRMAA tier numbering", () => {
  const to = (threshold: "irmaa_tier_1" | "irmaa_tier_2") =>
    strategyLabel({
      ...base,
      strategy: { ...base.strategy!, roth_conversion: { kind: "fill_to_threshold", threshold } },
    });
  expect(to("irmaa_tier_1")).toContain("Roth below the Medicare surcharge");
  expect(to("irmaa_tier_2")).toContain("Roth to Medicare surcharge tier 1");
  expect(to("irmaa_tier_1")).not.toMatch(/irmaa|_/i);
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
