// Major-costs review slice S7 (major-costs.md §6.1, criterion 6): "Income-cliff effect"
// replaces "cliff cost", the $0-lost sentence, and the effect shown as a note in Health care.
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { YearRow } from "./api";
import { overAcaText } from "./incomeCliff";
import { projectionWarnings } from "./issues";
import { RESULT } from "./testFixtures";
import YearTable from "./YearTable";

const over2027 = RESULT.rows.find((r) => r.year === 2027)!;

function zeroLossRow(): YearRow {
  return {
    ...over2027,
    cliffs: {
      ...over2027.cliffs,
      aca: { ...over2027.cliffs.aca!, cliff_loss: "0" },
      aca_cliff_loss: "0",
      cliff_cost: "0",
    },
  };
}

/** Every non-test source file under src, as text (as in costWording.test.tsx). */
const SOURCES = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}", "!./test*.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

test("no source outside tests says 'cliff cost'", () => {
  expect(Object.keys(SOURCES).length).toBeGreaterThan(50);
  const hits = Object.entries(SOURCES)
    .filter(([, text]) => /cliff costs?\b/i.test(text))
    .map(([file]) => file);
  expect(hits).toEqual([]);
});

test("an over-the-cliff year that lost nothing says it cost $0 and why", () => {
  expect(overAcaText([2035], "0")).toBe(
    "Over the ACA subsidy cliff in 2035: crossing it cost $0, because at this income the credit would be $0 even without the cliff",
  );
  expect(overAcaText([2027], "12036")).toBe("Over the ACA subsidy cliff in 2027");
  const warning = projectionWarnings({
    ...RESULT,
    summary: { ...RESULT.summary, lifetime_aca_cliff_loss: "0" },
  }).find((w) => w.key === "over-cliff");
  expect(warning?.text).toContain("crossing it cost $0");
});

test("the year table flags an over-the-cliff year with $0 lost", () => {
  render(<YearTable rows={[zeroLossRow()]} real={false} />);
  expect(screen.getByText("Over ACA cliff ($0 lost)")).toBeInTheDocument();
});

test("the Health care fold notes the income-cliff effect inside it, not as an extra cost", () => {
  render(<YearTable rows={[over2027]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2027" }));
  const note = screen.getByText(/Income-cliff effect inside Health care/);
  expect(note).toHaveTextContent(
    "Income-cliff effect inside Health care: $12,036 (ACA credit lost $12,036, Medicare surcharge $0). Already in the lines above, not an extra cost.",
  );
});

test("the Health care fold explains a $0 cliff year in one sentence", () => {
  render(<YearTable rows={[zeroLossRow()]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2027" }));
  expect(
    screen.getByText(
      "Over the ACA subsidy cliff this year. You would have received $0 credit anyway, so crossing it cost $0.",
    ),
  ).toBeInTheDocument();
});

test("a year under every line shows no income-cliff note", () => {
  const under = RESULT.rows.find((r) => r.year === 2026)!;
  render(<YearTable rows={[under]} real={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Show math for 2026" }));
  expect(screen.queryByText(/Income-cliff effect/)).toBeNull();
  expect(screen.queryByText(/Over the ACA subsidy cliff this year/)).toBeNull();
});
