import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Budget column labelling ("This year") reads the real clock; these fixtures are all dated
// 2026, so pin "now" there rather than letting the suite drift as calendar years pass.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00Z") }));
afterEach(() => vi.useRealTimers());
import type { LocationEntry, LocationProfile, ProjectionResult, Scenario, YearRow } from "./api";
import BudgetMarketBar from "./BudgetMarketBar";
import BudgetTotals, { budgetColumns, budgetTotalSummary } from "./BudgetTotals";
import HealthCostsFields, { HealthPremiumsNotice } from "./HealthCosts";
import SpendingTab from "./SpendingTab";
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

// --- out-of-pocket medical: one way in at a time -----------------------------------------------------

const LONG: Scenario = { ...SAMPLE, end_year: 2060 }; // taxpayer: all three phases; spouse: two
const HOUSEHOLD_LABEL = "Household out-of-pocket medical per year (today's $)";
const withMedical = (s: Scenario, medical: string): Scenario => ({
  ...s,
  spending: { ...s.spending, medical_annual: medical },
});
const withCosts = (s: Scenario, costs: NonNullable<Scenario["health"]>["costs"]): Scenario => ({
  ...s,
  health: { coverage: [], prior_magi: {}, near_cliff_margin: "5000", ...s.health, costs },
});
const cells = () => screen.queryAllByLabelText(/out-of-pocket per year \(today's \$\)/);

test("a household-only plan opens in household mode: one field, no grid", () => {
  render(<Harness initial={withMedical(LONG, "10000")} />);
  expect(screen.getByRole("radiogroup", { name: /out-of-pocket medical/i })).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "One amount for the household" })).toBeChecked();
  expect(screen.getByLabelText(HOUSEHOLD_LABEL)).toHaveValue(10000);
  expect(cells()).toHaveLength(0);
  expect(latest).toBeNull(); // opening writes nothing
  // The old either/or paragraphs are gone; the one premium note stays.
  expect(screen.queryAllByText(/The planner calculates:/)).toHaveLength(0);
  expect(screen.queryAllByText(/You enter:/)).toHaveLength(0);
  expect(screen.getAllByText(/The planner already calculates ACA premiums/)).toHaveLength(1);
});

test("a by-person plan opens in by-person mode: the grid and never the household field", () => {
  const s = withCosts(LONG, [{ person: "taxpayer", working: { out_of_pocket_annual: "1500" } }]);
  render(<Harness initial={s} />);
  expect(screen.getByRole("radio", { name: "By person and phase" })).toBeChecked();
  expect(screen.queryByLabelText(HOUSEHOLD_LABEL)).toBeNull();
  expect(
    screen.getByLabelText("You, while working: out-of-pocket per year (today's $)"),
  ).toHaveValue(1500);
  expect(
    screen.getByLabelText("Your spouse, retired before 65: out-of-pocket per year (today's $)"),
  ).toHaveValue(null);
  // A blank cell shows 0 as a placeholder, not prose.
  expect(
    screen.getByLabelText("Your spouse, retired before 65: out-of-pocket per year (today's $)"),
  ).toHaveAttribute("placeholder", "0");
  expect(screen.getByTestId("oop-total")).toHaveTextContent("Household total today: $1,500.");
  expect(latest).toBeNull();
});

test("phases a person never reaches are folded under 'Show other phases', not removed", () => {
  render(
    <Harness
      initial={withCosts(SAMPLE, [{ person: "taxpayer", working: { out_of_pocket_annual: "1" } }])}
    />,
  );
  // SAMPLE ends in 2027: the taxpayer is only ever working, the spouse only retired before 65.
  expect(cells()).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Show other phases" }));
  expect(cells()).toHaveLength(6);
});

test("with one person there is no person heading and one column group", () => {
  const solo = withCosts({ ...LONG, spouse: null }, [
    { person: "taxpayer", working: { out_of_pocket_annual: "900" } },
  ]);
  render(<Harness initial={solo} />);
  expect(screen.queryByRole("heading", { name: "You", level: 4 })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Your spouse", level: 4 })).toBeNull();
  expect(cells().length).toBe(3);
  expect(screen.getByLabelText("While working: out-of-pocket per year (today's $)")).toHaveValue(
    900,
  );
});

test("household -> by person writes nothing until Apply; Apply keeps the household value", () => {
  render(<Harness initial={withMedical(LONG, "10000")} />);
  fireEvent.click(screen.getByRole("radio", { name: "By person and phase" }));
  expect(latest).toBeNull();
  expect(screen.queryByLabelText(HOUSEHOLD_LABEL)).toBeNull(); // never both at once
  expect(screen.getByText(/Proposed from your household figure of \$10,000/)).toBeInTheDocument();
  expect(
    screen.getByText(/After one of you dies, only the survivor's amount counts/),
  ).toBeInTheDocument();
  // 10,000 / 2 people, in every phase each person reaches, as ordinary editable values.
  const alexWorking = screen.getByLabelText(
    "You, while working: out-of-pocket per year (today's $)",
  );
  expect(alexWorking).toHaveValue(5000);
  fireEvent.change(alexWorking, { target: { value: "6000" } });
  expect(latest).toBeNull(); // edits stay in the proposal
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(latest!.spending.medical_annual).toBe("10000");
  const costs = latest!.health!.costs!;
  expect(costs.find((c) => c.person === "taxpayer")).toEqual({
    person: "taxpayer",
    working: { out_of_pocket_annual: "6000" },
    before_65: { out_of_pocket_annual: "5000" },
    age_65_plus: { out_of_pocket_annual: "5000" },
  });
  expect(costs.find((c) => c.person === "spouse")).toEqual({
    person: "spouse",
    before_65: { out_of_pocket_annual: "5000" },
    age_65_plus: { out_of_pocket_annual: "5000" },
  });
});

test("Cancel on the proposal leaves the plan untouched and returns to household mode", () => {
  render(<Harness initial={withMedical(LONG, "10000")} />);
  fireEvent.click(screen.getByRole("radio", { name: "By person and phase" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(latest).toBeNull();
  expect(screen.getByLabelText(HOUSEHOLD_LABEL)).toHaveValue(10000);
  expect(cells()).toHaveLength(0);
});

const BY_PERSON = withCosts(withMedical(LONG, "0"), [
  {
    person: "taxpayer",
    working: { premium_annual: "2000", out_of_pocket_annual: "1500" },
    before_65: { out_of_pocket_annual: "4000" },
  },
  { person: "spouse", before_65: { out_of_pocket_annual: "700" } },
]);

test("by person -> household asks first, names the dollars, then clears only out-of-pocket", () => {
  render(<Harness initial={BY_PERSON} />);
  fireEvent.click(screen.getByRole("radio", { name: "One amount for the household" }));
  expect(latest).toBeNull();
  const dialog = screen.getByRole("alertdialog");
  // Today: taxpayer working 1,500 + spouse retired before 65 700 = 2,200; household figure was 0.
  expect(dialog).toHaveTextContent(
    "Per-person amounts ($2,200 a year today) will be removed and the household amount of $2,200 used for every year.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(latest).toBeNull();
  expect(cells().length).toBeGreaterThan(0);

  fireEvent.click(screen.getByRole("radio", { name: "One amount for the household" }));
  fireEvent.click(screen.getByRole("button", { name: "Switch" }));
  expect(latest!.spending.medical_annual).toBe("2200");
  const taxpayer = latest!.health!.costs!.find((c) => c.person === "taxpayer")!;
  expect(taxpayer.working).toEqual({ premium_annual: "2000", out_of_pocket_annual: null });
  expect(
    latest!.health!.costs!.every((c) =>
      [c.working, c.before_65, c.age_65_plus].every((p) => !p || p.out_of_pocket_annual == null),
    ),
  ).toBe(true);
  expect(screen.getByLabelText(HOUSEHOLD_LABEL)).toHaveValue(2200);
});

test("the switch keeps an existing household figure rather than the per-person sum", () => {
  render(<Harness initial={withMedical(BY_PERSON, "9000")} />);
  fireEvent.click(screen.getByRole("radio", { name: "One amount for the household" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent(
    "Per-person amounts ($2,200 a year today) will be removed and the household amount of $9,000 used for every year.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Switch" }));
  expect(latest!.spending.medical_annual).toBe("9000");
});

test("a plan with both opens by person with a notice, and nothing changes until a click", () => {
  render(<Harness initial={withMedical(BY_PERSON, "9000")} />);
  expect(screen.getByRole("radio", { name: "By person and phase" })).toBeChecked();
  expect(
    screen.getByText(
      "Your household figure of $9,000 is not used because you entered amounts by person.",
    ),
  ).toBeInTheDocument();
  expect(latest).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Use it instead" }));
  expect(latest).toBeNull(); // a confirmation first
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove it" }));
  expect(latest!.spending.medical_annual).toBe("0");
  expect(latest!.health!.costs).toEqual(BY_PERSON.health!.costs); // the entries are untouched
  expect(screen.queryByText(/is not used because/)).toBeNull();
});

test("the premiums grid uses the new labels, hints and an ACA pointer; premiums stay per person", () => {
  const withAca: Scenario = {
    ...LONG,
    health: {
      coverage: [
        {
          person: "taxpayer",
          kind: "aca",
          start_year: 2031,
          end_year: 2033,
          slcsp_annual: "11000",
        },
      ],
      prior_magi: {},
      near_cliff_margin: "5000",
    },
  };
  render(<Harness initial={withAca} />);
  expect(screen.getByRole("heading", { name: "Other premiums" })).toBeInTheDocument();
  const label = "You: Other premium: retiree, COBRA or dental (not ACA)";
  fireEvent.change(screen.getByLabelText(label), { target: { value: "3000" } });
  expect(latest!.health!.costs).toEqual([
    { person: "taxpayer", before_65: { premium_annual: "3000" } },
  ]);
  expect(screen.getAllByLabelText(/Employee share of employer premium/)).toHaveLength(2);
  expect(screen.getAllByLabelText(/Medigap and Part D premium/)).toHaveLength(2);
  expect(screen.getAllByText("Part B and IRMAA are calculated for you.")).toHaveLength(2);
  expect(screen.getByText(/ACA marketplace 2031-2033 is set under/).textContent).toContain(
    "(benchmark $11,000)",
  );
  // Clearing goes back to "not entered" (null), not 0.
  fireEvent.change(screen.getByLabelText(label), { target: { value: "" } });
  expect(latest!.health!.costs![0].before_65!.premium_annual).toBeNull();
});

const ESTIMATED: Scenario = withCosts({ ...LONG, spouse: null, location: ESTIMATE_PLACE }, [
  { person: "taxpayer", before_65: { out_of_pocket_annual: "250" } },
]);

test("one estimate control per section fills blank cells only and keeps source and date", () => {
  render(<Harness initial={ESTIMATED} />);
  expect(screen.getAllByRole("button", { name: "Fill" })).toHaveLength(2); // out-of-pocket, premiums
  expect(latest).toBeNull(); // never applied silently
  const oop = screen.getByRole("region", { name: "Out-of-pocket medical" });
  fireEvent.click(within(oop).getByRole("button", { name: "Fill" }));
  // The typed 250 stays; there is no estimate for the other phases, so nothing else fills.
  expect(latest).toBeNull();
  expect(within(oop).getByRole("status")).toHaveTextContent("Nothing to fill");
  // Blank in the premiums grid: filled from the estimate.
  const prem = screen.getByRole("region", { name: "Other premiums" });
  fireEvent.click(within(prem).getByRole("button", { name: "Fill" }));
  expect(latest!.health!.costs![0].before_65).toEqual({
    out_of_pocket_annual: "250",
    premium_annual: "4000",
  });
  const status = within(prem).getByRole("status");
  expect(status).toHaveTextContent(
    "Filled 1 blank from McCall, Idaho (official-source-estimate, as of 2026-12-01).",
  );
  expect(within(status).getByRole("link", { name: "Source" })).toHaveAttribute(
    "href",
    "official-source-estimate",
  );
});

test("an estimate fills only blank out-of-pocket cells, never a typed one", () => {
  const blankOop = withCosts({ ...LONG, spouse: null, location: ESTIMATE_PLACE }, [
    { person: "taxpayer", working: { out_of_pocket_annual: "10" } },
  ]);
  render(<Harness initial={blankOop} />);
  const oop = screen.getByRole("region", { name: "Out-of-pocket medical" });
  fireEvent.click(within(oop).getByRole("button", { name: "Fill" }));
  expect(latest!.health!.costs![0]).toEqual({
    person: "taxpayer",
    working: { out_of_pocket_annual: "10" },
    before_65: { out_of_pocket_annual: "1500" },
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
  render(<Harness initial={{ ...ESTIMATED, location: eur }} />);
  const prem = screen.getByRole("region", { name: "Other premiums" });
  fireEvent.click(within(prem).getByRole("button", { name: "Fill" }));
  expect(within(prem).getByRole("status")).toHaveTextContent("Enter a EUR to USD rate");
  expect(latest).toBeNull();
});

test("no estimate control without an estimate", () => {
  render(<Harness initial={LONG} />);
  expect(screen.queryByRole("button", { name: "Fill" })).toBeNull();
});

test("a plan's older copy of a location takes its estimates from the library", () => {
  const library: LocationEntry[] = [
    { profile: ESTIMATE_PLACE, builtin: true, unverified: [], assumptions: [], updated_at: null },
  ];
  render(<Harness initial={{ ...LONG, spouse: null, location: MCCALL }} library={library} />);
  expect(screen.getAllByRole("button", { name: "Fill" })).toHaveLength(1); // premiums section only
});

test("the Health tab shows the household figure only in household mode, never with the grid", () => {
  for (const s of [withMedical(LONG, "10000"), BY_PERSON]) {
    render(<Harness initial={s} />);
    const field = screen.queryAllByLabelText(HOUSEHOLD_LABEL).length;
    expect(field + (cells().length > 0 ? 1 : 0)).toBe(1);
    cleanup();
  }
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

test("the yearly costs table lists the five buckets and the total", () => {
  render(<BudgetTotals result={WITH_BUDGET} real={false} />);
  const table = screen.getByRole("table");
  for (const line of ["Living", "Health care", "Housing", "Taxes", "Other", "Yearly costs"]) {
    expect(within(table).getByRole("rowheader", { name: line })).toBeInTheDocument();
  }
  expect(screen.getByTestId("budget-total-2027")).toHaveTextContent("$92,500");
});

test("real dollars divide each row by its own deflator", () => {
  render(<BudgetTotals result={WITH_BUDGET} real />);
  // 2027 deflator is 1.025 in the fixture: 92,500 / 1.025 = 90,244.
  expect(screen.getByTestId("budget-total-2027")).toHaveTextContent("$90,244");
});

test("the collapsed summary carries the total", () => {
  expect(budgetTotalSummary(WITH_BUDGET, false)).toMatch(/^Yearly costs \$\d[\d,]*\/yr in \d{4}$/);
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
  expect(screen.getByTestId("budget-market-summary")).toHaveTextContent(/Yearly costs/);
  fireEvent.click(screen.getByRole("button", { name: "Assumptions" }));
  fireEvent.click(screen.getAllByRole("button", { name: /Health costs/ })[0]);
  expect(onOpen).toHaveBeenCalled();
});

test("the Spending tab carries the note and links to Health costs", () => {
  const onOpen = vi.fn();
  render(<SpendingTab scenario={SAMPLE} onChange={vi.fn()} onOpenHealthCosts={onOpen} />);
  expect(screen.getByTestId("spending-note")).toHaveTextContent(/does NOT include health premiums/);
  fireEvent.click(screen.getByRole("button", { name: /Health costs/ }));
  expect(onOpen).toHaveBeenCalled();
});
