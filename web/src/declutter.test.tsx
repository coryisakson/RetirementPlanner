// Results-pages review slice P-S4: de-duplicate and declutter. Withdrawals by account shows on
// one tab, the Social Security claim-age charts sit on Levers, the Projection tiles are one closed
// Totals fold, the Withdrawals settings are folded, and each section has one primary button.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProjectionPage, { Summary } from "./ProjectionPage";
import StrategyPanel from "./StrategyPanel";
import { EarlyClaimPanel, LeverPanel } from "./StrategyViews";
import { RESULT, SAMPLE } from "./testFixtures";
import { fakeServer, legacyLanding, openTab } from "./testServer";

beforeEach(legacyLanding);
afterEach(() => vi.restoreAllMocks());

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

/** Solid (primary) buttons: the ones without a secondary, link or help style. */
const primaries = (root: HTMLElement) =>
  within(root)
    .queryAllByRole("button", { hidden: true })
    .filter((b) => !["secondary", "link", "helptip-btn"].some((c) => b.classList.contains(c)));

test("Projection totals are one closed fold without the hero tiles or the tax + cliff sum", () => {
  render(<Summary result={RESULT} real={false} />);
  const fold = screen.getByTestId("totals-fold");
  expect(fold.tagName).toBe("DETAILS");
  expect(fold).not.toHaveAttribute("open");
  expect(within(fold).getByText("Totals").tagName).toBe("SUMMARY");
  expect(document.querySelector(".tiles-hero")).toBeNull();
  expect(fold).not.toHaveTextContent("Lifetime federal tax + cliff costs");
  // The figures are still there, inside the fold.
  expect(fold).toHaveTextContent("Lifetime income tax (federal + state)");
  expect(fold).toHaveTextContent("Shortfall years");
  expect(fold).toHaveTextContent("Left at the end, after tax (nominal $)");
});

test("Withdrawals settings are folded closed, name the rule in force, and fold the heirs' rate", () => {
  render(<StrategyPanel scenario={SAMPLE} onChange={() => {}} />);
  const fold = screen.getByTestId("strategy-fold");
  expect(fold).not.toHaveAttribute("open");
  const summary = fold.querySelector(":scope > summary")!;
  expect(summary).toHaveTextContent(
    "Change the withdrawal rule (Simple order: cash → brokerage → pre-tax → Roth)",
  );
  const rate = screen.getByLabelText("Tax rate your heirs pay on leftover pre-tax money (%)");
  const advanced = rate.closest("details")!;
  expect(advanced).not.toBe(fold);
  expect(advanced.querySelector(":scope > summary")).toHaveTextContent("Advanced");
  expect(
    within(advanced).getByRole("button", {
      name: "Help: Tax rate your heirs pay on leftover pre-tax money",
      hidden: true,
    }),
  ).toBeInTheDocument();
});

test("Levers has one primary button: the early-claim compare is secondary", () => {
  const { container } = wrap(
    <>
      <LeverPanel scenario={SAMPLE} saved={null} />
      <EarlyClaimPanel scenario={SAMPLE} />
    </>,
  );
  expect(primaries(container).map((b) => b.textContent)).toEqual(["Analyze levers"]);
});

test("Withdrawals by account shows on Withdrawals only, open; the SS charts sit on Levers", async () => {
  const server = fakeServer();
  server.addPlan("Our plan");
  wrap(<ProjectionPage planId={1} />);
  await screen.findByRole("form", { name: "Scenario", hidden: true });

  openTab("Projection");
  await screen.findByRole("table", { name: /Year-by-year projection/ });
  const results = () => screen.getByRole("region", { name: "Strategy and results" });
  expect(within(results()).queryByText(/Withdrawals by account/)).toBeNull();
  expect(screen.queryByRole("region", { name: "Social Security cumulative benefits" })).toBeNull();

  openTab("Withdrawals and strategy");
  const totals = await within(results()).findByText("Withdrawals by account (whole horizon)");
  expect(totals.closest("details")).toHaveAttribute("open");
  // The totals come before the settings fold.
  const fold = screen.getByTestId("strategy-fold");
  expect(totals.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  openTab("Levers");
  const ss = await screen.findByRole("region", { name: "Social Security cumulative benefits" });
  expect(within(ss).getByRole("heading", { level: 3 })).toHaveTextContent(
    "Social Security received by claim age",
  );
});
