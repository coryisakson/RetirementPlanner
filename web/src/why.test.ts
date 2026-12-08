import { expect, test } from "vitest";
import type { ProjectionResult, TraceEntry } from "./api";
import { RESULT } from "./testFixtures";
import { whyTrace } from "./why";

const t = (year: number, n: number): TraceEntry[] =>
  Array.from({ length: n }, (_, i) => ({
    step: `s${i}`,
    description: `${year} step ${i}`,
    rules: {},
    lines: {},
  }));

/** Five synthetic years: SS starts 2031, the highest tax is 2032, a cliff hits 2033. */
function fixture(): ProjectionResult {
  const base = RESULT.rows[0];
  const mk = (year: number, ss: string, tax: string, cliff: string, irmaa: string, n: number) => ({
    ...base,
    year,
    income: { ...base.income, social_security: ss },
    federal_tax: tax,
    cliffs: { ...base.cliffs, aca_cliff_loss: cliff, irmaa_surcharge: irmaa },
    trace: t(year, n),
  });
  return {
    ...RESULT,
    rows: [
      mk(2030, "0", "100", "0", "0", 2),
      mk(2031, "20000", "500", "0", "0", 6),
      mk(2032, "21000", "900", "0", "0", 1),
      mk(2033, "22000", "900", "300", "0", 3),
      mk(2034, "23000", "200", "0", "0", 0),
    ],
    summary: {
      ...RESULT.summary,
      first_rmd_year: 2032,
      social_security_start: { taxpayer: 2031, spouse: null },
    },
  };
}

test("first_rmd_year picks the first RMD year", () => {
  const w = whyTrace(fixture(), "first_rmd_year");
  expect(w?.year).toBe(2032);
  expect(whyTrace(fixture(), "first_rmd")?.year).toBe(2032); // the WHY key
  expect(w?.entries).toHaveLength(1);
});

test("first_rmd is null without an RMD year, or when no row has that year", () => {
  const r = fixture();
  expect(
    whyTrace({ ...r, summary: { ...r.summary, first_rmd_year: null } }, "first_rmd"),
  ).toBeNull();
  expect(
    whyTrace({ ...r, summary: { ...r.summary, first_rmd_year: 1999 } }, "first_rmd"),
  ).toBeNull();
});

test("social_security picks the first year with benefits, capped at four entries", () => {
  const w = whyTrace(fixture(), "social_security");
  expect(w?.year).toBe(2031);
  expect(w?.entries).toHaveLength(4);
});

test("social_security falls back to the first claim year", () => {
  const r = fixture();
  const none = {
    ...r,
    rows: r.rows.map((x) => ({ ...x, income: { ...x.income, social_security: "0" } })),
  };
  expect(whyTrace(none, "social_security")?.year).toBe(2031);
});

test("lifetime_tax picks the highest federal tax, earliest on a tie", () => {
  expect(whyTrace(fixture(), "lifetime_tax")?.year).toBe(2032);
});

test("cliff_costs picks the first year with a cliff loss or IRMAA surcharge", () => {
  const r = fixture();
  expect(whyTrace(r, "cliff_costs")?.year).toBe(2033);
  const irmaa = {
    ...r,
    rows: r.rows.map((x) =>
      x.year === 2031 ? { ...x, cliffs: { ...x.cliffs, irmaa_surcharge: "80" } } : x,
    ),
  };
  expect(whyTrace(irmaa, "cliff_costs")?.year).toBe(2031);
});

test("cliff_costs falls back to the last row", () => {
  const r = fixture();
  const clean = {
    ...r,
    rows: r.rows.map((x) => ({
      ...x,
      cliffs: { ...x.cliffs, aca_cliff_loss: "0", irmaa_surcharge: "0" },
    })),
  };
  expect(whyTrace(clean, "cliff_costs")?.year).toBe(2034);
});

test("ending_balance and net_to_heirs use the last row", () => {
  expect(whyTrace(fixture(), "ending_balance")?.year).toBe(2034);
  expect(whyTrace(fixture(), "net_to_heirs")?.year).toBe(2034);
});

test("an unknown KPI, or a result with no rows, gives null", () => {
  expect(whyTrace(fixture(), "nope")).toBeNull();
  expect(whyTrace({ ...fixture(), rows: [] }, "ending_balance")).toBeNull();
});
