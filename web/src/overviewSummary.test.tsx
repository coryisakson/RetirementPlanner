import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { ProjectionResult } from "./api";
import OverviewPage from "./OverviewPage";
import { overviewSummary } from "./overviewSummary";
import { RESULT, SAMPLE } from "./testFixtures";

const BASE: ProjectionResult = {
  ...RESULT,
  end_year: 2060,
  summary: {
    ...RESULT.summary,
    shortfall_years: [],
    net_to_heirs: "1500000.00",
    net_to_heirs_real: "1100000.00",
    ending_balance: "1600000.00",
    ending_balance_real: "1200000.00",
    lifetime_federal_tax: "250000.00",
  },
};
const SHORT: ProjectionResult = {
  ...BASE,
  summary: { ...BASE.summary, shortfall_years: [2050, 2051, 2054] },
};

test("funded: says so through the end year, with the header's formatted figures", () => {
  const out = overviewSummary(BASE, false, 0);
  expect(out.funded).toBe(true);
  expect(out.coverage).toBe("Funded through 2060: this projection covers spending in every year.");
  expect(out.money).toBe(
    "By 2060 it leaves $1,500,000 net to heirs in nominal dollars, with $250,000 of lifetime income tax, federal and state (nominal dollars).",
  );
  expect(out.issues).toBeNull();
});

test("shortfall: uses the header's shortfall label, including a gap in the years", () => {
  const out = overviewSummary(SHORT, false, 0);
  expect(out.funded).toBe(false);
  expect(out.coverage).toBe(
    "Shortfall from 2050 (3 years, not every year): spending is not fully covered in those years.",
  );
});

test("real dollars: heirs figure switches to the real value and says so; tax stays nominal", () => {
  const out = overviewSummary(BASE, true, 0);
  expect(out.money).toContain("$1,100,000 net to heirs in real (start-year) dollars");
  expect(out.money).toContain(
    "$250,000 of lifetime income tax, federal and state (nominal dollars)",
  );
});

test("no inheritance result: falls back to the ending balance, real or nominal", () => {
  const none = {
    ...BASE,
    summary: { ...BASE.summary, net_to_heirs: null, net_to_heirs_real: null },
  };
  expect(overviewSummary(none, false, 0).money).toContain(
    "ends with a balance of $1,600,000 in nominal dollars",
  );
  expect(overviewSummary(none, true, 0).money).toContain(
    "ends with a balance of $1,200,000 in real (start-year) dollars",
  );
});

test("issue count: singular, plural and none", () => {
  expect(overviewSummary(BASE, false, 1).issues).toBe(
    "1 input issue still open, so these figures may change.",
  );
  expect(overviewSummary(BASE, false, 3).issues).toBe(
    "3 input issues still open, so these figures may change.",
  );
  expect(overviewSummary(BASE, false, 0).issues).toBeNull();
});

test("the wording describes; it never advises", () => {
  for (const r of [BASE, SHORT]) {
    const out = overviewSummary(r, false, 2);
    expect(`${out.coverage} ${out.money} ${out.issues}`).not.toMatch(
      /\byou should\b|\bshould\b|recommend/i,
    );
  }
});

function page(result: ProjectionResult, real = false, onOpenTab = vi.fn()) {
  render(
    <OverviewPage
      result={result}
      planName="Synthetic plan"
      real={real}
      onReal={() => {}}
      running={false}
      error={null}
      onRun={() => {}}
      accounts={SAMPLE.accounts}
      owners={{ taxpayer: "Pat" }}
      issueCount={0}
      onOpenIssues={() => {}}
      onOpenTab={onOpenTab}
      onOpenInput={() => {}}
    />,
  );
  return onOpenTab;
}

test("the Overview shows the summary and only links to Levers (nothing runs)", () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  const onOpenTab = page(SHORT);
  const box = screen.getByLabelText("Plain-language summary");
  expect(box).toHaveTextContent("Shortfall from 2050");
  expect(box).toHaveTextContent("$1,500,000 net to heirs");
  fireEvent.click(screen.getByRole("button", { name: /Levers/ }));
  expect(onOpenTab).toHaveBeenCalledWith("levers");
  expect(fetchSpy).not.toHaveBeenCalled();
});

test("the Overview summary follows the real-dollars switch", () => {
  page(BASE, true);
  expect(screen.getByLabelText("Plain-language summary")).toHaveTextContent(
    "$1,100,000 net to heirs in real (start-year) dollars",
  );
});
