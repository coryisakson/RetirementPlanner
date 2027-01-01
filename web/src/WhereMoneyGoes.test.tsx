import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// The "This year" button and budget column labels read the real clock; ROWS below is dated
// 2026-2028, so pin "now" there rather than letting the suite drift as calendar years pass.
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00Z") }));
afterEach(() => vi.useRealTimers());
import type { BudgetYear, ProjectionResult, Scenario, YearRow } from "./api";
import { sumCosts, yearCosts } from "./costBuckets";
import WhereMoneyGoes from "./WhereMoneyGoes";
import { MCCALL, RESULT, SAMPLE } from "./testFixtures";

const c = (n: number) => (n / 100).toFixed(2);

/** A year whose lines are odd cents, so any rounding slip shows. `total` is the budget's own sum
 * (spending lines + income taxes), as the engine builds it. */
function costRow(year: number, deflator: string, k: number): YearRow {
  const base = RESULT.rows[0];
  const living = 100001 + k * 37;
  const oneOff = 333 + k;
  const inh = k === 2 ? 4001 : 0;
  const premiums = 120033 + k; // calculated 100033 + k, entered 20000 (employer 5000 + extra 15000)
  const oop = 50011;
  const housing = 90077; // mortgage 60000 (interest 20000 + principal 40000) + escrow 30077
  const abroad = 7003;
  const home = 120059; // home property tax in the asset_taxes trace entry
  const assets = 4001; // everything else in local_costs but health abroad
  const localCosts = abroad + home + assets;
  const federal = 810007 + k;
  const local = 20009;
  const credit = 1500;
  const incomeTaxes = federal + local - credit;
  const total = living + oneOff + inh + premiums + oop + housing + localCosts + incomeTaxes;
  const budget: BudgetYear = {
    living: c(living),
    one_off: c(oneOff),
    inheritance_tax: c(inh),
    health_premiums: c(premiums),
    out_of_pocket: c(oop),
    housing: c(housing),
    local_costs: c(localCosts),
    spending_lines: c(total - incomeTaxes),
    income_taxes: c(incomeTaxes),
    total: c(total),
  };
  return {
    ...base,
    year,
    deflator,
    working: { taxpayer: k === 0, spouse: false },
    ages: { taxpayer: 60 + k, spouse: 64 + k },
    federal_tax: c(federal),
    budget,
    health_premiums: {
      aca_gross: "0",
      aca_credit: "0",
      aca_net: "0",
      medicare_part_b: "0",
      irmaa: "0",
      employer: "50.00",
      extra: "150.00",
      computed: c(premiums - 20000),
      total: c(premiums),
    },
    out_of_pocket: c(oop),
    local_health_cost: c(abroad),
    health_not_entered: [],
    unknown_costs: [],
    mortgage: { interest: "200.00", principal: "400.00", payoff: "0", end_balance: "0" },
    housing_cost: c(housing),
    cliffs: { ...base.cliffs, aca_cliff_loss: "100.01", irmaa_surcharge: "50.02" },
    trace: [
      ...base.trace,
      {
        step: "asset_taxes",
        description: "Asset taxes",
        rules: {},
        lines: { home_property: c(home), financial_assets: c(assets) },
      },
    ],
  };
}

const ROWS = [costRow(2026, "1", 0), costRow(2027, "1.025", 1), costRow(2028, "1.050625", 2)];
const RES: ProjectionResult = { ...RESULT, start_year: 2026, end_year: 2028, rows: ROWS };

const card = () => screen.getByRole("region", { name: "Where the money goes" });
const text = (id: string) => screen.getByTestId(id).textContent ?? "";
const whole = (cents: number) => `$${Math.round(cents / 100).toLocaleString("en-US")}`;

function view(over: { result?: ProjectionResult; real?: boolean; scenario?: Scenario } = {}) {
  return render(
    <WhereMoneyGoes
      result={over.result ?? RES}
      real={over.real ?? false}
      scenario={over.scenario}
      onOpenTab={() => {}}
      onOpenInput={() => {}}
    />,
  );
}

test("each year's five buckets add up to its budget total to the cent", () => {
  for (const row of ROWS) {
    const y = yearCosts(row)!;
    const sum = Object.values(y.buckets).reduce((a, b) => a + b, 0);
    expect(sum).toBe(Math.round(Number(row.budget!.total) * 100));
    expect(y.total).toBe(sum);
  }
});

test("lifetime total equals the sum of the rows' budget totals, nominal and real", () => {
  const nominal = sumCosts(ROWS, false);
  expect(nominal.total).toBe(
    ROWS.reduce((a, r) => a + Math.round(Number(r.budget!.total) * 100), 0),
  );
  const real = sumCosts(ROWS, true);
  // The real total is the buckets' sum, each year's bucket converted and rounded to cents.
  expect(real.total).toBe(Object.values(real.buckets).reduce((a, b) => a + b, 0));
  expect(real.total).toBeLessThan(nominal.total);
});

test("the card shows the lifetime total and the five buckets", () => {
  view();
  const t = sumCosts(ROWS, false);
  expect(text("costs-total")).toContain("2026–2028");
  expect(text("costs-total")).toContain("nominal $");
  expect(text("costs-total")).toContain(whole(t.total));
  expect(text("costs-living")).toContain(whole(t.buckets.living));
  expect(text("costs-health")).toContain(whole(t.buckets.health));
  expect(text("costs-housing")).toContain(whole(t.buckets.housing));
  expect(text("costs-taxes")).toContain(whole(t.buckets.taxes));
  expect(text("costs-other")).toContain(whole(t.buckets.other));
});

test("the sub-lines place health, housing and taxes where the vocabulary says", () => {
  view();
  expect(text("costs-health")).toContain("premiums the planner calculates");
  expect(text("costs-health")).toContain("premiums you entered");
  expect(text("costs-health")).toContain("out-of-pocket");
  expect(text("costs-health")).toContain("health care abroad");
  expect(text("costs-housing")).toContain("property tax");
  expect(text("costs-taxes")).toContain("federal");
  const y = yearCosts(ROWS[0])!;
  expect(y.lines.propertyTax).toBe(120059);
  expect(y.buckets.housing).toBe(90077 + 120059);
  expect(y.lines.assetTaxes).toBe(4001);
  expect(y.lines.stateLocal).toBe(20009 - 1500);
  expect(y.lines.escrow).toBe(30077);
});

/** `costRow(2026)` reshaped as the engine builds a year where the home's tax is away from it
 * and/or replaced by the escrow: `localCosts` is what `budget.local_costs` then holds, and the
 * trace entries are the engine's (`home_property_away`, `home_property_in_escrow`). The
 * `asset_taxes` entry keeps its calculated `home_property` line when the household lives there. */
function homeTaxRow(o: { atHome?: number; away?: number; escrowDrops?: number }): YearRow {
  const row = costRow(2026, "1", 0);
  const b = row.budget!;
  const abroad = 7003;
  const assets = 4001;
  const charged = (o.atHome ?? 0) + (o.away ?? 0) - (o.escrowDrops ?? 0);
  const localCosts = abroad + assets + charged;
  const total = Math.round(Number(b.total) * 100) - Math.round(Number(b.local_costs) * 100);
  const trace = row.trace.filter((t) => t.step !== "asset_taxes");
  const homeLine: Record<string, string> =
    o.atHome !== undefined ? { home_property: c(o.atHome) } : {};
  trace.push({
    step: "asset_taxes",
    description: "Asset taxes",
    rules: {},
    lines: { ...homeLine, financial_assets: c(assets) },
  });
  if (o.away !== undefined)
    trace.push({
      step: "home_property_away",
      description: "Home in McCall while living elsewhere",
      rules: {},
      lines: { assessed_value: "500000.00", property_tax: c(o.away) },
    });
  if (o.escrowDrops !== undefined)
    trace.push({
      step: "home_property_in_escrow",
      description: "Property tax is charged once",
      rules: {},
      lines: { calculated_property_tax: c(o.escrowDrops), escrow_property_tax: "4800.00" },
    });
  return {
    ...row,
    budget: {
      ...b,
      local_costs: c(localCosts),
      spending_lines: c(total + localCosts - Math.round(Number(b.income_taxes) * 100)),
      total: c(total + localCosts),
    },
    trace,
  };
}

test("an escrow property tax replaces the calculated one: Housing has it once, Taxes keep theirs", () => {
  const y = yearCosts(homeTaxRow({ atHome: 120059, escrowDrops: 120059 }))!;
  expect(y.lines.propertyTax).toBe(0);
  expect(y.buckets.housing).toBe(90077); // mortgage + escrow (its property tax inside)
  expect(y.lines.assetTaxes).toBe(4001);
  expect(y.buckets.taxes).toBe(y.lines.federal + y.lines.stateLocal + 4001);
  expect(Object.values(y.buckets).reduce((a, v) => a + v, 0)).toBe(y.total);
});

test("the home's tax in years away from it is in Housing, not Taxes", () => {
  const y = yearCosts(homeTaxRow({ away: 98765 }))!;
  expect(y.lines.propertyTax).toBe(98765);
  expect(y.buckets.housing).toBe(90077 + 98765);
  expect(y.lines.assetTaxes).toBe(4001);
  expect(Object.values(y.buckets).reduce((a, v) => a + v, 0)).toBe(y.total);
});

test("away and with an escrow property tax: the escrow is the only property tax", () => {
  const y = yearCosts(homeTaxRow({ away: 98765, escrowDrops: 98765 }))!;
  expect(y.lines.propertyTax).toBe(0);
  expect(y.buckets.housing).toBe(90077);
  expect(y.lines.assetTaxes).toBe(4001);
  expect(Object.values(y.buckets).reduce((a, v) => a + v, 0)).toBe(y.total);
});

test("the cliff effect is a note inside Health care and is not in any total", () => {
  view();
  expect(text("costs-cliff")).toContain("Income-cliff effect inside Health care");
  expect(text("costs-cliff")).toContain("not added again");
  const t = sumCosts(ROWS, false);
  expect(t.cliffAca + t.cliffIrmaa).toBe(3 * (10001 + 5002));
});

test("the period buttons switch to a single year, and real dollars follow the page toggle", () => {
  const { unmount } = view();
  fireEvent.click(within(card()).getByRole("button", { name: "This year" }));
  expect(text("costs-total")).toContain("2026");
  expect(text("costs-total")).toContain(whole(yearCosts(ROWS[0])!.total));
  unmount();
  view({ real: true });
  expect(text("costs-total")).toContain("today's $");
  expect(text("costs-total")).toContain(whole(sumCosts(ROWS, true).total));
});

test("no warnings, no completeness caveat", () => {
  view();
  expect(screen.queryByTestId("costs-incomplete")).toBeNull();
  expect(screen.queryByRole("note")).toBeNull();
});

test("missing costs are listed and the total is flagged incomplete", () => {
  const rows = ROWS.map((r, i) => ({
    ...r,
    health_not_entered: i === 0 ? ["taxpayer working premium"] : [],
    unknown_costs: i === 2 ? ["home_property: property tax UNKNOWN"] : [],
  }));
  view({ result: { ...RES, rows } });
  expect(text("costs-incomplete")).toContain("Not everything is counted");
  expect(text("costs-not-entered")).toContain("Not entered, counted as $0");
  expect(text("costs-unknown")).toContain("property tax UNKNOWN");
  // One year without the problem is clean.
  fireEvent.click(within(card()).getByRole("button", { name: "First retired year" }));
  expect(screen.queryByTestId("costs-unknown")).toBeNull();
});

test("not-entered items are grouped by person", () => {
  const rows = ROWS.map((r, i) => ({
    ...r,
    health_not_entered:
      i === 0
        ? ["taxpayer working premium", "taxpayer working out_of_pocket", "spouse before_65 premium"]
        : [],
  }));
  view({ result: { ...RES, rows } });
  const items = within(screen.getByTestId("costs-not-entered")).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0]).toHaveTextContent("taxpayer, while working: premium, out_of_pocket");
});

test("a location without a timeline is a plain note: its tax is counted, nothing is flagged", () => {
  const scenario: Scenario = { ...SAMPLE, location: MCCALL, location_timeline: [] };
  view({ scenario });
  expect(screen.queryByTestId("costs-incomplete")).toBeNull();
  expect(text("costs-taxes")).not.toContain("not calculated");
  const note = screen.getByRole("note", { name: /timeline-from-location/ });
  expect(note).toHaveTextContent("state income tax and home property tax are included");
  expect(note).not.toHaveTextContent("⚠");
});

test("a home whose location has no property tax rate flags the card", () => {
  const noRate = { ...MCCALL, asset_taxes: { home_property_rate: null } };
  const scenario: Scenario = {
    ...SAMPLE,
    location: noRate,
    locations: [noRate],
    location_timeline: [],
    home: { value: "500000.00", location_id: MCCALL.id },
  };
  view({ scenario });
  expect(text("costs-incomplete")).toContain("Not everything is counted");
  expect(screen.getByRole("note", { name: /home-tax-not-calculated/ })).toHaveTextContent("⚠");
});

test("show the math names the formula and the year count", () => {
  view();
  expect(card().querySelector("details")).toHaveTextContent(
    "Living + Health care + Housing + Taxes + Other",
  );
  expect(card().querySelector("details")).toHaveTextContent("3 years");
});

test("a result without budgets renders nothing", () => {
  const rows = ROWS.map((r) => ({ ...r, budget: null }));
  const { container } = view({ result: { ...RES, rows } });
  expect(container).toBeEmptyDOMElement();
});
