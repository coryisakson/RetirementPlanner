// UX I-S8 (input-screens.md §6, §7): pensions on Income, first Roth year and required cost basis
// on new accounts. Saved plans keep every value they have. Synthetic values only.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import ScenarioForm from "./ScenarioForm";
import { SAMPLE } from "./testFixtures";
import { chooseAccountType, fakeServer, legacyLanding, openDrawer, openTab } from "./testServer";

let latest: Scenario | null = null;

function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return (
    <ScenarioForm
      scenario={scenario}
      onChange={(s) => {
        latest = s;
        setScenario(s);
      }}
    />
  );
}

function open(tab: string, initial: Scenario = SAMPLE) {
  latest = null;
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
  openTab(tab);
}

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

const INCOME_TAB = "Income";

test("Income has a pensions card; adding one stores a pension on that person", () => {
  open(INCOME_TAB);
  expect(screen.getByText("No pensions.")).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button", { name: /^Add a pension for/ })[0]);
  const card = screen.getByRole("group", { name: /: pension$/ });
  fireEvent.change(within(card).getByLabelText(/pension per year/), {
    target: { value: "24000" },
  });
  fireEvent.click(within(card).getByLabelText(/pension rises with inflation/));
  expect(latest!.taxpayer.pension).toEqual({
    annual: "24000",
    start_year: 2030,
    indexed: true,
  });
  // The survivor share is the Estate setting, edited next to the pension.
  const pensions = screen.getByRole("group", { name: "Pensions and annuities" });
  fireEvent.change(within(pensions).getByLabelText("Pension continued to the survivor (%)"), {
    target: { value: "50" },
  });
  expect(latest!.estate?.pension_survivor_share).toBe("0.5");
  fireEvent.click(within(card).getByRole("button", { name: /^Remove .*pension$/ }));
  expect(latest!.taxpayer.pension).toBeNull();
});

test("a saved plan without a pension is untouched by opening Income", () => {
  open(INCOME_TAB);
  expect(latest).toBeNull(); // nothing is written until the user edits
  expect(SAMPLE.taxpayer.pension ?? null).toBeNull();
});

test("a new Roth IRA starts 'more than 5 years ago' with the year shown", () => {
  open("Savings and accounts", { ...SAMPLE, accounts: [] });
  chooseAccountType("roth_ira");
  const drawer = screen.getByRole("dialog", { name: "New account" });
  expect(within(drawer).getByLabelText("Year of first Roth contribution")).toHaveValue(2021);
  expect(drawer).toHaveTextContent("More than 5 years ago");
  fireEvent.change(within(drawer).getByLabelText("Contributions (basis)"), {
    target: { value: "20000" },
  });
  fireEvent.click(within(drawer).getByRole("button", { name: "Add account" }));
  expect(latest!.accounts[0].account.first_contribution_year).toBe(2021);
});

test("a saved Roth IRA keeps its first year", () => {
  const saved: Scenario = {
    ...SAMPLE,
    accounts: [
      ...SAMPLE.accounts,
      {
        account: {
          kind: "roth_ira",
          id: "saved-roth",
          name: "Saved Roth",
          owner: "taxpayer",
          contributions: "10000",
          earnings: "500",
          first_contribution_year: 2026,
        },
        asset_mix: null,
      },
    ],
  };
  open("Savings and accounts", saved);
  openDrawer("Saved Roth");
  expect(screen.getByLabelText("Year of first Roth contribution")).toHaveValue(2026);
  expect(latest).toBeNull();
});

test("a saved Roth IRA with no first year shows the box empty, as the engine reads it", () => {
  // No year saved: the engine treats the Roth clock as not started (earnings not yet tax-free),
  // so the box must not show the plan's first year in its place. Nothing is rewritten.
  const saved: Scenario = {
    ...SAMPLE,
    accounts: [
      ...SAMPLE.accounts,
      {
        account: {
          kind: "roth_ira",
          id: "no-year-roth",
          name: "No-year Roth",
          owner: "taxpayer",
          contributions: "0",
          earnings: "500",
        },
        asset_mix: null,
      },
    ],
  };
  open("Savings and accounts", saved);
  openDrawer("No-year Roth");
  const box = screen.getByLabelText("Year of first Roth contribution");
  expect(box).toHaveValue(null);
  expect(screen.queryByText(/More than 5 years ago/)).toBeNull();
  expect(screen.getByText(/No year saved/)).toBeInTheDocument();
  expect(latest).toBeNull();
});

test("a new brokerage account asks for its cost basis instead of assuming $0", () => {
  open("Savings and accounts");
  chooseAccountType("taxable");
  const drawer = screen.getByRole("dialog", { name: "New account" });
  const basis = within(drawer).getByLabelText("Cost basis") as HTMLInputElement;
  expect(basis.value).toBe("");
  const add = within(drawer).getByRole("button", { name: "Add account" });
  fireEvent.change(within(drawer).getByLabelText("Balance"), { target: { value: "1000" } });
  expect(add).toBeDisabled(); // the balance alone is not enough
  fireEvent.change(basis, { target: { value: "600" } });
  expect(add).toBeEnabled();
});
