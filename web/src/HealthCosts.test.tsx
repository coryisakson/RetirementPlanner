import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LocationEntry, LocationProfile, ProjectionResult, Scenario, YearRow } from "./api";
import BudgetMarketBar from "./BudgetMarketBar";
import BudgetTotals, { budgetColumns, budgetTotalSummary } from "./BudgetTotals";
import HealthCostsFields, { HealthPremiumsNotice } from "./HealthCosts";
import { HEALTH_COSTS_NOT_IN_SPENDING } from "./help";
import { MCCALL, RESULT, SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";

let latest: Scenario | null = null;

function Harness({ initial, library = [] }: { initial: Scenario; library?: LocationEntry[] }) {
  const [client] = useState(() => {
    const c = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    c.setQueryData(["locations"], library);
    return c;
  });
  const [scenario, setScenario] = useState(initial);
  return (
    <QueryClientProvider client={client}>
      <HealthCostsFields
        scenario={scenario}
        set={(patch) => {
          const next = { ...scenario, ...patch };
          latest = next;
          setScenario(next);
        }}
      />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  latest = null;
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ESTIMATE_PLACE: LocationProfile = {
  ...MCCALL,
  health: {
    kind: "us_cliffs",
    estimates: [
      {
        phase: "before_65",
        premium: "4000",
        out_of_pocket: "1500",
        currency: "USD",
        source: "official-source-estimate",
        as_of: "2026-12-01",
        note: "Synthetic.",
      },
    ],
  },
};

test("the area is laid out by phase and says what is calculated and what you enter", () => {
  render(<Harness initial={SAMPLE} />);
  expect(screen.getByText("Health costs")).toBeInTheDocument();
  expect(screen.getByTestId("health-costs-note")).toHaveTextContent(HEALTH_COSTS_NOT_IN_SPENDING);
  for (const title of ["While working", "Retired before 65", "65 and over"]) {
    expect(screen.getAllByText(title).length).toBeGreaterThan(0);
  }
  expect(screen.getAllByText(/The planner calculates:/).length).toBe(6); // two people x 3 phases
  expect(screen.getAllByText(/You enter:/).length).toBe(6);
});

test("blank entries read 'not entered' and a typed premium persists per person and phase", () => {
  render(<Harness initial={SAMPLE} />);
  expect(screen.getByTestId("not-entered-taxpayer-before_65")).toHaveTextContent(
    "Premium: not entered (counts as 0)",
  );
  const group = screen.getByRole("group", { name: "Taxpayer, Retired before 65" });
  const premium = within(group).getByLabelText(
    "Taxpayer: yearly premium, retired before 65 (today's $)",
  );
  fireEvent.change(premium, { target: { value: "3000" } });
  expect(latest!.health!.costs).toEqual([
    { person: "taxpayer", before_65: { premium_annual: "3000" } },
  ]);
  expect(screen.getByTestId("not-entered-taxpayer-before_65")).not.toHaveTextContent("Premium");
  // Clearing it goes back to "not entered" (null), not 0.
  fireEvent.change(premium, { target: { value: "" } });
  expect(latest!.health!.costs![0].before_65!.premium_annual).toBeNull();
});

test("no estimate button without an estimate; with one it fills blanks only, on click", () => {
  const base: Scenario = { ...SAMPLE, spouse: null };
  render(<Harness initial={base} />);
  expect(screen.queryByRole("button", { name: /Use estimate for/ })).toBeNull();
  cleanup();

  const typed: Scenario = {
    ...base,
    location: ESTIMATE_PLACE,
    health: {
      coverage: [],
      prior_magi: {},
      near_cliff_margin: "5000",
      costs: [{ person: "taxpayer", before_65: { premium_annual: "2500" } }],
    },
  };
  render(<Harness initial={typed} />);
  // Never applied silently.
  expect(latest).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Use estimate for McCall, Idaho" }));
  expect(latest!.health!.costs![0].before_65).toEqual({
    premium_annual: "2500", // typed value kept
    out_of_pocket_annual: "1500", // blank filled
  });
});

test("an estimate in another currency needs the plan's rate", () => {
  const eur: LocationProfile = {
    ...ESTIMATE_PLACE,
    health: {
      kind: "us_cliffs",
      estimates: [{ ...ESTIMATE_PLACE.health!.estimates![0], currency: "EUR", premium: "1000" }],
    },
  };
  render(<Harness initial={{ ...SAMPLE, spouse: null, location: eur }} />);
  fireEvent.click(screen.getByRole("button", { name: /Use estimate for/ }));
  expect(screen.getByText(/Enter a EUR to USD rate/)).toBeInTheDocument();
  expect(latest).toBeNull();
});

test("the premiums notice shows for older plans and is dismissed for good", () => {
  const onOpen = vi.fn();
  const { rerender } = render(
    <HealthPremiumsNotice planId={7} versions={[{ schema_version: 25 }]} onOpen={onOpen} />,
  );
  expect(screen.getByText(/Health premiums are now charged separately/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open Health costs" }));
  expect(onOpen).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss the health premiums notice" }));
  expect(screen.queryByText(/charged separately/)).toBeNull();
  rerender(<HealthPremiumsNotice planId={7} versions={[{ schema_version: 25 }]} onOpen={onOpen} />);
  expect(screen.queryByText(/charged separately/)).toBeNull();
  cleanup();
  render(<HealthPremiumsNotice planId={7} versions={[{ schema_version: 25 }]} onOpen={onOpen} />);
  expect(screen.queryByText(/charged separately/)).toBeNull(); // remembered
});

test("a plan born at the current schema never sees the notice", () => {
  render(<HealthPremiumsNotice planId={8} versions={[{ schema_version: 26 }]} onOpen={vi.fn()} />);
  expect(screen.queryByText(/charged separately/)).toBeNull();
});

// --- the Budget total --------------------------------------------------------------------------

function budgeted(row: YearRow, over: Partial<YearRow> = {}): YearRow {
  return {
    ...row,
    ...over,
    budget: {
      living: "60000",
      one_off: "1000",
      inheritance_tax: "0",
      health_premiums: "8000",
      out_of_pocket: "2000",
      housing: "12000",
      local_costs: "500",
      spending_lines: "83500",
      income_taxes: "9000",
      total: "92500",
    },
  };
}

const WITH_BUDGET: ProjectionResult = {
  ...RESULT,
  rows: [
    // 2026: taxpayer still works; 2027 retired (nobody works); 2028 both 65+ is not in this run.
    budgeted(RESULT.rows[0]),
    budgeted(RESULT.rows[1], { working: { taxpayer: false, spouse: false } }),
  ],
};

test("the budget columns come from the result rows: this year and the first retired year", () => {
  const cols = budgetColumns(WITH_BUDGET, 2026);
  expect(cols.map((c) => [c.label, c.row.year])).toEqual([
    ["This year", 2026],
    ["First retired year", 2027],
  ]);
});

test("a year that is two of the three columns is shown once under both names", () => {
  const retiredAlready: ProjectionResult = {
    ...WITH_BUDGET,
    rows: WITH_BUDGET.rows.map((r) => ({ ...r, working: { taxpayer: false, spouse: false } })),
  };
  const cols = budgetColumns(retiredAlready, 2026);
  expect(cols).toHaveLength(1);
  expect(cols[0].label).toBe("This year / first retired year");
});

test("the total table lists every line, income taxes apart, and the grand total", () => {
  render(<BudgetTotals result={WITH_BUDGET} real={false} />);
  const table = screen.getByRole("table");
  for (const line of [
    "Living spending",
    "One-off items",
    "Health premiums",
    "Out-of-pocket medical",
    "Housing (mortgage, property tax)",
    "Local costs (asset taxes, health abroad)",
    "Income taxes",
    "Total budget",
  ]) {
    expect(within(table).getByRole("rowheader", { name: line })).toBeInTheDocument();
  }
  expect(screen.getByTestId("budget-total-2027")).toHaveTextContent("$92,500");
  expect(screen.getByTestId("budget-totals")).toHaveTextContent(HEALTH_COSTS_NOT_IN_SPENDING);
  // The lines above income taxes add up to spending_lines, and with income taxes to the total.
  expect(60000 + 1000 + 0 + 8000 + 2000 + 12000 + 500).toBe(83500);
  expect(83500 + 9000).toBe(92500);
});

test("real dollars divide each row by its own deflator", () => {
  render(<BudgetTotals result={WITH_BUDGET} real />);
  // 2027 deflator is 1.025 in the fixture: 92,500 / 1.025 = 90,244.
  expect(screen.getByTestId("budget-total-2027")).toHaveTextContent("$90,244");
});

test("the collapsed summary carries the total", () => {
  expect(budgetTotalSummary(WITH_BUDGET, false)).toMatch(/^Total budget \$\d[\d,]*\/yr in \d{4}$/);
  expect(budgetTotalSummary(null, false)).toBe("");
});

test("entries left blank are listed as not entered", () => {
  const blank: ProjectionResult = {
    ...WITH_BUDGET,
    rows: [
      budgeted(WITH_BUDGET.rows[0], { health_not_entered: ["taxpayer before_65 premium"] }),
      WITH_BUDGET.rows[1],
    ],
  };
  render(<BudgetTotals result={blank} real={false} />);
  expect(screen.getByTestId("budget-not-entered")).toHaveTextContent(
    "taxpayer, retired before 65: premium",
  );
});

test("the Budget panel shows the total and links to Health costs", () => {
  fakeServer();
  const onOpen = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <BudgetMarketBar
        planId={1}
        scenario={SAMPLE}
        onChange={vi.fn()}
        saved={SAMPLE}
        result={WITH_BUDGET}
        savedResult={null}
        real={false}
        onOpenHealthCosts={onOpen}
      />
    </QueryClientProvider>,
  );
  expect(screen.getByTestId("budget-market-summary")).toHaveTextContent(/Total budget/);
  fireEvent.click(screen.getByRole("button", { name: "Budget and Market" }));
  expect(screen.getByTestId("spending-note")).toHaveTextContent(/does NOT include health premiums/);
  fireEvent.click(screen.getAllByRole("button", { name: /Health costs/ })[0]);
  expect(onOpen).toHaveBeenCalled();
});

test("a plan's older copy of a location takes its estimates from the library", () => {
  const library: LocationEntry[] = [
    { profile: ESTIMATE_PLACE, builtin: true, unverified: [], assumptions: [], updated_at: null },
  ];
  render(<Harness initial={{ ...SAMPLE, spouse: null, location: MCCALL }} library={library} />);
  expect(screen.getAllByRole("button", { name: /Use estimate for/ })).toHaveLength(1);
});
