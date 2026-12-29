// Results-pages review slice P-S5: inputs move out of results pages. The spending strategy is
// edited in the Spending tab only (not the Active strategy bar, not Monte Carlo); the near-cliff
// warning margin is edited on the Health tab only (the Taxes and cliffs tab shows it).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Scenario } from "./api";
import BudgetMarketBar from "./BudgetMarketBar";
import ProjectionPage from "./ProjectionPage";
import SpendingTab from "./SpendingTab";
import { SAMPLE } from "./testFixtures";
import { expandStrategyBar, fakeServer, legacyLanding, openTab } from "./testServer";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function Bar({ initial }: { initial: Scenario }) {
  const [scenario, setScenario] = useState(initial);
  return (
    <>
      <BudgetMarketBar
        planId={1}
        scenario={scenario}
        onChange={setScenario}
        saved={initial}
        result={null}
        savedResult={null}
        real={false}
      />
      <SpendingTab scenario={scenario} onChange={setScenario} />
      <output data-testid="strategy">{JSON.stringify(scenario.spending.strategy ?? null)}</output>
    </>
  );
}

const openBar = () => fireEvent.click(screen.getByRole("button", { name: "Assumptions" }));

test("the Active strategy bar no longer edits the spending strategy", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  wrap(<ProjectionPage planId={1} />);
  await expandStrategyBar();
  const bar = screen.getByRole("region", { name: "Strategy bar" });
  expect(within(bar).queryByLabelText("Spending strategy")).toBeNull();
  expect(within(bar).getByLabelText("Withdrawal policy")).toBeInTheDocument();
  // The summary still names it: it is part of the option a pin records.
  expect(within(bar).getByTestId("active-strategy")).toHaveTextContent(/^Fixed · /);
});

test("the Spending tab edits the strategy and its parameters, and the bar's Reset restores them", () => {
  render(<Bar initial={SAMPLE} />);
  openBar();
  const group = screen.getByRole("group", { name: "Spending strategy" });
  fireEvent.change(within(group).getByLabelText("Strategy"), { target: { value: "guardrails" } });
  fireEvent.change(within(group).getByLabelText("First-year rate (%)"), {
    target: { value: "4.5" },
  });
  expect(JSON.parse(screen.getByTestId("strategy").textContent!)).toEqual({
    ...SAMPLE.spending.strategy,
    kind: "guardrails",
    rate: "0.045",
  });
  fireEvent.click(screen.getByRole("button", { name: "Reset to saved" }));
  expect(JSON.parse(screen.getByTestId("strategy").textContent!)).toEqual(
    SAMPLE.spending.strategy ?? null,
  );
});

test("a stored essentials strategy with both amounts at 0 is flagged while the panel is closed", () => {
  const zero = {
    ...SAMPLE,
    spending: {
      ...SAMPLE.spending,
      strategy: { kind: "essentials", essentials: "0", discretionary: "0" },
    },
  } as Scenario;
  render(<Bar initial={zero} />);
  expect(screen.getByRole("button", { name: "Assumptions" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(screen.getByRole("alert", { name: "Essentials vs discretionary" })).toBeVisible();
});

test("the Health tab holds the near-cliff margin, with help; Cliffs only shows it", async () => {
  fakeServer().addPlan("Our plan", SAMPLE);
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario" });
  openTab("Health");
  const panel = document.getElementById("input-panel-health")!;
  expect(within(panel).getByLabelText(/Near-cliff warning margin/)).toHaveValue(5000);
  expect(
    within(panel).getByRole("button", {
      name: "Help: Near-cliff warning margin ($ of income below a line)",
      hidden: true,
    }),
  ).toBeInTheDocument();
  openTab("Taxes and cliffs");
  const margin = await screen.findByTestId("near-cliff-margin");
  expect(margin).toHaveTextContent("Warning margin: $5,000 of income below a line");
  expect(within(margin).queryByRole("spinbutton")).toBeNull();
});
