import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { ProjectionResult, Scenario } from "./api";
import { RESULT, SAMPLE } from "./testFixtures";
import WhatIfBar, { isPopulated, whatIfSummary } from "./WhatIfBar";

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
  onOpenInput = () => {},
}: {
  initial?: Scenario;
  result?: ProjectionResult | null;
  savedResult?: ProjectionResult | null;
  onOpenInput?: (id: string) => void;
}) {
  const [scenario, setScenario] = useState(initial);
  return (
    <>
      <WhatIfBar
        planId={1}
        scenario={scenario}
        onChange={setScenario}
        saved={initial}
        result={result}
        savedResult={savedResult}
        real={false}
        onOpenInput={onOpenInput}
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
  const toggle = screen.getByRole("button", { name: /What if: spending and investments/ });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByTestId("what-if-summary")).toHaveTextContent(
    "Spend $105,000/yr, rises with inflation · Stocks 6.0%, Bonds 3.5%, Cash 2.0%, Real estate 4.0% · Inflation 2.5%",
  );
  expect(screen.getByRole("region", { name: "What if: spending and investments" })).toBeVisible();
});

test("expanded for an empty plan, collapsed for a populated one", () => {
  expect(isPopulated(SAMPLE)).toBe(true);
  expect(isPopulated(EMPTY)).toBe(false);
  render(<Harness initial={EMPTY} />);
  expect(screen.getByRole("button", { name: /What if/ })).toHaveAttribute("aria-expanded", "true");
});

test("summary says flat spending when it does not rise with inflation", () => {
  const flat = { ...SAMPLE, spending: { ...SAMPLE.spending, indexed: false } };
  expect(whatIfSummary(flat)).toContain("stays flat");
});

test("the fields stay mounted while collapsed and edit the scenario when expanded", () => {
  render(<Harness />);
  expect(screen.getByLabelText("Yearly spending (today's $)")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /What if/ }));
  fireEvent.change(screen.getByLabelText("Yearly spending (today's $)"), {
    target: { value: "90000" },
  });
  expect(screen.getByTestId("annual")).toHaveTextContent("90000");
  fireEvent.change(screen.getByLabelText("Stocks yearly return (%)"), { target: { value: "5" } });
  expect(screen.getByTestId("stocks")).toHaveTextContent("0.05");
  fireEvent.click(screen.getByLabelText("Rises with inflation"));
  fireEvent.click(screen.getByRole("button", { name: /What if/ }));
  expect(screen.getByTestId("what-if-summary")).toHaveTextContent(
    "Spend $90,000/yr, stays flat · Stocks 5.0%",
  );
});

test("nudge buttons change spending, returns and inflation", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: /What if/ }));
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
  fireEvent.click(screen.getByRole("button", { name: /What if/ }));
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
  fireEvent.click(screen.getByRole("button", { name: /What if/ }));
  expect(screen.getByTestId("what-if-delta")).toHaveTextContent("Net to heirs +$12,340 vs saved");
});

test("links to the one-off items on the Spending tab, and names the spending strategy", () => {
  const open = vi.fn();
  const scenario = {
    ...SAMPLE,
    spending: {
      ...SAMPLE.spending,
      one_off: [{ label: "Roof", year: 2028, amount: "12000" }],
    },
  } as Scenario;
  render(<Harness initial={scenario} onOpenInput={open} />);
  fireEvent.click(screen.getByRole("button", { name: /What if/ }));
  const region = screen.getByRole("region", { name: "What if: spending and investments" });
  expect(within(region).getByText(/One-off items: \$12,000 in total/)).toBeInTheDocument();
  fireEvent.click(within(region).getByRole("button", { name: "Edit on the Spending tab" }));
  expect(open).toHaveBeenCalledWith("spending");
  expect(within(region).getByText(/Spending strategy: .*Active strategy bar/)).toBeInTheDocument();
});
