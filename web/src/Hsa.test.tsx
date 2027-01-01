import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { AccountPlan, ProjectionResult, Scenario } from "./api";
import { RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, openDrawer, openTab, renderWithClient } from "./testServer";
import { FormHarness } from "./FormHarness";

const HSA: AccountPlan = {
  account: { kind: "hsa", id: "hsa", name: "Family HSA", owner: "taxpayer", balance: "5000" },
  asset_mix: { stocks: "0.60", bonds: "0.40" },
  contributions: { amount: "6000" },
};

// A run whose trace carries the family limit the engine applied.
const WITH_LIMIT: ProjectionResult = {
  ...RESULT,
  rows: RESULT.rows.map((r) => ({
    ...r,
    trace: [
      ...r.trace,
      {
        step: "contribution_hsa",
        description: "",
        rules: { "contributions.hsa_family": "8750" },
        lines: {},
      },
    ],
  })),
};

let latest: Scenario | null = null;

const Harness = (props: { initial: Scenario; result?: ProjectionResult }) => (
  <FormHarness {...props} onChange={(s) => (latest = s)} />
);

function open(result?: ProjectionResult) {
  latest = null;
  fakeServer();
  renderWithClient(<Harness initial={{ ...SAMPLE, accounts: [HSA] }} result={result} />);
}

test("HSA coverage tier defaults to self-only and persists the choice", () => {
  open();
  openTab("Savings and accounts");
  openDrawer("Family HSA");
  const card = screen.getByRole("group", { name: /^Family HSA/ });
  const tier = within(card).getByLabelText("HSA coverage tier");
  expect(tier).toHaveValue("self_only");
  fireEvent.change(tier, { target: { value: "family" } });
  expect(latest!.accounts[0].contributions).toEqual({ amount: "6000", hsa_coverage: "family" });
});

test("the applicable limit comes from the run's rules, not the UI", () => {
  open(WITH_LIMIT);
  openTab("Savings and accounts");
  openDrawer("Family HSA");
  const card = screen.getByRole("group", { name: /^Family HSA/ });
  // Self-only is selected and the run holds only the family limit: no dollars are invented.
  expect(within(card).queryByText(/Annual limit/)).toBeNull();
  fireEvent.change(within(card).getByLabelText("HSA coverage tier"), {
    target: { value: "family" },
  });
  expect(within(card).getByText(/Annual limit \$8,750 in 2026/)).toBeInTheDocument();
});

test("household out-of-pocket medical input renders at 0 and persists", () => {
  open();
  openTab("Health care");
  const input = screen.getByLabelText("Household out-of-pocket medical per year (today's $)");
  expect(input).toHaveValue(0);
  fireEvent.change(input, { target: { value: "7500" } });
  expect(latest!.spending.medical_annual).toBe("7500");
  expect(latest!.spending.annual).toBe(SAMPLE.spending.annual);
});
