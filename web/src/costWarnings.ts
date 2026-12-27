import type { LocationProfile, Scenario } from "./api";

/** Notices about costs the engine leaves out or counts twice. They only read the inputs, and each
 * disappears when the input that causes it changes. The engine behaviour behind them is listed in
 * `_bmad-output/ux-audit/major-costs.md` (T3, Ho1, Ho2, Ho3). */
export interface CostNotice {
  key:
    | "location-no-timeline"
    | "home-tax-not-calculated"
    | "escrow-double-count"
    | "escrow-after-payoff";
  text: string;
  /** A second sentence: what to do about it. */
  detail?: string;
  /** The input tab that holds the fields. */
  tab: "locations" | "mortgage";
}

const placeName = (p: LocationProfile | null | undefined, fallback: string) =>
  p ? p.name || p.id : fallback;

/** "2026–2027, 2035–2039" from a sorted list of years. */
function yearRanges(years: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < years.length;) {
    let j = i;
    while (j + 1 < years.length && years[j + 1] === years[j] + 1) j++;
    out.push(j > i ? `${years[i]}–${years[j]}` : `${years[i]}`);
    i = j + 1;
  }
  return out.join(", ");
}

/** The engine runs local income tax and the home's property tax only in years when a timeline
 * segment is in force, and the property tax only when that segment is at the home's location. */
export function locationNotice(s: Scenario): CostNotice | null {
  if (!s.location || (s.location_timeline ?? []).length > 0 || s.domicile_state_id) return null;
  return {
    key: "location-no-timeline",
    text: `${placeName(s.location, "Your location")} is your location for Medicaid and inheritance rules, but local income tax and home property tax are not calculated without a location timeline.`,
    detail:
      "Add it to the timeline from the start year. Setting “State of domicile” also charges that state’s income tax, but it is meant for people living abroad.",
    tab: "locations",
  };
}

/** The last projected year: the end year, else the last death (the engine's `horizon_end`). */
function horizonEnd(s: Scenario): number {
  const people = [s.taxpayer, ...(s.spouse ? [s.spouse] : [])];
  const deaths = people.map(
    (p) => p.death_year ?? Number(p.birth_date.slice(0, 4)) + p.life_expectancy,
  );
  const last = Math.max(...deaths);
  if (s.end_year === null) return last;
  return people.every((p) => p.death_year != null) ? Math.min(s.end_year, last) : s.end_year;
}

/** Years the home is owned and the household is not at its location (no property tax charged). */
function homeUntaxedYears(s: Scenario): number[] {
  const home = s.home;
  if (!home) return [];
  const timeline = [...(s.location_timeline ?? [])].sort((a, b) => a.start_year - b.start_year);
  const years: number[] = [];
  const last = Math.min(horizonEnd(s), (home.sold_year ?? Infinity) - 1);
  for (let y = s.start_year; y <= last; y++) {
    const seg = timeline.filter((t) => t.start_year <= y).at(-1);
    if (seg?.location_id !== home.location_id) years.push(y);
  }
  return years;
}

/** The last calendar year with a mortgage payment (the schedule starts in the plan's first year). */
function lastPaymentYear(s: Scenario): number | null {
  const m = s.mortgage;
  if (!m || m.remaining_months < 1) return null;
  const scheduled = s.start_year + Math.ceil(m.remaining_months / 12) - 1;
  return m.policy === "payoff" && m.payoff_year != null
    ? Math.min(scheduled, m.payoff_year)
    : scheduled;
}

const hasRate = (p: LocationProfile | undefined) => {
  const at = p?.asset_taxes ?? {};
  return at.home_property_rate != null || at.home_multiplier != null;
};

export function housingNotices(s: Scenario): CostNotice[] {
  const out: CostNotice[] = [];
  const untaxed = homeUntaxedYears(s);
  if (s.home && untaxed.length > 0)
    out.push({
      key: "home-tax-not-calculated",
      text: `Property tax is not calculated in these years: ${yearRanges(untaxed)}.`,
      detail:
        "The home’s property tax is charged only in years when your Locations timeline puts you at the home’s location.",
      tab: "locations",
    });

  const m = s.mortgage;
  const homeProfile = s.home
    ? [s.location, ...(s.locations ?? [])].find((p) => p?.id === s.home!.location_id)
    : undefined;
  const end = horizonEnd(s);
  const ownedEnd = Math.min(end, (s.home?.sold_year ?? Infinity) - 1);
  const taxedYears = s.home ? Math.max(0, ownedEnd - s.start_year + 1) - untaxed.length : 0;
  if (
    m &&
    Number(m.escrow_property_tax ?? 0) > 0 &&
    s.home &&
    hasRate(homeProfile ?? undefined) &&
    taxedYears > 0
  )
    out.push({
      key: "escrow-double-count",
      text: `Your mortgage escrow includes property tax, and the planner also calculates property tax on your home in ${placeName(homeProfile, "its location")}, so both are charged.`,
      detail:
        "To count it once, set “of which property tax” to 0 (the escrow then covers insurance only) or remove the home.",
      tab: "mortgage",
    });

  const last = lastPaymentYear(s);
  if (m && last !== null && Number(m.escrow_annual ?? 0) > 0 && last < end)
    out.push({
      key: "escrow-after-payoff",
      text: `The mortgage’s last payment is in ${last}, but escrow keeps being charged from ${last + 1} to ${end}. The planner does not end it at payoff yet.`,
      detail: "Check whether you still pay property tax and insurance through escrow after that.",
      tab: "mortgage",
    });
  return out;
}
