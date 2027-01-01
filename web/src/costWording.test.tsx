import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Budget column labelling ("This year") reads the real clock; these fixtures are dated 2026,
// so pin "now" there rather than letting the suite drift as calendar years pass.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00Z") }));
afterEach(() => vi.useRealTimers());
import type { BudgetYear, ProjectionResult, Scenario, YearRow } from "./api";
import BudgetTotals, { budgetTotalSummary, YEARLY_COSTS_NOTE } from "./BudgetTotals";
import { EXPLAINERS, HELP, SPENDING_NOTE } from "./help";
import { lifetimeIncomeTax } from "./incomeTax";
import OverviewHeader from "./OverviewHeader";
import OverviewPage from "./OverviewPage";
import { Summary } from "./ProjectionPage";
import ScenarioForm from "./ScenarioForm";
import YearTable from "./YearTable";
import { RESULT, SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";

// Major-costs review slices S5 (one vocabulary) and S6 (the income-tax headline).

/** Every non-test source file under src, as text. */
const SOURCES = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./test*.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

test.each([
  "Total budget",
  "Local costs (asset taxes, health abroad)",
  "Housing (mortgage, property tax)",
  "health cost abroad",
  "Health abroad",
  "housing cost in spending",
  "rising with spending",
  "Lifetime tax + cliff cost",
  "Strategy score (tax + IRMAA − ACA credit)",
])("the old label %j is gone from the app", (old) => {
  expect(Object.keys(SOURCES).length).toBeGreaterThan(50);
  const hits = Object.entries(SOURCES)
    .filter(([, text]) => text.toLowerCase().includes(old.toLowerCase()))
    .map(([file]) => file);
  expect(hits).toEqual([]);
});

// A summary with state tax and a foreign tax credit: 300,000 federal − 5,000 credit + 61,000
// state and local = 356,000 income tax.
const TAXED: ProjectionResult = {
  ...RESULT,
  summary: {
    ...RESULT.summary,
    lifetime_federal_tax: "300000.00",
    lifetime_local_tax: "61000.00",
    lifetime_foreign_tax_credit: "5000.00",
    lifetime_us_tax: "295000.00",
    lifetime_us_and_local_tax: "356000.00",
  },
};

test("the lifetime income tax is federal − foreign credit + state and local", () => {
  expect(lifetimeIncomeTax(TAXED.summary)).toEqual({
    total: 356000,
    federal: 300000,
    stateLocal: 61000,
    foreignCredit: 5000,
  });
  // A result from before lifetime_us_and_local_tax: the same sum from its parts.
  const { lifetime_us_and_local_tax: _drop, ...old } = TAXED.summary;
  void _drop;
  expect(lifetimeIncomeTax(old).total).toBe(356000);
});

test("the header shows the lifetime income tax, nominal even when real dollars are on", () => {
  const props = {
    result: TAXED,
    status: "updated" as const,
    dirty: false,
    issues: 0,
    onOpenIssues: () => {},
  };
  const { rerender } = render(<OverviewHeader {...props} real={false} />);
  const banner = within(screen.getByRole("region", { name: "Plan overview" }));
  const metric = banner.getByLabelText(
    /^Lifetime income tax \(federal \+ state\), nominal dollars/,
  );
  expect(metric).toHaveTextContent("$356,000");
  expect(metric).toHaveAttribute("title", expect.stringContaining("of which federal $300,000"));
  expect(banner.queryByText(/Lifetime federal tax/)).toBeNull();
  rerender(<OverviewHeader {...props} real />);
  expect(
    banner.getByLabelText(/^Lifetime income tax \(federal \+ state\), nominal dollars/),
  ).toHaveTextContent("$356,000");
});

test("the Overview hero and sentence use the income tax, with federal beneath", () => {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OverviewPage
        result={TAXED}
        planName="Synthetic plan"
        real={false}
        onReal={() => {}}
        running={false}
        error={null}
        onRun={() => {}}
        accounts={SAMPLE.accounts}
        owners={{ taxpayer: "Alex", spouse: "Sam" }}
        issueCount={0}
        onOpenIssues={() => {}}
        onOpenTab={() => {}}
        onOpenInput={() => {}}
      />
    </QueryClientProvider>,
  );
  const kpi = screen.getByRole("group", {
    name: "Lifetime income tax (federal + state), nominal dollars",
  });
  expect(kpi).toHaveTextContent("$356,000");
  expect(kpi).toHaveTextContent("of which federal $300,000, state and local $61,000");
  expect(kpi).toHaveTextContent("foreign tax credit −$5,000");
  // The hero carries the figure; the answer above it does not repeat it.
  expect(screen.getByLabelText("Plain-language summary")).not.toHaveTextContent("$356,000");
});

test("the Projection tiles: income tax, score names, people by name; no federal + cliff sum (P-S4)", () => {
  const named: ProjectionResult = {
    ...TAXED,
    summary: {
      ...TAXED.summary,
      social_security_start: { taxpayer: 2035, spouse: 2034 },
      lifetime_tax_and_cliff_cost: "312036.00",
    },
  };
  render(<Summary result={named} real={false} names={{ taxpayer: "Alex", spouse: "Sam" }} />);
  const tiles = screen.getByRole("group", { name: "Projection summary" });
  expect(tiles).toHaveTextContent("Lifetime income tax (federal + state)");
  expect(tiles).toHaveTextContent("$356,000");
  expect(tiles).toHaveTextContent("of which federal $300,000");
  // The federal + cliff sum repeated federal tax and cliff costs, both shown on their own.
  expect(tiles).not.toHaveTextContent("Lifetime federal tax + cliff costs");
  expect(tiles).toHaveTextContent("Social Security startsAlex 2035, Sam 2034");
  expect(tiles).not.toHaveTextContent(/taxpayer|spouse/);
  const score = within(tiles)
    .getByText(/^Strategy score/)
    .closest("div")!;
  for (const term of ["federal tax", "IRMAA", "ACA credit", "pre-tax", "local"])
    expect(score).toHaveTextContent(term);
});

/** A row whose budget has every line, so each bucket is non-zero. */
function budgetRow(year: number, deflator: string): YearRow {
  const base = RESULT.rows[0];
  const budget: BudgetYear = {
    living: "60000.00",
    one_off: "1000.00",
    inheritance_tax: "0.00",
    health_premiums: "8000.00",
    out_of_pocket: "2000.00",
    housing: "12000.00",
    local_costs: "500.00",
    spending_lines: "83500.00",
    income_taxes: "9000.00",
    total: "92500.00",
  };
  return { ...base, year, deflator, budget };
}

const BUDGETED: ProjectionResult = {
  ...RESULT,
  rows: [budgetRow(2026, "1"), budgetRow(2027, "1.025")],
};

test("the Budget bar's table is Yearly costs in the five buckets, adding up to the total", () => {
  render(<BudgetTotals result={BUDGETED} real={false} />);
  const box = screen.getByTestId("budget-totals");
  expect(within(box).getByText("Yearly costs", { selector: "legend" })).toBeInTheDocument();
  const table = within(box).getByRole("table");
  const cell = (name: string) =>
    within(within(table).getByRole("rowheader", { name }).closest("tr")!).getAllByRole("cell")[0];
  // 60,000 living; 8,000 + 2,000 health; 12,000 housing; 9,000 + 500 asset taxes; 1,000 other.
  expect(cell("Living")).toHaveTextContent("$60,000");
  expect(cell("Health care")).toHaveTextContent("$10,000");
  expect(cell("Housing")).toHaveTextContent("$12,000");
  expect(cell("Taxes")).toHaveTextContent("$9,500");
  expect(cell("Other")).toHaveTextContent("$1,000");
  expect(screen.getByTestId("budget-total-2026")).toHaveTextContent("$92,500");
  expect(within(table).getByRole("rowheader", { name: "Yearly costs" })).toBeInTheDocument();
  expect(budgetTotalSummary(BUDGETED, false)).toMatch(/^Yearly costs \$92,500\/yr in 2026$/);
  expect(box).toHaveTextContent(YEARLY_COSTS_NOTE);
});

test("one note says what spending leaves out, and it has no by-phase or rising-with-spending text", () => {
  expect(SPENDING_NOTE).toMatch(/health premiums/);
  expect(SPENDING_NOTE).toMatch(/out-of-pocket medical/);
  expect(SPENDING_NOTE).toMatch(/Medicare Part B/);
  expect(SPENDING_NOTE).not.toMatch(/by phase/);
});

test("the early-withdrawal tax column says it is already inside Federal tax", () => {
  render(<YearTable rows={RESULT.rows} real={false} />);
  const head = screen.getByRole("columnheader", {
    name: "10% early-withdrawal tax (in federal tax)",
    hidden: true,
  });
  expect(head).toHaveAttribute("title", expect.stringMatching(/already inside Federal tax/));
});

test("the help never says health costs are entered by phase for each person", () => {
  const text = JSON.stringify([HELP, EXPLAINERS]);
  expect(text).not.toMatch(/entered by phase for each person/);
  expect(text).not.toMatch(/enter them here, by phase/);
});

test("the Health coverage Person select lists names, not roles", () => {
  fakeServer();
  const named: Scenario = {
    ...SAMPLE,
    taxpayer: { ...SAMPLE.taxpayer, name: "Alex" },
    spouse: SAMPLE.spouse && { ...SAMPLE.spouse, name: "Sam" },
    health: {
      ...SAMPLE.health,
      coverage: [{ person: "spouse", kind: "aca", start_year: 2026, end_year: null }],
    },
  } as Scenario;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ScenarioForm scenario={named} onChange={vi.fn()} tab="health" onTab={vi.fn()} />
    </QueryClientProvider>,
  );
  const group = screen.getByRole("group", { name: "Coverage Sam from 2026" });
  const select = within(group).getByLabelText("Person") as HTMLSelectElement;
  expect([...select.options].map((o) => [o.value, o.text])).toEqual([
    ["taxpayer", "Alex"],
    ["spouse", "Sam"],
  ]);
  cleanup();
  render(
    <QueryClientProvider client={client}>
      <ScenarioForm scenario={named} onChange={vi.fn()} tab="accounts" onTab={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getAllByRole("button", { name: /^Edit/ })[0]);
  const owner = screen.getAllByLabelText("Owner")[0] as HTMLSelectElement;
  expect([...owner.options].map((o) => o.text)).toEqual(["Alex", "Sam"]);
});

test("Projection tiles say their lifetime sums are nominal, and the header label does too", () => {
  render(<Summary result={TAXED} real names={{ taxpayer: "Alex", spouse: "Sam" }} />);
  expect(screen.getByTestId("tiles-units")).toHaveTextContent(/nominal dollars/);
  cleanup();
  render(
    <OverviewHeader result={TAXED} real status="updated" issues={0} onOpenIssues={() => {}} />,
  );
  expect(screen.getByText("Lifetime income tax (nominal)")).toBeInTheDocument();
});
