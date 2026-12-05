import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AccountPlan, ProjectionResult, Scenario, YearRow } from "./api";
import ScenarioForm from "./ScenarioForm";
import { RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, openTab } from "./testServer";
import YearTable from "./YearTable";

// Shaped like plan 4's "Empower 401(k)" (after-tax + in-plan conversion on, Roth employer off).
const EMPOWER: AccountPlan = {
  account: {
    kind: "employer_plan",
    id: "employer-plan-2",
    name: "Empower 401(k)",
    owner: "taxpayer",
    plan_type: "401k",
    employer: "Leidos",
    pre_tax: "0",
    roth_contributions: "0",
    roth_earnings: "0",
    roth_percentage: "1",
    roth_first_contribution_year: 2026,
    after_tax_basis: "1200.00",
    after_tax_earnings: "300.00",
    features: {
      allows_after_tax: true,
      allows_in_plan_roth_conversion: true,
      allows_roth_employer_contributions: false,
    },
    separation_year: null,
  },
  asset_mix: { stocks: "0.80", bonds: "0.20" },
  contributions: { employee_deferral: "34000", employer: "9000", after_tax: "40500" },
  current_employer: true,
};

// An older saved plan: none of the after-tax fields or feature checkboxes.
const OLD_PLAN: AccountPlan = {
  account: {
    kind: "employer_plan",
    id: "old-401k",
    name: "Old 401(k)",
    owner: "taxpayer",
    plan_type: "401k",
    pre_tax: "50000",
    roth_contributions: "0",
    roth_earnings: "0",
  },
  asset_mix: { stocks: "0.60", bonds: "0.40" },
  contributions: { employee_deferral: "10000", employer: "2000" },
};

function withAccounts(...accounts: AccountPlan[]): Scenario {
  return { ...SAMPLE, accounts };
}

let latest: Scenario | null = null;

function Harness({ initial, result }: { initial: Scenario; result?: ProjectionResult }) {
  const [scenario, setScenario] = useState(initial);
  const onChange = (s: Scenario) => {
    latest = s;
    setScenario(s);
  };
  return <ScenarioForm scenario={scenario} onChange={onChange} result={result} />;
}

afterEach(() => vi.restoreAllMocks());

function openCard(initial: Scenario, name: string, result?: ProjectionResult) {
  latest = null;
  fakeServer(); // the locations tab queries the location library
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} result={result} />
    </QueryClientProvider>,
  );
  openTab("Accounts and 401(k)s");
  return screen.getByRole("group", { name: new RegExp(`^${name.replace(/[()]/g, "\\$&")}`) });
}

const AFTER_TAX = "Yearly after-tax contribution while working";

test("employer-plan card shows the three feature boxes, after-tax input and balances", () => {
  const card = openCard(withAccounts(EMPOWER), "Empower 401(k)");
  expect(
    within(card).getByLabelText("Plan allows after-tax (non-Roth) contributions"),
  ).toBeChecked();
  expect(
    within(card).getByLabelText("Plan allows in-plan Roth conversion of after-tax money"),
  ).toBeChecked();
  expect(within(card).getByLabelText("Plan allows Roth employer contributions")).not.toBeChecked();
  expect(within(card).getByLabelText(AFTER_TAX)).toHaveValue(40500);
  expect(within(card).getByLabelText(AFTER_TAX)).toBeEnabled();
  expect(within(card).getByLabelText("After-tax basis")).toHaveValue(1200);
  expect(within(card).getByLabelText("After-tax earnings")).toHaveValue(300);
});

test("Total annual additions sums deferral + employer + after-tax and follows edits", () => {
  const card = openCard(withAccounts(EMPOWER), "Empower 401(k)");
  expect(within(card).getByText(/Total annual additions/)).toHaveTextContent("$83,500");
  fireEvent.change(within(card).getByLabelText(AFTER_TAX), { target: { value: "0" } });
  expect(within(card).getByText(/Total annual additions/)).toHaveTextContent("$43,000");
  expect(latest!.accounts[0].contributions!.after_tax).toBe("0");
  // Nothing else on the plan entry changed.
  expect({ ...latest!.accounts[0], contributions: EMPOWER.contributions }).toEqual(EMPOWER);
});

test("after-tax input is disabled unless the plan allows after-tax money", () => {
  const card = openCard(withAccounts(EMPOWER), "Empower 401(k)");
  fireEvent.click(within(card).getByLabelText("Plan allows after-tax (non-Roth) contributions"));
  expect(within(card).getByLabelText(AFTER_TAX)).toBeDisabled();
  expect(within(card).getByLabelText("After-tax basis")).toBeDisabled();
  expect(within(card).getByText(/Disabled: tick/)).toBeInTheDocument();
  // Unticking clears what the engine would reject without the feature.
  const a = latest!.accounts[0];
  expect(a.account.features!.allows_after_tax).toBe(false);
  expect(a.account.features!.allows_in_plan_roth_conversion).toBe(true);
  expect(a.account.after_tax_basis).toBe("0");
  expect(a.account.after_tax_earnings).toBe("0");
  expect(a.contributions!.after_tax).toBe("0");
});

test("an older plan without the new fields renders defaults off/0 and is not rewritten", () => {
  const initial = withAccounts(OLD_PLAN);
  const card = openCard(initial, "Old 401(k)");
  for (const label of [
    "Plan allows after-tax (non-Roth) contributions",
    "Plan allows in-plan Roth conversion of after-tax money",
    "Plan allows Roth employer contributions",
  ])
    expect(within(card).getByLabelText(label)).not.toBeChecked();
  expect(within(card).getByLabelText(AFTER_TAX)).toHaveValue(0);
  expect(within(card).getByLabelText(AFTER_TAX)).toBeDisabled();
  expect(within(card).getByLabelText("After-tax basis")).toHaveValue(0);
  expect(within(card).getByLabelText("After-tax earnings")).toHaveValue(0);
  expect(within(card).getByText(/Total annual additions/)).toHaveTextContent("$12,000");
  expect(latest).toBeNull(); // rendering alone writes none of the new fields
});

// A working-year row whose trace carries the engine's contribution entry (415(c) cut after-tax).
function contributionRow(): YearRow {
  const base = RESULT.rows[0];
  return {
    ...base,
    trace: [
      ...base.trace,
      {
        step: "contribution_employer-plan-2",
        description:
          "Contribution to employer_plan employer-plan-2 (age 58 at Dec 31): 415(c) annual " +
          "additions limit reached; 9500.00 over the limit not contributed",
        rules: { "contributions.defined_contribution_415c": "72000" },
        lines: {
          requested: "83500.00",
          accepted: "74000.00",
          excess: "9500.00",
          pre_tax: "0.00",
          roth: "24500.00",
          after_tax: "38500.00",
          employer_pre_tax: "9000.00",
          employer_roth: "0.00",
          wage_exclusion: "0.00",
          taxable_income: "0.00",
          household_cash: "63000.00",
        },
      },
      {
        step: "contribution_brokerage",
        description: "Contribution to taxable brokerage (age 58 at Dec 31)",
        rules: {},
        lines: {
          requested: "5000.00",
          accepted: "5000.00",
          excess: "0.00",
          household_cash: "5000.00",
        },
      },
    ],
  };
}

test("Show math panel breaks contributions into deferral, match, after-tax and converted", () => {
  render(<YearTable rows={[contributionRow()]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2026" }));
  const table = screen.getByRole("table", { name: "Contributions 2026" });
  const plan = within(table).getByRole("row", { name: /employer-plan-2/ });
  const cells = within(plan)
    .getAllByRole("cell")
    .map((c) => c.textContent);
  expect(cells).toEqual(["employer-plan-2", "$24,500", "$9,000", "$38,500", "$0", "—", "$9,500"]);
  const broker = within(table).getByRole("row", { name: /brokerage/ });
  expect(within(broker).getAllByRole("cell")[5]).toHaveTextContent("$5,000");
  expect(screen.getByText(/the whole after-tax sub-balance/)).toBeTruthy();
});

test("Show math panel shows the in-plan conversion amount from the trace", () => {
  const row = contributionRow();
  row.trace.push({
    step: "roth_conversion_employer-plan-2",
    description: "In-plan Roth conversion of after-tax money in employer-plan-2",
    rules: {},
    lines: {
      requested: "40000.00",
      accepted: "40000.00",
      basis: "39000.00",
      earnings_taxed: "1000.00",
    },
  });
  render(<YearTable rows={[row]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2026" }));
  const table = screen.getByRole("table", { name: "Contributions 2026" });
  const plan = within(table).getByRole("row", { name: /employer-plan-2/ });
  const cells = within(plan)
    .getAllByRole("cell")
    .map((c) => c.textContent);
  expect(cells).toEqual([
    "employer-plan-2",
    "$24,500",
    "$9,000",
    "$38,500",
    "$40,000",
    "—",
    "$9,500",
  ]);
});

test("the conversion checkbox states the in-plan conversion assumption", () => {
  const card = openCard(withAccounts(EMPOWER), "Empower 401(k)");
  expect(
    within(card).getByLabelText("Plan allows in-plan Roth conversion of after-tax money"),
  ).toBeChecked();
  expect(
    within(card).getByText(
      /assumes after-tax contributions are converted to Roth in-plan each year/,
    ),
  ).toHaveTextContent("earnings are taxed as ordinary income at conversion");
});

test("the card shows entered and applied amounts from the last run", () => {
  const result: ProjectionResult = { ...RESULT, rows: [contributionRow()] };
  const card = openCard(withAccounts(EMPOWER), "Empower 401(k)", result);
  const applied = within(card).getByText(/Applied in 2026/);
  expect(applied).toHaveTextContent("$74,000");
  expect(applied).toHaveTextContent("of $83,500 requested");
  expect(applied).toHaveTextContent("$9,500 over the limit");
  expect(within(card).getByText(/415\(c\) limit \(\$72,000 in 2026\)/)).toBeInTheDocument();
});
