import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SimulationRequest } from "./api";
import ProjectionPage from "./ProjectionPage";
import { fakeServer, legacyLanding, openTab, showHelp } from "./testServer";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

test("monte carlo: strategy and model are plan inputs; a saved version runs and shows results", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Market risk");
  const panel = await screen.findByRole("region", { name: "Monte Carlo" });
  expect(within(panel).queryByText(/Pick a market model/)).toBeNull();
  expect(await within(panel).findByTestId("mc-defaults")).toHaveTextContent("CC BY-NC-SA 4.0");

  // Editing the strategy and model changes the scenario (unsaved), so running waits for a save.
  // The spending strategy is edited in Budget and Market; this page names it and links there.
  expect(within(panel).queryByRole("group", { name: "Spending strategy" })).toBeNull();
  expect(within(panel).getByTestId("mc-spending-strategy")).toHaveTextContent(
    "Spending strategy: Fixed (the plan's spending, indexed).",
  );
  fireEvent.click(within(panel).getByRole("button", { name: "Change it in Budget and Market" }));
  const budget = screen.getByRole("region", { name: "Budget and Market" });
  expect(screen.getByRole("button", { name: "Budget and Market" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const strategy = within(budget).getByRole("group", { name: "Spending strategy" });
  fireEvent.change(within(strategy).getByLabelText("Strategy"), {
    target: { value: "guardrails" },
  });
  fireEvent.change(within(strategy).getByLabelText(/First-year rate/), {
    target: { value: "4.5" },
  });
  const market = within(panel).getByRole("group", { name: "Market model" });
  fireEvent.change(within(market).getByLabelText("Model"), { target: { value: "lognormal" } });
  fireEvent.change(within(market).getByLabelText("Seed"), { target: { value: "7" } });
  expect(within(panel).getByText(/Save the plan first/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(2));
  const saved = server.plans.get(1)!.scenarios.get(2)!;
  expect(saved.spending.strategy).toMatchObject({ kind: "guardrails", rate: "0.045" });
  expect(saved.market).toMatchObject({ model: "lognormal", seed: 7 });

  // Compare with a second strategy on the same paths.
  const again = await screen.findByRole("region", { name: "Monte Carlo" });
  fireEvent.click(within(again).getByLabelText(/Compare with a second strategy/));
  const b = within(again).getByRole("group", { name: "Second strategy (B)" });
  fireEvent.change(within(b).getByLabelText("Strategy"), { target: { value: "constant_percent" } });
  fireEvent.click(within(again).getByRole("button", { name: "Run Monte Carlo" }));

  const results = await within(again).findByRole("region", { name: "Monte Carlo results" });
  const sent = server.simulationRequests[0] as SimulationRequest;
  expect(sent.compare_strategy).toMatchObject({ kind: "constant_percent" });
  expect(sent.stress).toBe(true);
  expect(within(results).getByTestId("success-rate")).toHaveTextContent("82.5%");
  expect(within(results).getByTestId("mc-run-facts")).toHaveTextContent("seed 1, 2 of 2 paths");
  expect(within(results).getByTestId("mc-dataset")).toHaveTextContent("JST Macrohistory R6");
  expect(within(results).getByRole("figure", { name: "Balance fan chart" })).toBeInTheDocument();
  expect(within(results).getByRole("figure", { name: "Spending fan chart" })).toBeInTheDocument();
  const stress = within(results).getByRole("table", { name: "Stress tests" });
  expect(stress).toHaveTextContent("Crash in years 1-3");
  expect(stress).toHaveTextContent("Short from 2058");
  const bands = within(results).getByRole("table", { name: "Balance fan chart table" });
  expect(within(bands).getByRole("row", { name: /2027/ })).toHaveTextContent("$1,100,000");
  expect(within(results).getByLabelText("Path")).toHaveDisplayValue(/50th percentile ending/);
});

test("monte carlo: the traced path's year table shows entered account names, not ids", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Market risk");
  const panel = await screen.findByRole("region", { name: "Monte Carlo" });
  await within(panel).findByTestId("mc-defaults");
  const market = within(panel).getByRole("group", { name: "Market model" });
  fireEvent.change(within(market).getByLabelText("Model"), { target: { value: "lognormal" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(2));
  const again = await screen.findByRole("region", { name: "Monte Carlo" });
  fireEvent.click(within(again).getByRole("button", { name: "Run Monte Carlo" }));
  const results = await within(again).findByRole("region", { name: "Monte Carlo results" });
  const table = within(results).getByRole("table", { name: /Year-by-year projection/ });
  fireEvent.click(within(table).getAllByRole("button", { name: /math for/ })[0]);
  const detail = table.querySelector("tr[id^=detail-]") as HTMLElement;
  fireEvent.click(within(detail).getByText("End balances"));
  expect(detail).toHaveTextContent("Joint brokerage");
  expect(detail).toHaveTextContent("Savings");
  const names = [...detail.querySelectorAll("tbody th, tbody td:first-child")].map(
    (c) => c.textContent,
  );
  expect(names).not.toContain("brokerage");
  expect(names).not.toContain("cash");
});

test("monte carlo: inputs and headline results have help, and the panel has an explainer", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Market risk");
  const panel = await screen.findByRole("region", { name: "Monte Carlo" });
  expect(within(panel).getByText("How this works")).toBeInTheDocument();
  const market = within(panel).getByRole("group", { name: "Market model" });
  fireEvent.change(within(market).getByLabelText("Model"), { target: { value: "lognormal" } });
  // The "?" is a sibling: the field's own name is unchanged.
  expect(within(market).getByLabelText("Paths")).toBeInTheDocument();
  expect(showHelp(market, "Paths")).toHaveTextContent(/steadier success rate/);
  expect(showHelp(market, "Seed")).toHaveTextContent(/same results every time/);
  expect(await within(panel).findByTestId("mc-defaults")).toBeInTheDocument();
  expect(showHelp(panel, "Volatility")).toHaveTextContent(/standard deviation/i);
});

test("market risk: with no model chosen, one button runs 1,000 random paths without a save", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Market risk");
  const panel = await screen.findByRole("region", { name: "Monte Carlo" });
  // Answer first: what the page tells you, then the one primary action.
  const answer = panel.firstElementChild as HTMLElement;
  expect(answer).toHaveAttribute("role", "status");
  expect(answer).toHaveTextContent(
    "Not run yet: Market risk shows how often your savings last if returns vary.",
  );
  expect(answer).not.toHaveTextContent(/save/i);
  const run = within(panel).getByRole("button", { name: "Run 1,000 random paths" });
  expect(within(panel).queryByRole("button", { name: "Run Monte Carlo" })).toBeNull();
  fireEvent.click(run);
  await within(panel).findByRole("region", { name: "Monte Carlo results" });
  // The run picks the default model itself; the plan's saved inputs are not changed.
  const sent = server.simulationRequests[0] as SimulationRequest;
  expect(sent.market).toMatchObject({ model: "lognormal" });
  expect(server.plans.get(1)!.detail.latest_version).toBe(1);
});

test("market risk: the default means are explained and can be centred on the plan's returns", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Market risk");
  const panel = await screen.findByRole("region", { name: "Monte Carlo" });
  const note = await within(panel).findByTestId("mc-means-note");
  expect(note).toHaveTextContent(
    "Random returns average 11.4% a year for stocks, not your plan's 6.0%.",
  );
  fireEvent.click(within(note).getByRole("button", { name: "Use my plan's averages" }));
  expect(within(panel).getByTestId("mc-means-note")).toHaveTextContent(
    "Random returns centre on your plan's averages: stocks 6.0%, bonds 3.5%, inflation 2.5%.",
  );
  expect(showHelp(panel, "Plan averages")).toHaveTextContent(/volatility/i);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(server.plans.get(1)!.detail.latest_version).toBe(2));
  const saved = server.plans.get(1)!.scenarios.get(2)!;
  expect(saved.market?.model).toBe("lognormal");
  expect(saved.market?.parameters?.mean).toMatchObject({
    stocks: "0.06",
    bonds: "0.035",
    cash: "0.02",
    real_estate: "0.04",
    inflation: "0.025",
    fx: "0",
  });
  // Volatility and correlation stay the dataset's.
  expect(saved.market?.parameters?.vol).toEqual({
    stocks: "0.186",
    bonds: "0.095",
    inflation: "0.036",
    fx: "0.118",
  });

  // Back to the dataset's averages.
  const again = await screen.findByRole("region", { name: "Monte Carlo" });
  const centred = within(again).getByTestId("mc-means-note");
  fireEvent.click(within(centred).getByRole("button", { name: "Use the dataset's averages" }));
  expect(within(again).getByTestId("mc-means-note")).toHaveTextContent(/11\.4%/);
});

test("market risk: history models say they use the dataset's own returns", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Market risk");
  const panel = await screen.findByRole("region", { name: "Monte Carlo" });
  await within(panel).findByTestId("mc-means-note");
  const market = within(panel).getByRole("group", { name: "Market model" });
  fireEvent.change(within(market).getByLabelText("Model"), { target: { value: "bootstrap" } });
  const note = within(panel).getByTestId("mc-means-note");
  expect(note).toHaveTextContent(
    "Shuffled history uses the dataset's own returns (stocks averaged 11.4% a year), not your plan's 6.0%.",
  );
  expect(within(note).queryByRole("button")).toBeNull();
});
