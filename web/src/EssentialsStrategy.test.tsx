import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import ProjectionPage from "./ProjectionPage";
import { SAMPLE } from "./testFixtures";
import { fakeServer } from "./testServer";

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/#/plans/1");
});
afterEach(() => vi.restoreAllMocks());

function openPage(scenario: Scenario = SAMPLE) {
  const server = fakeServer();
  server.addPlan("Synthetic plan", scenario);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProjectionPage planId={1} />
    </QueryClientProvider>,
  );
  return server;
}

const projectionBodies = (server: ReturnType<typeof fakeServer>) =>
  server.fetchMock.mock.calls
    .filter(([u]) => String(u) === "/api/projection/run")
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Scenario);

/** The spending strategy is edited in the Budget and Market panel, collapsed by default. */
async function expandBudgetMarket() {
  const toggle = await screen.findByRole("button", { name: "Budget and Market" });
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
}

const pick = () =>
  within(screen.getByRole("group", { name: "Spending strategy" })).getByLabelText("Strategy");

test("choosing essentials vs discretionary prefills a 70/30 split and the run carries it", async () => {
  const server = openPage();
  await expandBudgetMarket();
  fireEvent.change(pick(), { target: { value: "essentials" } });
  expect(screen.getByLabelText("Essentials (today's $)")).toHaveValue(73500);
  expect(screen.getByLabelText("Discretionary (today's $)")).toHaveValue(31500);
  expect(screen.getByText("Starts as a 70/30 split of your annual spending")).toBeInTheDocument();
  await waitFor(() => expect(projectionBodies(server)).toHaveLength(1), { timeout: 3000 });
  const strategy = projectionBodies(server)[0].spending.strategy!;
  expect(strategy.kind).toBe("essentials");
  expect(strategy.essentials).toBe("73500");
  expect(strategy.discretionary).toBe("31500");
  expect(screen.queryByRole("alert", { name: /essential/i })).toBeNull();
});

test("the split rounds to whole dollars and sums to the annual amount", async () => {
  openPage({ ...SAMPLE, spending: { ...SAMPLE.spending, annual: "100001.00" } });
  await expandBudgetMarket();
  fireEvent.change(pick(), { target: { value: "essentials" } });
  expect(screen.getByLabelText("Essentials (today's $)")).toHaveValue(70001);
  expect(screen.getByLabelText("Discretionary (today's $)")).toHaveValue(30000);
});

test("existing non-zero essentials and discretionary amounts are kept", async () => {
  openPage({
    ...SAMPLE,
    spending: {
      ...SAMPLE.spending,
      strategy: { kind: "fixed", essentials: "50000", discretionary: "20000" },
    } as Scenario["spending"],
  });
  await expandBudgetMarket();
  fireEvent.change(pick(), { target: { value: "essentials" } });
  expect(screen.getByLabelText("Essentials (today's $)")).toHaveValue(50000);
  expect(screen.getByLabelText("Discretionary (today's $)")).toHaveValue(20000);
});

test("zero essentials and discretionary show an inline error and do not run", async () => {
  const server = openPage();
  await expandBudgetMarket();
  fireEvent.change(pick(), { target: { value: "essentials" } });
  fireEvent.change(screen.getByLabelText("Essentials (today's $)"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Discretionary (today's $)"), { target: { value: "0" } });
  const alert = await screen.findByRole("alert", { name: "Essentials vs discretionary" });
  expect(within(alert).getByText(/Enter essential and discretionary spending/)).toBeVisible();
  await new Promise((r) => setTimeout(r, 1000));
  expect(projectionBodies(server)).toHaveLength(0);
  // Fixing one of the amounts clears the error and runs.
  fireEvent.change(screen.getByLabelText("Essentials (today's $)"), { target: { value: "60000" } });
  expect(screen.queryByRole("alert", { name: "Essentials vs discretionary" })).toBeNull();
  await waitFor(() => expect(projectionBodies(server)).toHaveLength(1), { timeout: 3000 });
});
