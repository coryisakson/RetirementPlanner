import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { DEFAULT_STRATEGY, type CandidateRun, type StrategySearch } from "./api";
import { RESULT } from "./testFixtures";
import { SearchTable } from "./StrategyViews";
import YearTable from "./YearTable";

const candidate = (
  label: string,
  score: string,
  over: Partial<CandidateRun> = {},
): CandidateRun => ({
  label,
  strategy: DEFAULT_STRATEGY,
  score,
  lifetime_federal_tax: "100000.00",
  lifetime_cliff_costs: "2000.00",
  lifetime_aca_credit: "500.00",
  ending_balance: "900000.00",
  after_tax_ending_balance: "750000.00",
  shortfall_years: 0,
  trade_off: false,
  ...over,
});

const CHOSEN = "Bracket fill (top of the 12% bracket)";

const SEARCH: StrategySearch = {
  objective: "lifetime federal tax plus cliff costs",
  candidates: [
    candidate(CHOSEN, "100000.00", {
      strategy: {
        ...DEFAULT_STRATEGY,
        withdrawal: { kind: "bracket_fill", ceiling: "bracket_12", fill_beyond_need: true },
      },
    }),
    candidate("Pre-tax first", "104000.00"),
    candidate("Proportional", "90000.00", { trade_off: true }),
  ],
  chosen: CHOSEN,
  runner_up: "Pre-tax first",
  score_gap: "4000.00",
  reason: "Lowest score of the candidates run.",
  search_space: "synthetic search space.",
};

test("summary shows the chosen policy, its order, the reason and the runner-up", () => {
  render(<SearchTable search={SEARCH} />);
  const box = screen.getByLabelText("Chosen withdrawal policy");
  expect(box).toHaveTextContent(`Chosen: ${CHOSEN}`);
  expect(box).toHaveTextContent(
    "Fill a low tax bracket from pre-tax first (then brokerage, then Roth)",
  );
  expect(box).toHaveTextContent("Top of the 12% bracket");
  expect(box).toHaveTextContent("Lowest score of the candidates run.");
  expect(box).toHaveTextContent("Runner-up: Pre-tax first (score gap $4,000)");
  expect(screen.getByText(/Objective: lifetime federal tax/)).toBeInTheDocument();
  expect(screen.getByText(/Searched: synthetic search space/)).toBeInTheDocument();
});

test("candidate table highlights chosen, marks runner-up and trade-off", () => {
  render(<SearchTable search={SEARCH} />);
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveAttribute("aria-current", "true");
  expect(rows[0]).toHaveClass("chosen");
  expect(within(rows[0]).getByText("chosen")).toBeInTheDocument();
  expect(within(rows[1]).getByText("runner-up")).toBeInTheDocument();
  expect(within(rows[2]).getByText("trades ending balance")).toBeInTheDocument();
  expect(rows[1]).not.toHaveAttribute("aria-current");
  expect(
    screen.getByRole("columnheader", { name: "Left at the end, after tax" }),
  ).toBeInTheDocument();
  expect(rows[0]).toHaveTextContent("$750,000");
});

test("year detail names the chosen policy only when there is one", () => {
  const { unmount } = render(<YearTable rows={RESULT.rows} real={false} policy="Pre-tax first" />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2026" }));
  expect(document.getElementById("detail-2026")).toHaveTextContent("Chosen policy: Pre-tax first");
  unmount();
  render(<YearTable rows={RESULT.rows} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2026" }));
  expect(document.getElementById("detail-2026")).not.toHaveTextContent("Chosen policy");
});
