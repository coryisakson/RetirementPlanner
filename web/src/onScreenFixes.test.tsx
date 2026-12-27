import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { createElement, useState } from "react";
import { expect, test } from "vitest";
import type { Scenario, StrategyPlan, StrategyPreset } from "./api";
import { DEFAULT_STRATEGY } from "./api";
import { CapStrategyCompare } from "./ComparePage";
import { describeReturnPath } from "./format";
import { stableText } from "./sameStrategy";
import StrategyPanel from "./StrategyPanel";
import { ComparePanel, WaterfallView } from "./StrategyViews";
import { RESULT, SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";
import YearTable from "./YearTable";

const cap = (pct: number): StrategyPlan => ({
  ...DEFAULT_STRATEGY,
  withdrawal: { kind: "cap_fill", magi_cap_fpl_pct: pct, magi_buffer_usd: 5000 },
});

const PRESETS: StrategyPreset[] = [
  {
    key: "no_cap_baseline",
    label: "No ACA cap (today's default)",
    description: "",
    strategy: DEFAULT_STRATEGY,
    law: {},
  },
  {
    key: "aca_400",
    label: "Stay under the ACA 400% line",
    description: "",
    strategy: cap(400),
    law: {},
  },
];

test("the return path is worded for people, not printed as decimals", () => {
  expect(describeReturnPath("fixed (stocks 0.06, bonds 0.035, cash 0.02, real_estate 0.04)")).toBe(
    "fixed returns: stocks 6%, bonds 3.5%, cash 2%, real estate 4%",
  );
  expect(describeReturnPath("lognormal Monte Carlo seed 1 path 0")).toBe(
    "returns lognormal Monte Carlo seed 1 path 0",
  );
});

test("stableText ignores key order and unset fields", () => {
  expect(stableText({ a: 1, b: { c: null, d: 2 } })).toBe(stableText({ b: { d: 2 }, a: 1 }));
  expect(stableText({ a: 1 })).not.toBe(stableText({ a: 2 }));
});

test("the year table opens on the main columns and can show all of them", () => {
  render(createElement(YearTable, { rows: RESULT.rows, real: false }));
  const table = screen.getByRole("table");
  expect(table).toHaveClass("compact");
  const headers = screen.getAllByRole("columnheader").length;
  fireEvent.click(screen.getByRole("button", { name: `Show all ${headers} columns` }));
  expect(table).not.toHaveClass("compact");
  expect(screen.getByRole("button", { name: "Show the main columns only" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("cap compare starts with side B different from the current strategy, and blocks equal sides", () => {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CapStrategyCompare scenario={SAMPLE} presets={PRESETS} />
    </QueryClientProvider>,
  );
  expect(screen.getByLabelText("Strategy B")).toHaveValue("aca_400");
  expect(screen.getByRole("button", { name: "Compare ACA income limits" })).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Strategy B"), { target: { value: "no_cap_baseline" } });
  expect(screen.getByRole("button", { name: "Compare ACA income limits" })).toBeDisabled();
  expect(screen.getByText(/nothing to compare/)).toBeInTheDocument();
});

test("two-strategy compare does not start on the current strategy", () => {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ComparePanel scenario={SAMPLE} />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("button", { name: "Compare strategies" })).toBeEnabled();
  expect(screen.queryByText(/nothing to compare/)).toBeNull();
});

test("exactly the preset in force is marked pressed", () => {
  function Harness() {
    const [s, setS] = useState<Scenario>({ ...SAMPLE, law: { aca_subsidy_cliff: false } });
    return <StrategyPanel scenario={s} presets={PRESETS} onChange={setS} />;
  }
  render(<Harness />);
  const group = within(screen.getByRole("group", { name: "Strategy presets" }));
  const pressed = () =>
    group.getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true");
  expect(pressed()).toHaveLength(1);
  fireEvent.click(group.getByRole("button", { name: "Stay under the ACA 400% line" }));
  expect(pressed().map((b) => b.textContent)).toEqual(["Stay under the ACA 400% line ✓"]);
});

test("rule ids sit in the waterfall's math fold, not in the thresholds table", () => {
  render(<WaterfallView rows={RESULT.rows} />);
  const table = screen.getByRole("table", { name: "Thresholds near the household" });
  const rules = RESULT.rows.flatMap((r) => r.waterfall.thresholds.map((t) => t.rule));
  for (const rule of new Set(rules)) expect(within(table).queryByText(rule)).toBeNull();
  expect(screen.getByText(/Show the math: rules behind these thresholds/)).toBeInTheDocument();
});
