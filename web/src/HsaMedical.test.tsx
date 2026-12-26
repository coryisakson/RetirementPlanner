import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AccountPlan, Scenario } from "./api";
import ScenarioForm from "./ScenarioForm";
import { SAMPLE } from "./testFixtures";
import { fakeServer, openDrawer, openTab } from "./testServer";

const hsa = (id: string, name: string, cap?: string | null): AccountPlan => ({
  account: { kind: "hsa", id, name, owner: "taxpayer", balance: "5000" },
  asset_mix: { stocks: "0.60", bonds: "0.40" },
  contributions: {
    amount: "3000",
    ...(cap === undefined ? {} : { hsa_medical_while_working: cap }),
  },
});

const LABEL = "Yearly medical spend from this HSA while working";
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

afterEach(() => vi.restoreAllMocks());

function open(medical: string, accounts: AccountPlan[], name = "First HSA") {
  latest = null;
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness
        initial={{ ...SAMPLE, accounts, spending: { ...SAMPLE.spending, medical_annual: medical } }}
      />
    </QueryClientProvider>,
  );
  openTab("Accounts and 401(k)s");
  openDrawer(name);
  return screen.getByRole("group", { name: new RegExp(`^${name}`) });
}

test("shows the medical expenses entered and the empty-field helper", () => {
  const card = open("6000", [hsa("a", "First HSA")]);
  const input = within(card).getByLabelText(LABEL);
  expect(input).toHaveValue(null);
  expect(input).toHaveAttribute("min", "0");
  expect(input).toHaveAttribute("max", "6000");
  expect(within(card).getByText(/Medical expenses entered: \$6,000 a year/)).toBeInTheDocument();
  expect(
    within(card).getByText("Empty: the HSA pays all medical expenses, as before"),
  ).toBeInTheDocument();
  expect(within(card).queryByText(/Leave \$/)).toBeNull();
});

test("a value shows the difference as a note and is saved", () => {
  const card = open("6000", [hsa("a", "First HSA")]);
  fireEvent.change(within(card).getByLabelText(LABEL), { target: { value: "2000" } });
  expect(latest!.accounts[0].contributions).toEqual({
    amount: "3000",
    hsa_medical_while_working: "2000",
  });
  expect(
    within(card).getByText("Leave $4,000 invested, pay medical from income"),
  ).toBeInTheDocument();
});

test("emptying the field sends null", () => {
  const card = open("6000", [hsa("a", "First HSA", "2000")]);
  const input = within(card).getByLabelText(LABEL);
  expect(input).toHaveValue(2000);
  fireEvent.change(input, { target: { value: "" } });
  expect(latest!.accounts[0].contributions!.hsa_medical_while_working).toBeNull();
  expect(within(card).queryByText(/Leave \$/)).toBeNull();
});

test("a value above the medical expenses is an inline error and is not sent", () => {
  const card = open("6000", [hsa("a", "First HSA")]);
  const input = within(card).getByLabelText(LABEL);
  fireEvent.change(input, { target: { value: "6001" } });
  fireEvent.blur(input);
  expect(latest).toBeNull();
  expect(input).toHaveValue(6001);
  expect(card.querySelector(".field-error")).not.toBeNull();
  expect(within(card).queryByText(/Leave \$/)).toBeNull();
});

test("with several HSAs the maximum is what the others leave and the note uses the sum", () => {
  const card = open("6000", [hsa("a", "First HSA", "1000"), hsa("b", "Second HSA", "3000")]);
  const input = within(card).getByLabelText(LABEL);
  expect(input).toHaveAttribute("max", "3000"); // 6000 - the second HSA's 3000
  expect(
    within(card).getByText("Leave $2,000 invested, pay medical from income"), // 6000 - 1000 - 3000
  ).toBeInTheDocument();
});

test("with no medical expenses entered the field is disabled with a hint", () => {
  const card = open("0", [hsa("a", "First HSA")]);
  expect(within(card).getByLabelText(LABEL)).toBeDisabled();
  expect(within(card).getByText("Enter medical expenses in Health first")).toBeInTheDocument();
});

test("the link goes to the tab where medical expenses are entered", () => {
  const card = open("6000", [hsa("a", "First HSA")]);
  fireEvent.click(within(card).getByRole("button", { name: "Health tab" }));
  expect(screen.getByRole("tab", { name: /^Health and cliffs/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("a saved value comes back when the plan is opened again", () => {
  const card = open("6000", [hsa("a", "First HSA", "2500")]);
  expect(within(card).getByLabelText(LABEL)).toHaveValue(2500);
  expect(
    within(card).getByText("Leave $3,500 invested, pay medical from income"),
  ).toBeInTheDocument();
});

// --- the figure is the one the engine charges: by-person entries when anyone has one -------------

function openWithCosts(medical: string, working: [string, string | null][]) {
  latest = null;
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness
        initial={{
          ...SAMPLE,
          accounts: [hsa("a", "First HSA")],
          spending: { ...SAMPLE.spending, medical_annual: medical },
          health: {
            coverage: [],
            prior_magi: {},
            near_cliff_margin: "5000",
            costs: working.map(([person, v]) => ({ person, working: { out_of_pocket_annual: v } })),
          },
        }}
      />
    </QueryClientProvider>,
  );
  openTab("Accounts and 401(k)s");
  openDrawer("First HSA");
  return screen.getByRole("group", { name: /^First HSA/ });
}

test("by-person mode: the cap is the sum of the while-working entries", () => {
  const card = openWithCosts("0", [
    ["taxpayer", "1500"],
    ["spouse", "500"],
  ]);
  expect(within(card).getByLabelText(LABEL)).toHaveAttribute("max", "2000");
  expect(within(card).getByText(/Medical expenses entered: \$2,000 a year/)).toBeInTheDocument();
});

test("both present: the household figure is not added to the entries", () => {
  const card = openWithCosts("6000", [["taxpayer", "1500"]]);
  expect(within(card).getByLabelText(LABEL)).toHaveAttribute("max", "1500");
  expect(within(card).getByText(/Medical expenses entered: \$1,500 a year/)).toBeInTheDocument();
});

test("a blank while-working entry leaves the household figure in force", () => {
  const card = openWithCosts("6000", [["taxpayer", null]]);
  expect(within(card).getByLabelText(LABEL)).toHaveAttribute("max", "6000");
});

test("by-person amounts over the cap are an inline error and are not sent", () => {
  const card = openWithCosts("6000", [["taxpayer", "1500"]]);
  const input = within(card).getByLabelText(LABEL);
  fireEvent.change(input, { target: { value: "1501" } });
  fireEvent.blur(input);
  expect(latest).toBeNull();
  expect(card.querySelector(".field-error")).not.toBeNull();
});
