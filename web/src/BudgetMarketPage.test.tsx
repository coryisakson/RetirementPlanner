import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProjectionPage, { OUTPUT_TABS } from "./ProjectionPage";
import { INPUT_TABS } from "./ScenarioForm";
import { SAMPLE } from "./testFixtures";
import { fakeServer, openResultsTab, openTab } from "./testServer";

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/#/plans/1");
});
afterEach(() => vi.restoreAllMocks());

function openPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
}

const panel = () => screen.getByRole("region", { name: "Assumptions" });
const toggle = () => within(panel()).getByRole("button", { name: /Assumptions/ });
const spendingField = () => screen.getByLabelText("Yearly spending (today's $)");

test("the panel sits under the strategy bar on every output and input tab", async () => {
  fakeServer().addPlan("Synthetic plan");
  openPage();
  await screen.findByRole("region", { name: "Strategy bar" });
  const bar = screen.getByRole("region", { name: "Strategy bar" });
  expect(bar.compareDocumentPosition(panel()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  for (const t of OUTPUT_TABS) {
    openResultsTab(t.label);
    expect(panel(), t.label).toBeVisible();
  }
  for (const t of INPUT_TABS) {
    openTab(t.label);
    expect(panel(), t.label).toBeVisible();
  }
});

test("collapsed with a summary for a populated plan; assumptions are in the panel, spending is its own tab", async () => {
  fakeServer().addPlan("Synthetic plan");
  openPage();
  await screen.findByRole("region", { name: "Strategy bar" });
  expect(toggle()).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByTestId("budget-market-summary")).toHaveTextContent(
    "Inflation 2.5% · Stocks 6.0%, Bonds 3.5%, Cash 2.0%, Real estate 4.0%",
  );

  expect(screen.getByRole("tab", { name: "Spending" })).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: /^Assumptions/ })).toBeNull();

  // Assumptions are edited in the panel; spending and one-off items are not there.
  fireEvent.click(toggle());
  expect(within(panel()).queryByLabelText("Yearly spending (today's $)")).toBeNull();
  expect(within(panel()).queryByRole("group", { name: "One-time spending items" })).toBeNull();
  fireEvent.change(within(panel()).getByLabelText("Inflation rate (%)"), {
    target: { value: "3" },
  });
  expect(within(panel()).getByLabelText("Inflation rate (%)")).toHaveValue(3);
  fireEvent.click(toggle());
  expect(screen.getByTestId("budget-market-summary")).toHaveTextContent(
    "Inflation 3.0% · Stocks 6.0%, Bonds 3.5%, Cash 2.0%, Real estate 4.0%",
  );

  // Spending and one-off items are edited in the Spending tab.
  openTab("Spending");
  expect(screen.getByRole("group", { name: "One-time spending items" })).toBeVisible();
  fireEvent.change(spendingField(), { target: { value: "88000" } });
  expect(spendingField()).toHaveValue(88000);
});

test("an empty plan starts with the panel collapsed to its summary row", async () => {
  fakeServer().addPlan("Empty plan", {
    ...SAMPLE,
    spending: { annual: "0", indexed: true, one_off: [] },
  });
  openPage();
  await screen.findByRole("region", { name: "Strategy bar" });
  expect(toggle()).toHaveAttribute("aria-expanded", "false");
});

test("an edit reruns the projection live and Reset to saved restores the saved version", async () => {
  const server = fakeServer();
  server.addPlan("Synthetic plan");
  openPage();
  await screen.findByRole("region", { name: "Strategy bar" });
  const runs = () =>
    server.fetchMock.mock.calls.filter(([u]) =>
      /\/api\/(projection|plans\/1\/versions\/1\/run)/.test(String(u)),
    );
  await waitFor(() => expect(runs().length).toBeGreaterThan(0));
  const before = runs().length;
  fireEvent.click(toggle());
  fireEvent.click(within(panel()).getByRole("button", { name: "Spending 10% lower" }));
  await waitFor(() => expect(runs().length).toBeGreaterThan(before));
  openTab("Spending");
  expect(spendingField()).toHaveValue(94500);
  fireEvent.click(within(panel()).getByRole("button", { name: "Reset to saved" }));
  expect(spendingField()).toHaveValue(105000);
  expect(within(panel()).queryByRole("button", { name: "Reset to saved" })).toBeNull();
});

test("both bars share one assumption-bar style: single-line summary with a title and a chevron toggle", async () => {
  fakeServer().addPlan("Synthetic plan");
  openPage();
  await screen.findByRole("region", { name: "Strategy bar" });
  const bars = [screen.getByRole("region", { name: "Strategy bar" }), panel()];
  for (const bar of bars) {
    expect(bar).toHaveClass("assumption-bar");
    const summary = bar.querySelector(".assumption-bar-summary");
    expect(summary).not.toBeNull();
    expect(summary).toHaveAttribute("title", summary?.textContent ?? "");
    expect(summary?.textContent).not.toBe("");
    const toggles = bar.querySelectorAll("button.assumption-bar-toggle");
    // One disclosure control per bar, a chevron.
    expect(toggles).toHaveLength(1);
    expect(toggles[0]).toHaveAttribute("aria-expanded", "false");
    expect(toggles[0]).toHaveTextContent("▾");
  }
});
