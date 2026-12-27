import { expect, test } from "vitest";
import type { LocationProfile, MortgagePlan, Scenario } from "./api";
import {
  effectiveTimeline,
  housingNotices,
  locationNotice,
  OVERLAP_TEXT,
  overlappingYears,
} from "./costWarnings";
import { MCCALL, SAMPLE } from "./testFixtures";

// major-costs.md §3.3 / §4.3, on synthetic plans, after the fix: a location is a tax home with
// no end (T3), the home's tax is charged every owned year (Ho1), an escrow property tax replaces
// the calculated one (Ho2), and tax and insurance stay after payoff (Ho3a). The engine side is in
// tests/test_housing_tax_home.py.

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

// --- T3: the plan location is one open-ended entry --------------------------------------------

test("no timeline: the location counts from the start year with no end, as a plain note", () => {
  const n = locationNotice(plan());
  expect(n).not.toBeNull();
  expect(n!.level).toBe("info");
  expect(n!.text).toContain("McCall, Idaho counts as where you live from 2026, with no end date");
  expect(n!.text).toContain("state income tax and home property tax are included");
  expect(n!.tab).toBe("locations");
});

test("a timeline that starts late: the location fills the years before it", () => {
  const n = locationNotice(
    plan({ location_timeline: [{ location_id: "it-sulmona", start_year: 2035 }] }),
  );
  expect(n!.text).toContain("Before 2035, McCall, Idaho counts as where you live");
});

test("the location note goes away with a timeline from the start or no location", () => {
  expect(locationNotice(plan({ location_timeline: TIMELINE }))).toBeNull();
  expect(locationNotice(plan({ location: null, locations: [] }))).toBeNull();
});

test("effectiveTimeline matches the engine's with_tax_home", () => {
  expect(effectiveTimeline(plan())).toEqual(TIMELINE);
  const late = [{ location_id: "it-sulmona", start_year: 2035 }];
  expect(effectiveTimeline(plan({ location_timeline: late }))).toEqual([...TIMELINE, ...late]);
  expect(effectiveTimeline(plan({ location_timeline: TIMELINE }))).toEqual(TIMELINE);
  expect(effectiveTimeline(plan({ location: null }))).toEqual([]);
});

test("entries in the same year overlap and get the plain message", () => {
  const t = [
    { location_id: MCCALL.id, start_year: 2030 },
    { location_id: "it-sulmona", start_year: 2030 },
    { location_id: MCCALL.id, start_year: 2040 },
  ];
  expect(overlappingYears(t)).toEqual([2030]);
  expect(overlappingYears(TIMELINE)).toEqual([]);
  expect(OVERLAP_TEXT(2030)).toBe(
    "Two entries start in 2030. Entries cannot overlap: change one start year or remove one.",
  );
});

// --- Ho1: the home's tax is calculated in every owned year ------------------------------------

test("a home at a location with a rate: no warning, with or without a timeline", () => {
  expect(keys(plan({ home: HOME }))).toEqual([]);
  expect(keys(plan({ home: HOME, location_timeline: TIMELINE }))).toEqual([]);
});

test("a home at a location with no rate is warned about, unless the escrow gives the bill", () => {
  const s = plan({ home: HOME, location: NO_RATE, locations: [NO_RATE] });
  const [n] = housingNotices(s);
  expect(n.key).toBe("home-tax-not-calculated");
  expect(n.level).toBe("warn");
  expect(n.text).toContain("McCall, Idaho has no property tax rate");
  expect(keys({ ...s, mortgage: MORTGAGE })).not.toContain("home-tax-not-calculated");
});

test("a Grundsteuer needs its Messbetrag to be calculated", () => {
  const hebesatz = { value: "1.65", source: "official-source-x", verified: "2026-11-30" };
  const p = (base: string | null): LocationProfile => ({
    ...MCCALL,
    asset_taxes: { home_multiplier: hebesatz, home_base_amount: base },
  });
  expect(keys(plan({ home: HOME, location: p(null), locations: [p(null)] }))).toContain(
    "home-tax-not-calculated",
  );
  expect(keys(plan({ home: HOME, location: p("250.00"), locations: [p("250.00")] }))).toEqual([]);
});

test("no home, no home notice", () => {
  expect(keys(plan())).toEqual([]);
});

// --- Ho2: the escrow's property tax replaces the calculated one -------------------------------

test("an escrow property tax with a home says it is the one property tax", () => {
  const s = plan({ home: HOME, location_timeline: TIMELINE, mortgage: MORTGAGE });
  const n = housingNotices(s).find((x) => x.key === "escrow-replaces-home-tax");
  expect(n).toBeDefined();
  expect(n!.level).toBe("info");
  expect(n!.text).toContain("counted once");
  expect(n!.text).toContain("$4,800");
  expect(n!.tab).toBe("mortgage");
});

test("the escrow note goes away with no escrow tax or no home", () => {
  const base = { home: HOME, mortgage: MORTGAGE };
  expect(
    keys(plan({ ...base, mortgage: { ...MORTGAGE, escrow_property_tax: "0.00" } })),
  ).not.toContain("escrow-replaces-home-tax");
  expect(keys(plan({ ...base, home: null }))).not.toContain("escrow-replaces-home-tax");
});

// --- Ho3a: after the last payment, tax and insurance are ownership costs ----------------------

test("after the last payment the note says tax and insurance continue as ownership costs", () => {
  const s = plan({ mortgage: { ...MORTGAGE, balance: "30000.00", remaining_months: 24 } });
  const n = housingNotices(s).find((x) => x.key === "ownership-after-payoff");
  expect(n).toBeDefined();
  expect(n!.level).toBe("info");
  expect(n!.text).toContain("last mortgage payment in 2027");
  expect(n!.text).toContain("from 2028 on, as ownership costs");
  expect(n!.tab).toBe("mortgage");
});

test("a loan that ends in the last month of a year has its last payment that year", () => {
  const s = plan({ mortgage: { ...MORTGAGE, remaining_months: 12 } });
  expect(housingNotices(s).find((x) => x.key === "ownership-after-payoff")!.text).toContain("2027");
});

test("the ownership note goes away when the loan outlasts the plan or there is no escrow", () => {
  expect(keys(plan({ mortgage: { ...MORTGAGE, remaining_months: 240 } }))).toContain(
    "ownership-after-payoff",
  ); // 2045 < 2065
  expect(keys(plan({ mortgage: { ...MORTGAGE, remaining_months: 480 } }))).not.toContain(
    "ownership-after-payoff",
  ); // 2065 = horizon
  expect(
    keys(plan({ mortgage: { ...MORTGAGE, remaining_months: 24, escrow_annual: "0.00" } })),
  ).not.toContain("ownership-after-payoff");
  expect(keys(plan({ mortgage: null }))).toEqual([]);
});

test("a pay-off year ends the loan earlier than the schedule", () => {
  const s = plan({
    mortgage: { ...MORTGAGE, remaining_months: 480, policy: "payoff", payoff_year: 2040 },
  });
  expect(housingNotices(s).find((x) => x.key === "ownership-after-payoff")!.text).toContain("2040");
});
