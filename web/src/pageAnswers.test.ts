import { expect, test } from "vitest";
import type { InheritanceResult, ProjectionResult, YearRow } from "./api";
import {
  cliffsAnswer,
  historyAnswer,
  inheritanceAnswer,
  projectionAnswer,
  rothAnswer,
  waterfallAnswer,
  withdrawalsAnswer,
  yearSpans,
} from "./pageAnswers";
import { RESULT } from "./testFixtures";

const withRows = (rows: Partial<YearRow>[]): ProjectionResult => ({
  ...RESULT,
  rows: RESULT.rows.map((r, i) => ({ ...r, ...rows[i] })),
});

test("year spans join consecutive years with an en dash", () => {
  expect(yearSpans([2035, 2041, 2042, 2043, 2050])).toBe("2035, 2041–2043, 2050");
  expect(yearSpans([2043, 2041, 2042])).toBe("2041–2043");
  expect(yearSpans([])).toBe("");
});

test("projection: funded, and short from a year", () => {
  const funded = { ...RESULT, summary: { ...RESULT.summary, shortfall_years: [] } };
  expect(projectionAnswer(funded)).toBe(
    "Funded through 2027: spending is covered in every year from 2026. Each row below is one year; open a year to see its math.",
  );
  expect(projectionAnswer(RESULT)).toBe(
    "Shortfall from 2027 (1 year): spending is not fully covered in those years. Each row below is one year; open a year to see its math.",
  );
});

test("withdrawals: the total from savings and the largest account types", () => {
  const accounts = new Map([
    ["cash", { name: "Savings", kind: "cash" }],
    ["ira", { name: "IRA", kind: "traditional_ira" }],
  ]);
  const r = withRows([
    {
      withdrawals: [
        {
          account_id: "cash",
          purpose: "spending",
          treatment: "basis",
          amount: "25000",
          taxable: "0",
        },
        {
          account_id: "ira",
          purpose: "spending",
          treatment: "ordinary",
          amount: "50000",
          taxable: "50000",
        },
      ],
    },
    {
      withdrawals: [
        {
          account_id: "ira",
          purpose: "spending",
          treatment: "ordinary",
          amount: "25000",
          taxable: "25000",
        },
      ],
    },
  ]);
  expect(withdrawalsAnswer(r, accounts, false)).toBe(
    "From 2026 to 2027 the plan takes $100,000 from savings (nominal dollars): 75% from Traditional IRA, 25% from Cash.",
  );
  const none = withRows([{ withdrawals: [] }, { withdrawals: [] }]);
  expect(withdrawalsAnswer(none, accounts, false)).toBe(
    "This projection takes nothing from savings: income covers spending in every year.",
  );
});

test("withdrawals in real dollars divide each year by its deflator", () => {
  const accounts = new Map([["cash", { name: "Savings", kind: "cash" }]]);
  const r = withRows([
    {
      withdrawals: [
        {
          account_id: "cash",
          purpose: "spending",
          treatment: "basis",
          amount: "10000",
          taxable: "0",
        },
      ],
    },
    {
      withdrawals: [
        {
          account_id: "cash",
          purpose: "spending",
          treatment: "basis",
          amount: "10250",
          taxable: "0",
        },
      ],
    },
  ]);
  // 10,000 / 1 + 10,250 / 1.025 = 20,000 start-year dollars.
  expect(withdrawalsAnswer(r, accounts, true)).toBe(
    "From 2026 to 2027 the plan takes $20,000 from savings (start-year dollars): 100% from Cash.",
  );
});

test("waterfall: when income tax is due, and whether RMDs alone push income into tax", () => {
  const base = { ...RESULT.tax_outlook, first_retired_year: 2030 };
  const r = (
    tax: Partial<ProjectionResult["tax_outlook"]>,
    threshold: number | null,
    first = 2043,
  ) => ({
    ...RESULT,
    end_year: 2065,
    tax_outlook: { ...base, ...tax },
    rmd_outlook: { ...RESULT.rmd_outlook, threshold_year: threshold, first_rmd_year: first },
  });
  expect(waterfallAnswer(r({ permanent_tax_year: 2035, taxed_until: 2056 }, null))).toBe(
    "From 2035 you owe income tax every year; it stops after 2056. RMDs alone never push you into tax.",
  );
  expect(waterfallAnswer(r({ permanent_tax_year: 2035, taxed_until: 2065 }, 2045))).toBe(
    "From 2035 you owe income tax every year to the end of the plan. From 2045, RMDs alone push your income past the tax-free amount.",
  );
  expect(waterfallAnswer(r({}, null))).toBe(
    "You owe no income tax in any retired year. RMDs alone never push you into tax.",
  );
  expect(
    waterfallAnswer({
      ...r({}, null),
      rmd_outlook: { ...RESULT.rmd_outlook, first_rmd_year: null, threshold_year: null },
    }),
  ).toBe("You owe no income tax in any retired year. No RMDs fall inside the plan.");
  expect(
    waterfallAnswer({ ...RESULT, rmd_outlook: { ...RESULT.rmd_outlook, threshold_year: null } }),
  ).toBe("Nobody retires inside the projection. RMDs alone never push you into tax.");
});

test("roth: nothing converted, and a converted total with its years", () => {
  expect(rothAnswer(RESULT, false)).toBe(
    "This plan converts nothing to Roth. The optimizer below searches for a conversion schedule that lowers lifetime tax.",
  );
  const r = withRows([{ conversions: "40000" }, { conversions: "41000" }]);
  expect(rothAnswer(r, false)).toBe(
    "This plan converts $81,000 to Roth in 2026–2027 (nominal dollars). The optimizer below searches for a better schedule.",
  );
  // 40,000 / 1 + 41,000 / 1.025 = 80,000 start-year dollars.
  expect(rothAnswer(r, true)).toBe(
    "This plan converts $80,000 to Roth in 2026–2027 (start-year dollars). The optimizer below searches for a better schedule.",
  );
});

test("cliffs: years over a line and years within the margin, in one sentence", () => {
  // Fixture: 2026 has $2,600 of ACA headroom, 2027 is over the ACA line.
  expect(cliffsAnswer(RESULT, 5000)).toBe(
    "Over an income line: 2027 (ACA subsidy limit). Within $5,000 below a line: 2026.",
  );
  expect(cliffsAnswer(RESULT, 2599)).toBe(
    "Over an income line: 2027 (ACA subsidy limit). Within $2,599 below a line: none.",
  );
  expect(cliffsAnswer(RESULT, 2600)).toBe(
    "Over an income line: 2027 (ACA subsidy limit). Within $2,600 below a line: 2026.",
  );
  const noLoss = {
    ...RESULT,
    summary: {
      ...RESULT.summary,
      lifetime_aca_cliff_loss: "0",
      irmaa_years: [2041, 2042, 2043],
    },
  };
  expect(cliffsAnswer(noLoss, 0)).toBe(
    "Over an income line: 2027 (ACA subsidy limit, no credit lost); 2041–2043 (Medicare surcharge). Within $0 below a line: none.",
  );
  const clear = {
    ...RESULT,
    summary: { ...RESULT.summary, over_aca_cliff_years: [] },
    rows: RESULT.rows.slice(0, 1),
  };
  expect(cliffsAnswer(clear, 1000)).toBe(
    "Over an income line: none. Within $1,000 below a line: none.",
  );
});

const heirs = (net: string, real: string, tax: string): InheritanceResult => ({
  events: [
    {
      year: 2027,
      heirs: [
        { heir_id: "h1", name: "Jordan" },
        { heir_id: "h2", name: "Riley" },
      ],
    },
  ] as unknown as InheritanceResult["events"],
  gross_estate: "0",
  debts: "0",
  estate_tax: "0",
  inheritance_tax: "0",
  heirs_income_tax: "0",
  tax_on_heirs: tax,
  net_to_heirs: net,
  net_to_heirs_real: real,
  by_heir: {},
  policy: "tax_minimizing",
  method: "",
  blocked: [],
  notes: [],
});

test("inheritance: who receives what after tax, nothing left, no heirs", () => {
  const funded = { ...RESULT, summary: { ...RESULT.summary, shortfall_years: [] } };
  expect(
    inheritanceAnswer({ ...funded, inheritance: heirs("500000", "480000", "41000") }, false),
  ).toBe("Jordan and Riley receive $500,000 in 2027 after $41,000 of tax (nominal dollars).");
  // Tax on heirs is nominal in the result: 41,000 / 1.025 = 40,000 start-year dollars.
  expect(
    inheritanceAnswer({ ...funded, inheritance: heirs("500000", "480000", "41000") }, true),
  ).toBe("Jordan and Riley receive $480,000 in 2027 after $40,000 of tax (start-year dollars).");
  expect(inheritanceAnswer({ ...RESULT, inheritance: heirs("0", "0", "0") }, false)).toBe(
    "Nothing is left for Jordan and Riley in 2027: savings run out that year.",
  );
  // A depleted estate has no heir lines to name anyone from.
  const unnamedEvents = [{ year: 2027, heirs: [] }] as unknown as InheritanceResult["events"];
  const nobody = { ...heirs("0", "0", "0"), events: unnamedEvents };
  expect(inheritanceAnswer({ ...RESULT, inheritance: nobody }, false)).toBe(
    "Nothing is left for your heirs in 2027: savings run out that year.",
  );
  // Savings ran out before the death year: name the year they ran out, as the Overview does.
  // An earlier short year that recovered (2024) is not when they ran out.
  const earlier = {
    ...RESULT,
    summary: { ...RESULT.summary, shortfall_years: [2024, 2026, 2027] },
  };
  expect(inheritanceAnswer({ ...earlier, inheritance: nobody }, false)).toBe(
    "Nothing is left for your heirs in 2027: savings run out in 2026.",
  );
  const unnamed = { ...heirs("9000", "9000", "0"), events: unnamedEvents };
  expect(inheritanceAnswer({ ...funded, inheritance: unnamed }, false)).toBe(
    "Your heirs receive $9,000 in 2027 after $0 of tax (nominal dollars).",
  );
  expect(inheritanceAnswer({ ...funded, inheritance: heirs("0", "0", "0") }, false)).toBe(
    "Nothing is left for Jordan and Riley in 2027.",
  );
  expect(inheritanceAnswer({ ...RESULT, inheritance: null }, false)).toBe(
    "No heirs entered: add heirs on Inputs › Estate to see what they receive after estate, inheritance and income tax.",
  );
  expect(
    inheritanceAnswer(
      { ...funded, inheritance: { ...heirs("1", "1", "0"), blocked: ["x"] } },
      false,
    ),
  ).toBe("What the heirs receive is not shown yet: a value it needs is unverified (see below).");
});

test("history: count and the version on screen", () => {
  const v = (number: number) => ({ number, created_at: "2026-12-01T00:00:00Z", note: "" });
  expect(historyAnswer([v(1)], 1)).toBe("1 saved version. You are viewing version 1, the newest.");
  expect(historyAnswer([v(1), v(2), v(3)], 2)).toBe(
    "3 saved versions. You are viewing version 2; the newest is version 3.",
  );
});
