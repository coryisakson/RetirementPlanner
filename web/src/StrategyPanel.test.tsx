import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Scenario, StrategyPlan, StrategyPreset } from "./api";
import { DEFAULT_STRATEGY } from "./api";
import { SAMPLE } from "./testFixtures";
import StrategyPanel from "./StrategyPanel";

const capStrategy = (pct: number): StrategyPlan => ({
  ...DEFAULT_STRATEGY,
  withdrawal: { kind: "cap_fill", magi_cap_fpl_pct: pct, magi_buffer_usd: 5000 },
  roth_conversion: {
    kind: "fill_to_threshold",
    threshold: "aca_target",
    aca_target_fpl_pct: pct,
    limits: { aca_fpl_pct: pct, aca_buffer_usd: 5000 },
  },
});

// Synthetic copies of the catalog's presets.
const PRESETS: StrategyPreset[] = [
  {
    key: "no_cap_baseline",
    label: "No ACA cap (today's default)",
    description: "Baseline withdrawal order, no conversions.",
    strategy: DEFAULT_STRATEGY,
    law: {},
  },
  {
    key: "aca_250_csr",
    label: "Stay under the 250% CSR line",
    description: "Keeps cost-sharing reductions.",
    strategy: capStrategy(250),
    law: { aca_cost_sharing: true },
  },
];

function Harness({ onChange }: { onChange: (s: Scenario) => void }) {
  const [s, setS] = useState<Scenario>({ ...SAMPLE, law: { aca_subsidy_cliff: false } });
  return (
    <StrategyPanel
      scenario={s}
      presets={PRESETS}
      onChange={(next) => {
        setS(next);
        onChange(next);
      }}
    />
  );
}

test("the cap control sets the withdrawal and conversion cap fields", () => {
  const changes: Scenario[] = [];
  render(<Harness onChange={(s) => changes.push(s)} />);
  const panel = screen.getByRole("group", { name: "Strategy" });
  fireEvent.change(within(panel).getByLabelText("Keep income under an ACA line"), {
    target: { value: "250" },
  });
  const st = changes.at(-1)!.strategy!;
  expect(st.withdrawal).toMatchObject({
    kind: "cap_fill",
    magi_cap_fpl_pct: 250,
    magi_buffer_usd: 5000,
  });
  expect(st.roth_conversion.limits).toMatchObject({ aca_fpl_pct: 250, aca_buffer_usd: 5000 });
  fireEvent.change(within(panel).getByLabelText("Keep income under an ACA line"), {
    target: { value: "custom" },
  });
  fireEvent.change(within(panel).getByLabelText("Cap (% of poverty line)"), {
    target: { value: "300" },
  });
  expect(changes.at(-1)!.strategy!.withdrawal.magi_cap_fpl_pct).toBe(300);
  fireEvent.change(within(panel).getByLabelText("Keep income under an ACA line"), {
    target: { value: "off" },
  });
  const off = changes.at(-1)!.strategy!;
  expect(off.withdrawal.magi_cap_fpl_pct ?? null).toBeNull();
  expect(off.roth_conversion.limits?.aca_fpl_pct ?? null).toBeNull();
});

test("applying the 250% preset sets the strategy and merges its law flags", () => {
  const changes: Scenario[] = [];
  render(<Harness onChange={(s) => changes.push(s)} />);
  fireEvent.click(screen.getByRole("button", { name: "Stay under the 250% CSR line" }));
  const out = changes.at(-1)!;
  // The run payload is this scenario: cap 250 + buffer 5000, CSR cost sharing on, other law kept.
  expect(out.strategy!.withdrawal).toMatchObject({ kind: "cap_fill", magi_cap_fpl_pct: 250 });
  expect(out.strategy!.roth_conversion.limits).toMatchObject({
    aca_fpl_pct: 250,
    aca_buffer_usd: 5000,
  });
  expect(out.law).toEqual({ aca_subsidy_cliff: false, aca_cost_sharing: true });
  expect(screen.getByLabelText("Keep income under an ACA line")).toHaveValue("250");
  expect(screen.getByLabelText("Withdrawal policy")).toHaveValue("cap_fill");
});
