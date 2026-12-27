import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { YearRow } from "./api";
import CliffChart, { cliffSeries } from "./CliffChart";
import { RESULT } from "./testFixtures";

// Synthetic: the fixture years with a 250% cap line on the first year only (a non-ACA year has no
// cap line, which must leave a gap rather than a zero).
const CAP_LABEL = "ACA cap: 250% FPL less $5,000 buffer";
const rows: YearRow[] = RESULT.rows.map((r, i) => ({
  ...r,
  thresholds:
    i === 0
      ? [...r.thresholds, { key: "aca_target", label: CAP_LABEL, basis: "magi", amount: "50000" }]
      : r.thresholds,
}));

test("the cap line is drawn on the MAGI basis, with a gap in years it does not apply", () => {
  const { data, shown, names } = cliffSeries(rows, false);
  expect(shown.map(([k]) => k)).toContain("aca_target");
  expect(shown.find(([k]) => k === "aca_target")![1]).toEqual({ label: CAP_LABEL, basis: "magi" });
  expect(names.aca_target).toBe("Your ACA income limit (250% of poverty line less $5,000 buffer)");
  expect(data[0].aca_target).toBe(50000);
  expect(data[1].aca_target).toBeNull();
});

test("without a cap there is no cap line", () => {
  const { shown } = cliffSeries(RESULT.rows, false);
  expect(shown.map(([k]) => k)).not.toContain("aca_target");
});

test("the chart renders with a cap line present", () => {
  render(<CliffChart rows={rows} real={false} />);
  expect(
    screen.getByRole("figure", { name: "Taxable income and MAGI against bracket and cliff lines" }),
  ).toBeInTheDocument();
});
