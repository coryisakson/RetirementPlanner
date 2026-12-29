import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import PlanSummary, { type PlanSummaryProps } from "./PlanSummary";
import ProjectionPage from "./ProjectionPage";
import { MCCALL, SAMPLE, STUTTGART } from "./testFixtures";
import { fakeServer } from "./testServer";

afterEach(() => vi.restoreAllMocks());

/** A synthetic household with every section filled in. */
const FULL: Scenario = {
  ...SAMPLE,
  name: "Synthetic couple",
  end_year: 2060,
  taxpayer: { ...SAMPLE.taxpayer, name: "Pat" },
  spouse: { ...SAMPLE.spouse!, name: "Sam" },
  accounts: [
    ...SAMPLE.accounts,
    {
      account: {
        kind: "employer_plan",
        id: "k401",
        name: "Pat 401(k)",
        owner: "taxpayer",
        pre_tax: "500000.00",
        roth_contributions: "20000.00",
        roth_earnings: "5000.00",
        after_tax_basis: "0",
        after_tax_earnings: "0",
      },
    },
    {
      account: {
        kind: "roth_ira",
        id: "roth",
        name: "Sam Roth",
        owner: "spouse",
        contributions: "30000.00",
        earnings: "10000.00",
      },
    },
  ],
  spending: {
    annual: "105000.00",
    indexed: true,
    medical_annual: "6000.00",
    one_off: [{ year: 2032, amount: "25000.00", label: "New roof" }],
  },
  health: {
    coverage: [{ person: "taxpayer", kind: "aca", start_year: 2030, premium_annual: "9000.00" }],
    prior_magi: {},
    near_cliff_margin: "5000",
  },
  locations: [MCCALL, STUTTGART],
  location_timeline: [
    { location_id: MCCALL.id, start_year: 2026 },
    { location_id: STUTTGART.id, start_year: 2040 },
  ],
  mortgage: {
    balance: "250000.00",
    annual_rate: "0.0625",
    monthly_payment: "1900.00",
    remaining_months: 200,
    policy: "keep",
  },
  home: { value: "600000.00", location_id: MCCALL.id, primary_residence: true },
  properties: [
    {
      id: "cabin",
      label: "Lake cabin",
      location_id: MCCALL.id,
      value: "300000.00",
      rented: true,
      monthly_rent: "2500.00",
      sold_year: 2045,
    },
  ],
  estate: {
    heirs: [
      {
        id: "h1",
        name: "Alex",
        relationship: "child",
        birth_date: "1995-05-05",
        income: "60000",
        filing_status: "single",
      },
    ],
    designations: [],
    heir_policy: "tax_minimizing",
    spouse_election: "treat_as_own",
  },
};

function props(over: Partial<PlanSummaryProps> = {}): PlanSummaryProps {
  return { scenario: FULL, onOpenInput: () => {}, ...over };
}

test("Review lists a brokerage whose dividends were never entered (I-S8, D7)", () => {
  render(<PlanSummary {...props({ problems: [] })} />);
  const list = screen.getByRole("region", { name: "Checklist" });
  expect(list).toHaveTextContent("Joint brokerage: dividends not entered (counted as 0% a year)");
});

test("key values from every section appear: balances, bucket totals, claim age, property flags", () => {
  render(<PlanSummary {...props()} />);
  const accounts = screen.getByRole("table", { name: "Accounts" });
  const row = within(accounts).getByRole("row", { name: /Joint brokerage/ });
  expect(row).toHaveTextContent("Brokerage (taxable)");
  expect(row).toHaveTextContent("Pat");
  expect(row).toHaveTextContent("$380,000");
  // The 401(k) balance is the sum of its sub-balances.
  expect(within(accounts).getByRole("row", { name: /Pat 401\(k\)/ })).toHaveTextContent("$525,000");
  const buckets = screen.getByRole("table", { name: "Totals by tax bucket" });
  expect(within(buckets).getByRole("row", { name: /Pre-tax/ })).toHaveTextContent("$500,000");
  expect(within(buckets).getByRole("row", { name: /Roth/ })).toHaveTextContent("$65,000"); // 25k + 40k
  expect(within(buckets).getByRole("row", { name: /Taxable/ })).toHaveTextContent("$380,000");
  expect(within(buckets).getByRole("row", { name: /Cash/ })).toHaveTextContent("$40,000");

  const income = screen.getByRole("table", { name: "Income and Social Security" });
  const pat = within(income).getByRole("row", { name: /Pat/ });
  expect(pat).toHaveTextContent("$150,000");
  expect(pat).toHaveTextContent("$3,200");
  expect(pat).toHaveTextContent("67 y 0 m");

  const props_ = screen.getByRole("table", { name: "Properties" });
  const cabin = within(props_).getByRole("row", { name: /Lake cabin/ });
  expect(cabin).toHaveTextContent("Rented");
  expect(cabin).toHaveTextContent("$2,500");
  expect(cabin).toHaveTextContent("Sold 2045");
  expect(screen.getByText(/Home: \$600,000/)).toHaveTextContent("primary residence");
  expect(screen.getByText(/Mortgage: \$250,000 at 6.25%/)).toBeInTheDocument();

  expect(screen.getByText("Married filing jointly")).toBeInTheDocument();
  expect(screen.getByText(/2.5%/)).toBeInTheDocument(); // inflation
  expect(screen.getByRole("row", { name: /New roof/ })).toHaveTextContent("$25,000");
  expect(screen.getByRole("row", { name: /Stuttgart \(copy\)/ })).toHaveTextContent("2040");
  expect(screen.getByRole("row", { name: /Alex/ })).toHaveTextContent("child");
});

test("household mode says the household figure; by-person mode names each person and phase", () => {
  const { unmount } = render(<PlanSummary {...props()} />);
  expect(
    screen.getByText(/Out-of-pocket medical: \$6,000 a year \(household\)\./),
  ).toBeInTheDocument();
  unmount();

  const byPerson: Scenario = {
    ...FULL,
    health: {
      ...FULL.health!,
      costs: [
        { person: "taxpayer", working: { out_of_pocket_annual: "1500" } },
        { person: "spouse", before_65: { out_of_pocket_annual: "700" } },
      ],
    },
  };
  render(<PlanSummary {...props({ scenario: byPerson })} />);
  const text = screen.getByText(/Out-of-pocket medical today:/).textContent;
  expect(text).toContain(
    "Out-of-pocket medical today: $2,200 a year (Pat $1,500 while working, Sam $700 retired before 65), by person and phase on the Health tab.",
  );
  // Never the household $6,000 when by-person amounts are in force.
  expect(text).not.toContain("$6,000");
  expect(screen.queryByText(/\(household\)/)).toBeNull();
});

test("numeric columns are right-aligned and carry their units in the header", () => {
  render(<PlanSummary {...props()} />);
  const accounts = screen.getByRole("table", { name: "Accounts" });
  const head = within(accounts).getByRole("columnheader", { name: "Balance ($)" });
  expect(head).toHaveClass("num");
  const cell = within(within(accounts).getByRole("row", { name: /Savings/ })).getByText("$40,000");
  expect(cell).toHaveClass("num");
});

test("each section heading links to its input tab", () => {
  const onOpenInput = vi.fn();
  render(<PlanSummary {...props({ onOpenInput })} />);
  const links: [string, string][] = [
    ["Household", "household"],
    ["Accounts", "accounts"],
    ["Income and Social Security", "income"],
    ["Spending", "spending"],
    ["Health and cliffs", "health"],
    ["Where you live", "locations"],
    ["Housing", "mortgage"],
    ["Assumptions", "assumptions"],
    ["Estate and heirs", "estate"],
  ];
  for (const [name, tab] of links) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(onOpenInput).toHaveBeenLastCalledWith(tab);
  }
});

test("the Print button prints the page", () => {
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  render(<PlanSummary {...props()} />);
  fireEvent.click(screen.getByRole("button", { name: "Print" }));
  expect(print).toHaveBeenCalledTimes(1);
});

test("a bare scenario says what is missing instead of showing empty tables", () => {
  render(<PlanSummary {...props({ scenario: SAMPLE })} />);
  expect(screen.getByText("No mortgage.")).toBeInTheDocument();
  expect(screen.getByText("No other properties.")).toBeInTheDocument();
  expect(screen.getByText("No heirs entered.")).toBeInTheDocument();
  expect(screen.queryByRole("table", { name: "Properties" })).toBeNull();
});

// --- changes since the saved version -----------------------------------------------------------

const EDITED_FULL: Scenario = {
  ...FULL,
  spending: { ...FULL.spending, annual: "91000.00" },
  accounts: FULL.accounts.slice(0, 2),
};

test("unsaved edits: a list of the changes, open by default, as 'path: old -> new'", () => {
  render(<PlanSummary {...props({ scenario: EDITED_FULL, saved: FULL })} />);
  const panel = screen.getByText(/Changes since the saved version/).closest("details")!;
  expect(panel).toHaveAttribute("open");
  const list = within(panel).getByRole("list", { name: "Changed fields" });
  expect(within(list).getByText("spending.annual: 105000.00 -> 91000.00")).toBeInTheDocument();
  expect(within(list).getByText(/^accounts\[2\]: .* -> \(none\)$/)).toBeInTheDocument();
  expect(within(list).getAllByRole("listitem")).toHaveLength(3); // + accounts[3]
});

test("clean inputs: the change list is collapsed and says nothing changed", () => {
  render(<PlanSummary {...props({ saved: FULL })} />);
  const panel = screen.getByText(/Changes since the saved version/).closest("details")!;
  expect(panel).not.toHaveAttribute("open");
  expect(within(panel).getByText("No changes.")).toBeInTheDocument();
});

test("no saved scenario passed: no change panel at all", () => {
  render(<PlanSummary {...props()} />);
  expect(screen.queryByText(/Changes since the saved version/)).toBeNull();
});

// --- on the plan page ----------------------------------------------------------------------------

test("the Plan summary tab shows the current scenario and a section link opens its input tab", async () => {
  const server = fakeServer();
  server.addPlan("Our plan", FULL);
  window.history.replaceState(null, "", "/#/plans/1?out=summary");
  window.localStorage.setItem("rp.navInputs", "0");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  const summary = await screen.findByRole("region", { name: "Plan summary" });
  expect(within(summary).getByRole("table", { name: "Accounts" })).toBeInTheDocument();
  fireEvent.click(within(summary).getByRole("button", { name: "Accounts" }));
  expect(screen.getByRole("tab", { name: "Savings and accounts" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByRole("form", { name: "Scenario" })).toBeVisible();
});

test("the Spending section link opens the Spending tab and the Assumptions link opens the Assumptions bar", async () => {
  const server = fakeServer();
  server.addPlan("Our plan", FULL);
  window.history.replaceState(null, "", "/#/plans/1?out=summary");
  window.localStorage.setItem("rp.navInputs", "0");
  window.localStorage.setItem("rp.budgetMarketOpen.1", "0");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  const summary = await screen.findByRole("region", { name: "Plan summary" });
  const toggle = within(screen.getByRole("region", { name: "Assumptions" })).getByRole("button");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(within(summary).getByRole("button", { name: "Assumptions" }));
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(toggle); // collapse again
  expect(screen.getByRole("tab", { name: "Spending" })).toHaveAttribute("aria-selected", "false");
  fireEvent.click(within(summary).getByRole("button", { name: "Spending" }));
  expect(screen.getByRole("tab", { name: "Spending" })).toHaveAttribute("aria-selected", "true");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});
