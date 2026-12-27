import { expect, test } from "vitest";
import type { LocationProfile, MortgagePlan, Scenario } from "./api";
import { housingNotices, locationNotice } from "./costWarnings";
import { MCCALL, SAMPLE } from "./testFixtures";

// major-costs.md §3.3 / §4.3, on synthetic plans. The engine side of each claim was reproduced
// before these notices were written: Ho1a (no tax without a timeline), Ho2 (escrow + home tax),
// Ho3a (escrow after payoff), T3 (no local tax without a timeline).

const RATE = { value: "0.0047", source: "official-source-rate", verified: "2026-11-30" };
const WITH_RATE: LocationProfile = { ...MCCALL, asset_taxes: { home_property_rate: RATE } };
const NO_RATE: LocationProfile = { ...MCCALL, asset_taxes: { home_property_rate: null } };

const HOME = { value: "500000.00", location_id: MCCALL.id };
const MORTGAGE: MortgagePlan = {
  balance: "200000.00",
  annual_rate: "0.06",
  monthly_payment: "1500.00",
  remaining_months: 240,
  escrow_annual: "7200.00",
  escrow_property_tax: "4800.00",
  policy: "keep",
};
const TIMELINE = [{ location_id: MCCALL.id, start_year: 2026 }];

function plan(over: Partial<Scenario> = {}): Scenario {
  return {
    ...SAMPLE,
    start_year: 2026,
    end_year: 2065,
    location: WITH_RATE,
    locations: [WITH_RATE],
    location_timeline: [],
    domicile_state_id: null,
    ...over,
  };
}

const keys = (s: Scenario) => housingNotices(s).map((n) => n.key);

// --- W6: location without a timeline (T3) --------------------------------------------------

test("a location with no timeline and no domicile says what is and is not calculated", () => {
  const n = locationNotice(plan());
  expect(n).not.toBeNull();
  expect(n!.text).toContain("McCall, Idaho");
  expect(n!.text).toContain("Medicaid");
  expect(n!.text).toContain("not calculated without a location timeline");
  // The cheap workaround is named, framed as a stopgap.
  expect(n!.detail).toContain("State of domicile");
  expect(n!.tab).toBe("locations");
});

test("the location notice goes away with a timeline, a domicile state or no location", () => {
  expect(locationNotice(plan({ location_timeline: TIMELINE }))).toBeNull();
  expect(locationNotice(plan({ domicile_state_id: MCCALL.id }))).toBeNull();
  expect(locationNotice(plan({ location: null, locations: [] }))).toBeNull();
});

// --- Ho1: the home's property tax needs a timeline year at its location ---------------------

test("a home with no timeline: property tax is not calculated in any year", () => {
  const [n] = housingNotices(plan({ home: HOME }));
  expect(n.key).toBe("home-tax-not-calculated");
  expect(n.text).toContain("Property tax is not calculated in these years");
  expect(n.text).toContain("2026–2065");
});

test("no home notice when the timeline puts the household at the home all years", () => {
  expect(keys(plan({ home: HOME, location_timeline: TIMELINE }))).not.toContain(
    "home-tax-not-calculated",
  );
});

test("years at another location, before the first segment, or after the sale are listed exactly", () => {
  const away = [
    { location_id: MCCALL.id, start_year: 2028 },
    { location_id: "it-sulmona", start_year: 2035 },
    { location_id: MCCALL.id, start_year: 2040 },
  ];
  const [n] = housingNotices(
    plan({ home: { ...HOME, sold_year: 2045 }, location_timeline: away, end_year: 2065 }),
  );
  // 2026-2027 (before the first segment) and 2035-2039 (abroad); 2045 on is after the sale.
  expect(n.text).toContain("2026–2027, 2035–2039");
  expect(n.text).not.toContain("2040");
});

test("with no end year the plan runs to the last life expectancy, as the engine does", () => {
  const s = plan({ home: HOME, end_year: null });
  const last = Math.max(
    ...[s.taxpayer, s.spouse!].map((p) => Number(p.birth_date.slice(0, 4)) + p.life_expectancy),
  );
  expect(housingNotices(s)[0].text).toContain(`2026–${last}`);
});

test("no home, no home notice", () => {
  expect(keys(plan())).toEqual([]);
});

// --- Ho2: escrow property tax and the calculated home tax ----------------------------------

test("escrow property tax and a calculated home tax warn about the double count", () => {
  const s = plan({ home: HOME, location_timeline: TIMELINE, mortgage: MORTGAGE });
  const n = housingNotices(s).find((x) => x.key === "escrow-double-count");
  expect(n).toBeDefined();
  expect(n!.text).toContain("McCall, Idaho");
  expect(n!.text).toContain("both");
  expect(n!.tab).toBe("mortgage");
});

test("the double-count notice disappears with the inputs that cause it", () => {
  const base = { home: HOME, location_timeline: TIMELINE, mortgage: MORTGAGE };
  expect(keys(plan(base))).toContain("escrow-double-count");
  // escrow property tax set to 0
  expect(
    keys(plan({ ...base, mortgage: { ...MORTGAGE, escrow_property_tax: "0.00" } })),
  ).not.toContain("escrow-double-count");
  // no home
  expect(keys(plan({ ...base, home: null }))).not.toContain("escrow-double-count");
  // no timeline year at the home: no calculated tax to double
  expect(keys(plan({ ...base, location_timeline: [] }))).not.toContain("escrow-double-count");
  // the home's location has no rate, so nothing is calculated
  expect(keys(plan({ ...base, location: NO_RATE, locations: [NO_RATE] }))).not.toContain(
    "escrow-double-count",
  );
});

test("no double-count notice when the home is sold before any taxed year", () => {
  const base = { home: HOME, location_timeline: TIMELINE, mortgage: MORTGAGE };
  const first = plan(base).start_year;
  expect(keys(plan({ ...base, home: { ...HOME, sold_year: first } }))).not.toContain(
    "escrow-double-count",
  );
});

// --- Ho3a: escrow after the last payment ---------------------------------------------------

test("escrow keeps being charged after the last payment: the notice says from when", () => {
  const s = plan({ mortgage: { ...MORTGAGE, balance: "30000.00", remaining_months: 24 } });
  const n = housingNotices(s).find((x) => x.key === "escrow-after-payoff");
  expect(n).toBeDefined();
  expect(n!.text).toContain("2027"); // last payment
  expect(n!.text).toContain("2028"); // first year of escrow alone
  expect(n!.text).toContain("2065");
  expect(n!.tab).toBe("mortgage");
});

test("a loan that ends in the last month of a year still charges escrow the year after", () => {
  const s = plan({ mortgage: { ...MORTGAGE, remaining_months: 12 } });
  expect(housingNotices(s).find((x) => x.key === "escrow-after-payoff")!.text).toContain("2027");
});

test("the post-payoff notice disappears when the loan outlasts the plan or there is no escrow", () => {
  expect(keys(plan({ mortgage: { ...MORTGAGE, remaining_months: 240 } }))).toContain(
    "escrow-after-payoff",
  ); // 2045 < 2065
  expect(keys(plan({ mortgage: { ...MORTGAGE, remaining_months: 480 } }))).not.toContain(
    "escrow-after-payoff",
  ); // 2065 = horizon
  expect(
    keys(plan({ mortgage: { ...MORTGAGE, remaining_months: 24, escrow_annual: "0.00" } })),
  ).not.toContain("escrow-after-payoff");
  expect(keys(plan({ mortgage: null }))).toEqual([]);
});

test("a pay-off year ends the loan earlier than the schedule", () => {
  const s = plan({
    mortgage: { ...MORTGAGE, remaining_months: 480, policy: "payoff", payoff_year: 2040 },
  });
  expect(housingNotices(s).find((x) => x.key === "escrow-after-payoff")!.text).toContain("2040");
});
