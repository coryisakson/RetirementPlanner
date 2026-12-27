import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { ProjectionResult, Scenario } from "./api";
import { RESULT, SAMPLE } from "./testFixtures";
import BudgetMarketBar, { isPopulated, budgetMarketSummary } from "./BudgetMarketBar";

beforeEach(() => window.localStorage.clear());

const withHeirs = (n: string): ProjectionResult => ({
  ...RESULT,
  summary: { ...RESULT.summary, net_to_heirs: n, net_to_heirs_real: n },
});

/** The panel next to a scenario state, as the plan editor wires it. */
function Harness({
  initial = SAMPLE,
  result = null,
  savedResult = null,
  onInvalid,
  openSignal,
}: {
  initial?: Scenario;
  result?: ProjectionResult | null;
  savedResult?: ProjectionResult | null;
  onInvalid?: (n: number) => void;
  openSignal?: number;
}) {
  const [scenario, setScenario] = useState(initial);
  return (
    <>
      <BudgetMarketBar
        planId={1}
        scenario={scenario}
        onChange={setScenario}
        saved={initial}
        result={result}
        savedResult={savedResult}
        real={false}
        onInvalid={onInvalid}
        openSignal={openSignal}
      />
      <output data-testid="annual">{scenario.spending.annual}</output>
      <output data-testid="stocks">{scenario.assumptions.returns.stocks}</output>
      <output data-testid="inflation">{scenario.assumptions.inflation}</output>
    </>
  );
}

const EMPTY: Scenario = {
  ...SAMPLE,
  spending: { annual: "0", indexed: true, one_off: [] },
};

test("collapsed with a one-line summary when the plan is populated", () => {
  render(<Harness />);
  const toggle = screen.getByRole("button", { name: /Budget and Market/ });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByTestId("budget-market-summary")).toHaveTextContent(
    "Spend $105,000/yr, rises with inflation · Stocks 6.0%, Bonds 3.5%, Cash 2.0%, Real estate 4.0% · Inflation 2.5%",
  );
  expect(screen.getByRole("region", { name: "Budget and Market" })).toBeVisible();
});

test("collapsed by default, even for an empty plan, and the choice is remembered", () => {
  expect(isPopulated(SAMPLE)).toBe(true);
  expect(isPopulated(EMPTY)).toBe(false);
  const { unmount } = render(<Harness initial={EMPTY} />);
  const toggle = screen.getByRole("button", { name: /Budget and Market/ });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  expect(window.localStorage.getItem("rp.budgetMarketOpen.1")).toBe("1");
  unmount();
  render(<Harness initial={EMPTY} />);
  expect(screen.getByRole("button", { name: /Budget and Market/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

test("a state remembered under the old What-if key still applies", () => {
  window.localStorage.setItem("rp.whatIfOpen.1", "1");
  render(<Harness initial={SAMPLE} />);
  expect(screen.getByRole("button", { name: /Budget and Market/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

test("summary says flat spending when it does not rise with inflation", () => {
  const flat = { ...SAMPLE, spending: { ...SAMPLE.spending, indexed: false } };
  expect(budgetMarketSummary(flat)).toContain("stays flat");
});

test("the fields stay mounted while collapsed and edit the scenario when expanded", () => {
  render(<Harness />);
  expect(screen.getByLabelText("Yearly spending (today's $)")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Budget and Market/ }));
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "90000" },
  });
  expect(screen.getByTestId("annual")).toHaveTextContent("90000");
  fireEvent.change(screen.getByLabelText("Stocks yearly return (%)"), { target: { value: "5" } });
  expect(screen.getByTestId("stocks")).toHaveTextContent("0.05");
  fireEvent.click(screen.getByLabelText("Rises with inflation"));
  fireEvent.click(screen.getByRole("button", { name: /Budget and Market/ }));
  expect(screen.getByTestId("budget-market-summary")).toHaveTextContent(
    "Spend $90,000/yr, stays flat · Stocks 5.0%",
  );
});

test("nudge buttons change spending, returns and inflation", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: /Budget and Market/ }));
  fireEvent.click(screen.getByRole("button", { name: "Spending -10%" }));
  expect(screen.getByTestId("annual")).toHaveTextContent("94500");
  fireEvent.click(screen.getByRole("button", { name: "Spending +10%" }));
  expect(screen.getByTestId("annual")).toHaveTextContent("103950");
  fireEvent.click(screen.getByRole("button", { name: "Returns -1 pt" }));
  expect(screen.getByTestId("stocks")).toHaveTextContent("0.05");
  fireEvent.click(screen.getByRole("button", { name: "Returns +1 pt" }));
  fireEvent.click(screen.getByRole("button", { name: "Returns +1 pt" }));
  expect(screen.getByTestId("stocks")).toHaveTextContent("0.07");
  fireEvent.click(screen.getByRole("button", { name: "Inflation +0.5 pt" }));
  expect(screen.getByTestId("inflation")).toHaveTextContent("0.03");
  fireEvent.click(screen.getByRole("button", { name: "Inflation -0.5 pt" }));
  fireEvent.click(screen.getByRole("button", { name: "Inflation -0.5 pt" }));
  expect(screen.getByTestId("inflation")).toHaveTextContent("0.02");
});

test("Reset to saved appears only when changed and restores the saved values", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: /Budget and Market/ }));
  expect(screen.queryByRole("button", { name: "Reset to saved" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Spending -10%" }));
  fireEvent.click(screen.getByRole("button", { name: "Returns +1 pt" }));
  fireEvent.click(screen.getByRole("button", { name: "Reset to saved" }));
  expect(screen.getByTestId("annual")).toHaveTextContent("105000.00");
  expect(screen.getByTestId("stocks")).toHaveTextContent("0.06");
  expect(screen.queryByRole("button", { name: "Reset to saved" })).toBeNull();
});

test("shows the net-to-heirs change against the saved version", () => {
  render(<Harness result={withHeirs("512340")} savedResult={withHeirs("500000")} />);
  fireEvent.click(screen.getByRole("button", { name: /Budget and Market/ }));
  expect(screen.getByTestId("budget-market-delta")).toHaveTextContent(
    "Net to heirs +$12,340 vs saved",
  );
});

const WITH_ROOF = {
  ...SAMPLE,
  spending: {
    ...SAMPLE.spending,
    one_off: [{ label: "Roof", year: 2028, amount: "12000" }],
  },
} as Scenario;

test("the one-off list lives in the panel, and the strategy is named", () => {
  render(<Harness initial={WITH_ROOF} />);
  fireEvent.click(screen.getByRole("button", { name: /Budget and Market/ }));
  const region = screen.getByRole("region", { name: "Budget and Market" });
  expect(within(region).getByText("Roof")).toBeInTheDocument();
  expect(within(region).getByText(/1 item, \$12,000 in total/)).toBeInTheDocument();
  fireEvent.click(within(region).getByRole("button", { name: "Add item" }));
  expect(within(region).getByLabelText("Amount of item 2")).toBeInTheDocument();
  const strategy = within(region).getByRole("group", { name: "Spending strategy" });
  expect(within(strategy).getByLabelText("Strategy")).toHaveDisplayValue(
    "Fixed (the plan's spending, indexed)",
  );
});

test("the collapsed summary mentions the one-offs when there are any", () => {
  expect(budgetMarketSummary(SAMPLE)).not.toContain("one-off");
  expect(budgetMarketSummary(WITH_ROOF)).toContain("1 one-off, $12,000 total");
  const two = {
    ...WITH_ROOF,
    spending: {
      ...WITH_ROOF.spending,
      one_off: [
        { label: "Roof", year: 2028, amount: "12000" },
        { label: "Car", year: 2030, amount: "33000" },
      ],
    },
  } as Scenario;
  expect(budgetMarketSummary(two)).toContain("2 one-offs, $45,000 total");
});

test("both explainers are in the panel", () => {
  render(<Harness />);
  const region = screen.getByRole("region", { name: "Budget and Market" });
  expect(region.querySelectorAll("details.explainer")).toHaveLength(2);
});

test("opens itself and reports the count when a field is invalid", () => {
  const onInvalid = vi.fn();
  const bad = { ...SAMPLE, spending: { ...SAMPLE.spending, annual: "-5" } } as Scenario;
  render(<Harness initial={bad} onInvalid={onInvalid} />);
  expect(screen.getByRole("button", { name: /Budget and Market/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(onInvalid).toHaveBeenLastCalledWith(1);
});

test("an open signal expands a collapsed panel", () => {
  const { rerender } = render(<Harness openSignal={0} />);
  expect(screen.getByRole("button", { name: /Budget and Market/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  rerender(<Harness openSignal={1} />);
  expect(screen.getByRole("button", { name: /Budget and Market/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

test("health inflation can be set, shows in the summary, and resets to the saved blank", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: /Budget and Market/ }));
  const box = screen.getByLabelText(/^Health inflation rate/, {
    selector: "input",
  }) as HTMLInputElement;
  expect(box.value).toBe("");
  fireEvent.change(box, { target: { value: "5" } });
  expect(box.value).toBe("5");
  expect(
    budgetMarketSummary({
      ...SAMPLE,
      assumptions: { ...SAMPLE.assumptions, health_inflation: "0.05" },
    }),
  ).toContain("health 5.0%");
  fireEvent.click(screen.getByRole("button", { name: "Reset to saved" }));
  expect(box.value).toBe("");
});
