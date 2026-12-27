import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { ProjectionResult, YearRow } from "./api";
import OverviewPage from "./OverviewPage";
import { balanceLine, overviewAnswer } from "./overviewSummary";
import { RESULT, SAMPLE } from "./testFixtures";

/** A synthetic year: its balance, shortfall and deflator; everything else from the fixture. */
const yr = (year: number, end: string, shortfall = "0.00", deflator = "1"): YearRow => ({
  ...RESULT.rows[0],
  year,
  deflator,
  end_total: end,
  shortfall,
  shortfall_flag: shortfall !== "0.00",
});

/** 2026–2030; short in the last two years. Nominal short 1,000 + 3,000; real 1,000/1.25 + 3,000/1.5. */
const SHORT: ProjectionResult = {
  ...RESULT,
  start_year: 2026,
  end_year: 2030,
  rows: [
    yr(2026, "500000.00"),
    yr(2027, "800000.00", "0.00", "1.1"),
    yr(2028, "200000.00", "0.00", "1.2"),
    yr(2029, "0.00", "1000.00", "1.25"),
    yr(2030, "0.00", "3000.00", "1.5"),
  ],
  summary: {
    ...RESULT.summary,
    shortfall_years: [2030, 2029],
    net_to_heirs: "0.00",
    net_to_heirs_real: "0.00",
    lifetime_federal_tax: "250000.00",
  },
};
const FUNDED: ProjectionResult = {
  ...SHORT,
  rows: SHORT.rows.map((r) => ({ ...r, shortfall: "0.00", shortfall_flag: false })),
  summary: { ...SHORT.summary, shortfall_years: [] },
};

test("funded: says so through the end year", () => {
  expect(overviewAnswer(FUNDED, false)).toEqual({
    funded: true,
    text: "Funded through 2030: spending is covered in every year.",
  });
});

test("shortfall: when the money lasts to, and how much is short over which years", () => {
  expect(overviewAnswer(SHORT, false)).toEqual({
    funded: false,
    text: "Money lasts to 2028; short $4,000 (nominal $) in 2029–2030.",
  });
  // 1000 / 1.25 + 3000 / 1.5 = 800 + 2000
  expect(overviewAnswer(SHORT, true).text).toBe(
    "Money lasts to 2028; short $2,800 (start-year $) in 2029–2030.",
  );
});

test("shortfall: one year, a broken run, and short from the start year", () => {
  const one = { ...SHORT, summary: { ...SHORT.summary, shortfall_years: [2030] } };
  expect(overviewAnswer(one, false).text).toBe(
    "Money lasts to 2029; short $3,000 (nominal $) in 2030.",
  );
  const gaps = { ...SHORT, summary: { ...SHORT.summary, shortfall_years: [2027, 2029, 2030] } };
  expect(overviewAnswer(gaps, false).text).toBe(
    "Money lasts to 2026; short $4,000 (nominal $) in 3 years from 2027 (not every year).",
  );
  const first = { ...SHORT, summary: { ...SHORT.summary, shortfall_years: [2026, 2029, 2030] } };
  expect(overviewAnswer(first, false).text).toBe(
    "Short from the first year: $4,000 (nominal $) in 3 years from 2026 (not every year).",
  );
});

test("the answer does not repeat the hero figures and never advises", () => {
  for (const r of [FUNDED, SHORT]) {
    const { text } = overviewAnswer(r, false);
    expect(text).not.toMatch(/heirs|income tax|\$250,000/);
    expect(text).not.toMatch(/\bshould\b|recommend/i);
  }
});

test("balance line: the peak, then when savings run out or what is left", () => {
  expect(balanceLine(SHORT, false)).toBe(
    "Savings peak at $800,000 in 2027 and run out in 2029 (nominal $).",
  );
  const kept: ProjectionResult = {
    ...FUNDED,
    rows: [yr(2026, "900000.00"), yr(2027, "700000.00", "0.00", "1.1")],
  };
  // 700,000 / 1.1 = 636,363.6
  expect(balanceLine(kept, true)).toBe(
    "Savings are highest at the end of 2026 ($900,000) and end at $636,364 in 2027 (start-year $).",
  );
  expect(balanceLine({ ...FUNDED, rows: [] }, false)).toBeNull();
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

test("the Overview opens with the answer and only links elsewhere (nothing runs)", () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  const onOpenTab = page(SHORT);
  const box = screen.getByLabelText("Plain-language summary");
  expect(within(box).getByRole("status", { name: "Funded state" })).toHaveTextContent(
    "Money lasts to 2028; short $4,000 (nominal $) in 2029–2030.",
  );
  expect(box).not.toHaveTextContent("net to heirs");
  fireEvent.click(within(box).getByRole("button", { name: "See the short years" }));
  expect(onOpenTab).toHaveBeenLastCalledWith("projection");
  fireEvent.click(within(box).getByRole("button", { name: /Levers/ }));
  expect(onOpenTab).toHaveBeenLastCalledWith("levers");
  expect(fetchSpy).not.toHaveBeenCalled();
});

test("the shortfall is stated once below the header: not again in Top issues", () => {
  page(SHORT);
  expect(screen.getAllByText(/\bshort \$|Shortfall/)).toHaveLength(1);
  const issues = screen.getByRole("list", { name: "Top issues" });
  expect(issues).not.toHaveTextContent(/short/i);
});

test("the answer follows the real switch; a funded plan has no short-years link", () => {
  page(SHORT, true);
  expect(screen.getByRole("status", { name: "Funded state" })).toHaveTextContent(
    "$2,800 (start-year $)",
  );
  cleanup();
  page(FUNDED);
  expect(screen.queryByRole("button", { name: "See the short years" })).toBeNull();
});

test("the balance chart has its answer above it", () => {
  page(SHORT);
  expect(screen.getByTestId("balance-answer")).toHaveTextContent(
    "Savings peak at $800,000 in 2027 and run out in 2029 (nominal $).",
  );
});
