import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULT_ESTATE, type Scenario } from "./api";
import type { FieldIssue } from "./issues";
import ScenarioForm from "./ScenarioForm";
import { SAMPLE } from "./testFixtures";
import { chooseAccountType, fakeServer, legacyLanding, openDrawer, openTab } from "./testServer";

// Synthetic accounts only.
let latest: Scenario | null = null;
let reported: FieldIssue[] = [];

function Harness({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return (
    <ScenarioForm
      scenario={scenario}
      onChange={(s) => {
        latest = s;
        setScenario(s);
      }}
      onIssues={(items) => (reported = items)}
    />
  );
}

function open(initial: Scenario = SAMPLE) {
  latest = null;
  reported = [];
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} />
    </QueryClientProvider>,
  );
  openTab("Savings and accounts");
}

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

test("accounts are summary rows: name, type, owner, balance, and a total", () => {
  open();
  const table = screen.getByRole("table", { name: "Accounts" });
  expect(within(table).getByRole("columnheader", { name: "Balance ($)" })).toHaveClass("num");
  const row = within(table).getByRole("row", { name: /Joint brokerage/ });
  expect(row).toHaveTextContent("Taxable brokerage");
  // Owners by name; "You" while the name is blank (I-S4: names, not roles).
  expect(within(row).getByRole("cell", { name: "You" })).toBeInTheDocument();
  expect(within(row).getByRole("cell", { name: "$380,000" })).toHaveClass("num");
  expect(within(table).getByRole("row", { name: /Total/ })).toHaveTextContent("$420,000");
  // The fields live in the drawer, not on the page.
  expect(screen.queryByLabelText("Cost basis")).toBeNull();
});

test("Add account picks a type and opens a draft; the balance starts empty and is required", () => {
  latest = null;
  open({ ...SAMPLE, accounts: [] });
  expect(screen.getByText(/No accounts yet/)).toBeInTheDocument();
  chooseAccountType("roth_ira");
  const drawer = screen.getByRole("dialog", { name: "New account" });
  const contributions = within(drawer).getByLabelText("Contributions (basis)");
  expect(contributions).toHaveValue(null); // empty, not a made-up $0
  const add = within(drawer).getByRole("button", { name: "Add account" });
  expect(add).toBeDisabled();
  expect(latest).toBeNull(); // nothing written while drafting
  fireEvent.change(contributions, { target: { value: "20000" } });
  expect(latest).toBeNull();
  fireEvent.click(add);
  expect(latest!.accounts.map((p) => p.account.name)).toEqual(["Roth IRA 1"]);
  expect(latest!.accounts[0].account.contributions).toBe("20000");
});

test("Add an account opens a chooser of plain types; picking none writes nothing (I-S8)", () => {
  latest = null;
  open();
  fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
  const choice = screen.getByRole("group", { name: "What kind of account?" });
  expect(within(choice).getByRole("button", { name: "Workplace plan" })).toBeInTheDocument();
  expect(choice).toHaveTextContent("401(k), 403(b), 457(b), TSP");
  expect(choice).toHaveTextContent("Pensions and annuities go under Income.");
  fireEvent.click(within(choice).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("group", { name: "What kind of account?" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(latest).toBeNull();
});

test("the total says how much is taxed when withdrawn, tax-free and other", () => {
  open();
  // SAMPLE: a brokerage and cash only, so nothing is pre-tax or Roth.
  expect(screen.getByTestId("tax-type-totals")).toHaveTextContent(
    "Taxed when withdrawn $0 · Tax-free (Roth) $0 · Other $420,000",
  );
});

test("a brokerage owner hint says a joint account only decides whose name appears", () => {
  open({ ...SAMPLE, spouse: SAMPLE.spouse ?? SAMPLE.taxpayer });
  openDrawer("Joint brokerage");
  expect(
    within(screen.getByRole("dialog")).getByText(/For a joint account pick either/),
  ).toBeTruthy();
});

test("a new account's draft: Cancel and Esc write nothing", () => {
  latest = null;
  open();
  for (const close of ["Cancel", "Escape"]) {
    chooseAccountType("cash");
    const drawer = screen.getByRole("dialog", { name: "New account" });
    fireEvent.change(within(drawer).getByLabelText("Balance"), { target: { value: "5" } });
    if (close === "Cancel") fireEvent.click(within(drawer).getByRole("button", { name: "Cancel" }));
    else fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  expect(latest).toBeNull();
});

test("editing in the drawer updates the scenario and the row live", () => {
  open();
  openDrawer("Savings");
  fireEvent.change(within(screen.getByRole("dialog")).getByLabelText("Balance"), {
    target: { value: "55000" },
  });
  expect(latest!.accounts[1].account.balance).toBe("55000");
  expect(screen.getByRole("row", { name: /Savings/ })).toHaveTextContent("$55,000");
});

test("Duplicate copies an account under a new id and name", () => {
  open();
  fireEvent.click(screen.getByRole("button", { name: "Duplicate Savings" }));
  const copy = latest!.accounts[2].account;
  expect(copy.name).toBe("Savings copy");
  expect(copy.id).not.toBe("cash");
  expect(copy.balance).toBe("40000.00");
  expect(screen.getByRole("dialog", { name: "Savings copy" })).toBeInTheDocument();
});

test("accounts can be reordered", () => {
  open();
  fireEvent.click(screen.getByRole("button", { name: "Move Savings up" }));
  expect(latest!.accounts.map((p) => p.account.name)).toEqual(["Savings", "Joint brokerage"]);
});

test("Delete removes the account and Undo brings it back", () => {
  open();
  fireEvent.click(screen.getByRole("button", { name: "Delete Joint brokerage" }));
  expect(latest!.accounts.map((p) => p.account.name)).toEqual(["Savings"]);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(latest!.accounts.map((p) => p.account.name)).toEqual(["Joint brokerage", "Savings"]);
});

test("an invalid account in a closed drawer warns on its row and is reported as one issue", () => {
  const bad: Scenario = {
    ...SAMPLE,
    accounts: [SAMPLE.accounts[0], { account: { ...SAMPLE.accounts[1].account, balance: "-5" } }],
  };
  open(bad);
  expect(screen.getByTitle("A balance is below $0")).toBeInTheDocument();
  const tab = screen.getByRole("tab", { name: /^Savings and accounts/ });
  expect(tab).not.toHaveTextContent("error");
  expect(reported).toHaveLength(1);

  // Open: the field itself is counted (once, not as the field and the row), then fixed.
  openDrawer("Savings");
  expect(reported).toHaveLength(1);
  expect(reported[0].label).toBe("Balance");
  // The box shows its error at once (the label's text grows by it), so match the label's start.
  fireEvent.change(within(screen.getByRole("dialog")).getByLabelText(/^Balance/), {
    target: { value: "10" },
  });
  expect(reported).toHaveLength(0);
  expect(screen.queryByTitle("A balance is below $0")).toBeNull();
});

test("a heir with a problem is reported while their drawer is closed, then clears", () => {
  const heir = {
    id: "heir-1",
    name: "Synthetic heir",
    relationship: "child" as const,
    birth_date: "",
    income: "0",
    filing_status: "single" as const,
  };
  open({ ...SAMPLE, estate: { ...DEFAULT_ESTATE, heirs: [heir] } });
  const tab = screen.getByRole("tab", { name: /^Heirs/ });
  expect(tab).not.toHaveTextContent("error");
  expect(reported).toHaveLength(1);
  expect(reported[0].tab).toBe("estate");
  openTab("Heirs");
  openDrawer("Synthetic heir");
  fireEvent.change(within(screen.getByRole("dialog")).getByLabelText("Birth date"), {
    target: { value: "1990-05-01" },
  });
  expect(reported).toHaveLength(0);
});
