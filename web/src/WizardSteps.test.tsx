import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import Wizard from "./Wizard";
import { SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";
import { DRAFT_KEY } from "./wizardDraft";

// Synthetic scenarios only.
beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

const stored = () => JSON.parse(window.sessionStorage.getItem(DRAFT_KEY)!) as Scenario;

async function openStep(title: string) {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Wizard onCancel={vi.fn()} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "About you" });
  const order = [
    "About you",
    "Your savings",
    "Income and Social Security",
    "Your spending",
    "Markets",
  ];
  for (let i = 0; i < order.indexOf(title); i++)
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
}

test("About you: name, filing status, taxpayer fields and who is in the plan update the draft", async () => {
  await openStep("About you");
  fireEvent.change(screen.getByLabelText("Plan name"), { target: { value: "Ours" } });
  fireEvent.change(screen.getByLabelText(/^Date of birth/), { target: { value: "1975-01-02" } });
  fireEvent.change(screen.getByLabelText("Plan until age"), { target: { value: "90" } });
  await waitFor(() => expect(stored().name).toBe("Ours"));
  expect(stored().taxpayer.birth_date).toBe("1975-01-02");
  expect(stored().taxpayer.life_expectancy).toBe(90);
  expect(screen.queryByLabelText("… or age at death")).not.toBeInTheDocument(); // basic fields only

  expect(stored().spouse).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Me and my spouse/partner" }));
  await waitFor(() => expect(stored().spouse).not.toBeNull());
  expect(stored().filing_status).toBe("mfj");
  expect(screen.getByRole("group", { name: "Your spouse or partner" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("radio", { name: "Just me" }));
  await waitFor(() => expect(stored().spouse).toBeNull());
  expect(stored().filing_status).toBe("single");
});

test("Accounts: Add account opens the drawer and the account lands in the draft", async () => {
  await openStep("Your savings");
  expect(screen.getByText(/No accounts yet/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Add account"), { target: { value: "cash" } });
  const drawer = screen.getByRole("dialog", { name: "New account" });
  fireEvent.change(within(drawer).getByLabelText("Balance"), { target: { value: "25000" } });
  fireEvent.click(within(drawer).getByRole("button", { name: "Add account" }));
  await waitFor(() => expect(stored().accounts).toHaveLength(1));
  expect(stored().accounts[0].account.name).toBe("Cash 1");
  expect(stored().accounts[0].account).toMatchObject({ kind: "cash", balance: "25000" });
  expect(screen.getByText("How this works")).toBeInTheDocument();
});

test("Income: wages and Social Security; the strategy switches are not asked here", async () => {
  await openStep("Income and Social Security");
  fireEvent.change(screen.getByLabelText("Annual wages (today's $)"), {
    target: { value: "90000" },
  });
  fireEvent.change(screen.getByLabelText("Social Security PIA, monthly (today's $)"), {
    target: { value: "2500" },
  });
  fireEvent.change(screen.getByLabelText("Claim age (years)"), { target: { value: "70" } });
  await waitFor(() => expect(stored().taxpayer.wages).toBe("90000"));
  expect(stored().taxpayer.social_security).toMatchObject({
    pia_monthly: "2500",
    claim_age_years: 70,
  });
  expect(screen.queryByLabelText(/Never claim Social Security/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Claim as early as possible/)).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText("A state that still taxes you after you leave"),
  ).not.toBeInTheDocument();
});

test("Spending: annual amount, inflation switch and one-off items", async () => {
  await openStep("Your spending");
  fireEvent.change(screen.getByLabelText("Annual spending (today's $)"), {
    target: { value: "60000" },
  });
  fireEvent.click(screen.getByLabelText("Rise with inflation"));
  fireEvent.click(screen.getByRole("button", { name: "Add item" }));
  const draft = screen.getByRole("dialog", { name: "New item" });
  fireEvent.change(within(draft).getByLabelText("Amount of item 1"), { target: { value: "8000" } });
  fireEvent.click(within(draft).getByRole("button", { name: "Add item" }));
  await waitFor(() => expect(stored().spending.one_off).toHaveLength(1));
  expect(stored().spending.annual).toBe("60000");
  expect(stored().spending.indexed).toBe(!SAMPLE.spending.indexed);
});

test("Spending: household out-of-pocket by default, premiums folded away until wanted", async () => {
  await openStep("Your spending");
  expect(screen.getByRole("radio", { name: "One amount for the household" })).toBeChecked();
  fireEvent.change(screen.getByLabelText("Household out-of-pocket medical per year (today's $)"), {
    target: { value: "4000" },
  });
  await waitFor(() => expect(stored().spending.medical_annual).toBe("4000"));
  // No by-person grid until the user chooses it.
  expect(screen.queryByLabelText(/out-of-pocket per year/)).toBeNull();
  const fold = screen
    .getByText("Premiums the planner does not calculate (optional)")
    .closest("details");
  expect(fold).not.toBeNull();
  expect(fold!.open).toBe(false);
});

test("Assumptions: defaults come from the sample and can be changed; typical values are hinted", async () => {
  await openStep("Markets");
  fireEvent.click(screen.getByRole("radio", { name: "My own numbers" }));
  expect(screen.getByLabelText("Inflation (%)")).toHaveValue(2.5);
  expect(screen.getByLabelText("Stocks return (%)")).toHaveValue(6);
  // The typical-values hint moved to the "Middle of the road" line and the assumptions note.
  expect(screen.getByText(/inflation 2\.5% · stocks 6%/)).toBeInTheDocument();
  expect(screen.getByText(/these are assumptions, not forecasts/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Stocks return (%)"), { target: { value: "7" } });
  await waitFor(() => expect(stored().assumptions.returns.stocks).toBe("0.07"));
  expect(stored().assumptions.returns.bonds).toBe(SAMPLE.assumptions.returns.bonds);
});

test("Assumptions: Health inflation is blank (same as Inflation), stores a decimal, and blank clears it", async () => {
  await openStep("Markets");
  fireEvent.click(screen.getByRole("radio", { name: "My own numbers" }));
  const box = screen.getByLabelText("Health inflation (%)");
  expect(box).toHaveValue(null);
  expect(box).toHaveAttribute("placeholder", "same as Inflation");
  expect(stored().assumptions.health_inflation ?? null).toBeNull();
  fireEvent.change(box, { target: { value: "5" } });
  await waitFor(() => expect(stored().assumptions.health_inflation).toBe("0.05"));
  expect(stored().assumptions.inflation).toBe(SAMPLE.assumptions.inflation);
  fireEvent.change(box, { target: { value: "" } });
  await waitFor(() => expect(stored().assumptions.health_inflation).toBeNull());
});
