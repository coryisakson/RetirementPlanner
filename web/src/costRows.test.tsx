// Major-costs review slice S9: the client reads the engine's budget splits (D1) instead of
// trace keys, and Levers and Locations compare show the five lifetime cost buckets (D3).
// Figures are hand-set; each expected number is worked out in the comment next to it.
import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { BudgetYear, LeverAnalysis, TimelineRow, YearRow } from "./api";
import { budgetBuckets, subLines, sumCosts, yearCosts } from "./costBuckets";
import { TimelineCostTable } from "./LocationPanel";
import { LeverCostTable } from "./StrategyViews";
import { LEVERS, RESULT, TIMELINES } from "./testFixtures";

// living 50,000; premiums 6,000 (entered 1,000); out-of-pocket 2,000; housing 20,000 of which
// escrow 7,200 (tax 4,800); local costs 3,500 = property tax 2,000 (a lot's tax included) +
// wealth tax 1,000 + health abroad 500; income taxes 10,000; one-off 300.
// total = 50,000 + 300 + 6,000 + 2,000 + 20,000 + 3,500 + 10,000 = 91,800.
const BUDGET: BudgetYear = {
  living: "50000",
  one_off: "300",
  inheritance_tax: "0",
  health_premiums: "6000",
  out_of_pocket: "2000",
  housing: "20000",
  local_costs: "3500",
  spending_lines: "81800",
  income_taxes: "10000",
  total: "91800",
  property_tax: "2000",
  wealth_tax: "1000",
  health_abroad: "500",
  escrow: "7200",
  escrow_property_tax: "4800",
};

const row = (budget: BudgetYear): YearRow => ({
  ...RESULT.rows[0],
  budget,
  federal_tax: "8000",
  local_health_cost: "500",
  health_premiums: { ...RESULT.rows[0].health_premiums!, employer: "1000", extra: "0" },
  mortgage: {
    ...(RESULT.rows[0].mortgage ?? {}),
    interest: "9000",
    principal: "3800",
    payoff: "0",
  } as YearRow["mortgage"],
  // A stale trace that the old client parsed: it must not be read when the splits exist.
  trace: [{ step: "asset_taxes", description: "", rules: {}, lines: { home_property: "99999" } }],
});

test("a year's buckets come from the budget splits; all property tax is Housing", () => {
  const y = yearCosts(row(BUDGET))!;
  // Housing 20,000 + property tax 2,000; Taxes 10,000 + wealth 1,000; Health 6,000+2,000+500.
  expect(y.buckets).toEqual({
    living: 5_000_000,
    health: 850_000,
    housing: 2_200_000,
    taxes: 1_100_000,
    other: 30_000,
  });
  expect(Object.values(y.buckets).reduce((s, v) => s + v, 0)).toBe(y.total);
  // ↳ lines: mortgage 20,000 - 7,200 = 12,800; insurance 7,200 - 4,800 = 2,400; property tax
  // 2,000 + the escrow's 4,800 = 6,800.
  const t = sumCosts([row(BUDGET)], false);
  expect(subLines("housing", t)).toEqual([
    ["mortgage payments", 1_280_000],
    ["home insurance (escrow)", 240_000],
    ["property tax", 680_000],
  ]);
  expect(subLines("taxes", t)).toEqual([
    ["federal income tax", 800_000],
    ["state / local income tax, after foreign credit", 200_000],
    ["wealth tax", 100_000],
  ]);
  expect(subLines("health", t)).toContainEqual(["health care abroad", 50_000]);
});

test("a result stored before the splits still adds up (read as before)", () => {
  const old: BudgetYear = { ...BUDGET };
  for (const k of ["property_tax", "wealth_tax", "health_abroad", "escrow"] as const) delete old[k];
  delete old.escrow_property_tax;
  const y = yearCosts({ ...row(old), trace: [] })!;
  expect(Object.values(y.buckets).reduce((s, v) => s + v, 0)).toBe(9_180_000);
  expect(y.lines.insurance).toBe(0);
});

test("lifetime buckets from a budget sum; none without the splits", () => {
  expect(budgetBuckets(BUDGET)).toEqual({
    living: 5_000_000,
    health: 850_000,
    housing: 2_200_000,
    taxes: 1_100_000,
    other: 30_000,
  });
  expect(budgetBuckets({ ...BUDGET, property_tax: null })).toBeNull();
  expect(budgetBuckets(null)).toBeNull();
});

const lifetime = (living: string, taxes: string): BudgetYear => ({
  ...BUDGET,
  living,
  income_taxes: taxes,
  total: String(91800 - 50000 + Number(living) - 10000 + Number(taxes)),
});

test("Levers: lifetime costs per lever, the plan in dollars and each lever as a change", () => {
  const a: LeverAnalysis = {
    ...LEVERS,
    baseline_budget: lifetime("50000", "10000"),
    rows: [
      { ...LEVERS.rows[0], lifetime_budget: lifetime("50000", "7000") },
      LEVERS.rows[1], // not run: left out
    ],
  };
  render(<LeverCostTable analysis={a} />);
  const table = screen.getByRole("table", { name: "Lifetime costs by lever" });
  const head = within(table)
    .getAllByRole("columnheader")
    .map((h) => h.textContent);
  expect(head).toEqual([
    "Option",
    "Living",
    "Health care",
    "Housing",
    "Taxes",
    "Other",
    "Yearly costs",
  ]);
  const plan = within(table).getByRole("row", { name: /Plan as entered/ });
  expect(plan).toHaveTextContent("$50,000");
  expect(plan).toHaveTextContent("$91,800");
  // Taxes 7,000 + 1,000 wealth = 8,000 against 11,000: -3,000; total -3,000.
  const lever = within(table).getByText(LEVERS.rows[0].label).closest("tr")!;
  expect(
    within(lever)
      .getAllByRole("cell")
      .map((c) => c.textContent),
  ).toEqual(["$0", "$0", "$0", "-$3,000", "$0", "-$3,000"]);
  expect(within(table).queryByText(LEVERS.rows[1].label)).toBeNull();
});

test("Levers: no cost table for an analysis stored before the buckets", () => {
  const { container } = render(<LeverCostTable analysis={LEVERS} />);
  expect(container).toBeEmptyDOMElement();
});

test("Locations compare: the cost-model rows per timeline, blocked ones named", () => {
  const rows: TimelineRow[] = [
    { ...TIMELINES.rows[0], lifetime_budget: BUDGET, after_tax_ending_balance: "900000" },
    TIMELINES.rows[1],
  ];
  render(<TimelineCostTable rows={rows} />);
  const table = screen.getByRole("table", { name: "Lifetime costs by timeline" });
  const names = within(table)
    .getAllByRole("rowheader")
    .map((h) => h.textContent);
  expect(names).toEqual([
    "Living",
    "Health care",
    "Housing",
    "Taxes",
    "Other",
    "Yearly costs",
    "Left at the end, after tax",
  ]);
  const housing = within(table).getByRole("row", { name: /^Housing/ });
  expect(
    within(housing)
      .getAllByRole("cell")
      .map((c) => c.textContent),
  ).toEqual(["$22,000", "—"]);
  expect(within(table).getByRole("columnheader", { name: /Sulmona.*blocked/ })).toBeTruthy();
});
