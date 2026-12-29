// UX I-S7: spending moved from the Budget and Market bar to its own Spending tab. The move must not
// change any saved data: rendering writes nothing, an edit changes only the field edited, the
// essentials strategy starts as the same 70/30 split, and the leftover sentence links to Accounts.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import ProjectionPage from "./ProjectionPage";
import ScenarioForm from "./ScenarioForm";
import SpendingTab, { withStrategy } from "./SpendingTab";
import { SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding, openTab } from "./testServer";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

const SAVED: Scenario = {
  ...SAMPLE,
  spending: {
    ...SAMPLE.spending,
    one_off: [{ label: "Roof", year: 2028, amount: "12000" }],
  },
} as Scenario;

let calls: Scenario[] = [];

function wrap(node: React.ReactNode) {
  fakeServer();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function FormHarness({ initial = SAVED }: { initial?: Scenario }) {
  const [s, setS] = useState(initial);
  return (
    <ScenarioForm
      scenario={s}
      onChange={(next) => {
        calls.push(next);
        setS(next);
      }}
    />
  );
}

function TabHarness({
  initial = SAVED,
  onAccounts,
}: {
  initial?: Scenario;
  onAccounts?: () => void;
}) {
  const [s, setS] = useState(initial);
  return (
    <SpendingTab
      scenario={s}
      onChange={(next) => {
        calls.push(next);
        setS(next);
      }}
      onOpenAccounts={onAccounts}
    />
  );
}

beforeEach(() => {
  calls = [];
});

test("rendering the Spending tab for a saved scenario calls onChange never", () => {
  const onChange = vi.fn();
  wrap(<SpendingTab scenario={SAVED} onChange={onChange} />);
  expect(screen.getByLabelText("Yearly spending (today's $)")).toHaveValue(105000);
  expect(screen.getByText("Roof")).toBeInTheDocument();
  expect(onChange).not.toHaveBeenCalled();
});

test("opening the Spending tab on the plan form and on the plan page writes nothing", async () => {
  const form = wrap(<FormHarness />);
  openTab("Spending");
  expect(screen.getByLabelText("Yearly spending (today's $)")).toBeVisible();
  expect(calls).toEqual([]);
  form.unmount();

  const server = fakeServer();
  server.addPlan("Saved plan", SAVED);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Spending");
  expect(screen.getByLabelText("Yearly spending (today's $)")).toHaveValue(105000);
  await new Promise((r) => setTimeout(r, 700)); // past the autosave debounce
  const writes = server.fetchMock.mock.calls.filter(
    ([u, init]) =>
      /\/draft$/.test(String(u)) && (init as RequestInit | undefined)?.method === "PUT",
  );
  expect(writes).toHaveLength(0);
  expect(server.plans.get(1)!.detail.draft).toBeNull();
});

test("editing the yearly amount changes only spending.annual", () => {
  wrap(<FormHarness />);
  openTab("Spending");
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "90000" },
  });
  expect(calls).toHaveLength(1);
  const next = calls[0];
  expect(Number(next.spending.annual)).toBe(90000);
  expect({ ...next, spending: { ...next.spending, annual: SAVED.spending.annual } }).toEqual(SAVED);
});

test("choosing essentials vs discretionary gives the same 70/30 split as before", () => {
  wrap(<TabHarness initial={SAMPLE} />);
  const group = screen.getByRole("group", { name: "Spending strategy" });
  fireEvent.change(within(group).getByLabelText("Strategy"), { target: { value: "essentials" } });
  expect(screen.getByLabelText("Essentials (today's $)")).toHaveValue(73500);
  expect(screen.getByLabelText("Discretionary (today's $)")).toHaveValue(31500);
  expect(screen.getByText("Starts as a 70/30 split of your annual spending")).toBeInTheDocument();
  const next = calls.at(-1)!;
  expect(next.spending.strategy).toMatchObject({
    kind: "essentials",
    essentials: "73500",
    discretionary: "31500",
  });
  expect(next.spending).toEqual(withStrategy(SAMPLE, { kind: "essentials" }));
  // Only the strategy changed.
  expect({ ...next, spending: { ...next.spending, strategy: SAMPLE.spending.strategy } }).toEqual(
    SAMPLE,
  );
});

test("withStrategy rounds to whole dollars and keeps amounts already entered", () => {
  const odd = { ...SAMPLE, spending: { ...SAMPLE.spending, annual: "100001.00" } };
  const split = withStrategy(odd, { kind: "essentials" }).strategy!;
  expect([split.essentials, split.discretionary]).toEqual(["70001", "30000"]);
  const kept = withStrategy(SAMPLE, {
    kind: "essentials",
    essentials: "50000",
    discretionary: "20000",
  }).strategy!;
  expect([kept.essentials, kept.discretionary]).toEqual(["50000", "20000"]);
});

test("the leftover sentence's link opens the accounts tab", () => {
  wrap(<FormHarness />);
  openTab("Spending");
  const sentence = screen.getByTestId("leftover-rule");
  expect(sentence).toHaveTextContent(/money left after tax, saving and spending is spent/);
  fireEvent.click(
    within(sentence).getByRole("button", {
      name: "To invest more, add a yearly contribution on an account",
    }),
  );
  expect(screen.getByRole("tab", { name: "Savings and accounts" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByRole("tab", { name: "Spending" })).toHaveAttribute("aria-selected", "false");
  expect(calls).toEqual([]);
});

test("the link calls onOpenAccounts when the tab is used alone", () => {
  const onAccounts = vi.fn();
  wrap(<TabHarness onAccounts={onAccounts} />);
  fireEvent.click(screen.getByRole("button", { name: /add a yearly contribution on an account/ }));
  expect(onAccounts).toHaveBeenCalledTimes(1);
  expect(calls).toEqual([]);
});

test("the page's Spending edit still persists as a draft with only that field changed", async () => {
  const server = fakeServer();
  server.addPlan("Saved plan", SAVED);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Spending");
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "88000" },
  });
  await waitFor(() => expect(server.plans.get(1)!.detail.draft).not.toBeNull(), { timeout: 3000 });
  const draft = server.plans.get(1)!.detail.draft!.scenario;
  expect(Number(draft.spending.annual)).toBe(88000);
  expect({ ...draft, spending: { ...draft.spending, annual: SAVED.spending.annual } }).toEqual(
    SAVED,
  );
});
