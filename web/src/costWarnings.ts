import type { LocationProfile, LocationSegment, Scenario } from "./api";
import { money } from "./format";

/** Notes about how the planner counts housing and where you live. They only read the inputs,
 * and each disappears when the input that causes it changes. A "warn" note means a cost is left
 * out; an "info" note says how an input is used. */
export interface CostNotice {
  key:
    | "timeline-from-location"
    | "home-tax-not-calculated"
    | "escrow-replaces-home-tax"
    | "ownership-after-payoff";
  level: "warn" | "info";
  text: string;
  /** A second sentence: what to do about it. */
  detail?: string;
  /** The input tab that holds the fields. */
  tab: "locations" | "mortgage";
}

const placeName = (p: LocationProfile | null | undefined, fallback: string) =>
  p ? p.name || p.id : fallback;

/** The timeline the engine projects (`Scenario.with_tax_home`): the plan's location covers the
 * years before the first entry, so with no entries it is one entry with no end. */
export function effectiveTimeline(s: Scenario): LocationSegment[] {
  const t = [...(s.location_timeline ?? [])].sort((a, b) => a.start_year - b.start_year);
  if (!s.location || (t.length > 0 && t[0].start_year <= s.start_year)) return t;
  return [{ location_id: s.location.id, start_year: s.start_year }, ...t];
}

/** Start years used by more than one entry (entries run until the next one starts, so these
 * are the overlaps). */
export function overlappingYears(t: LocationSegment[]): number[] {
  const seen = new Set<number>();
  const twice = new Set<number>();
  for (const seg of t) (seen.has(seg.start_year) ? twice : seen).add(seg.start_year);
  return [...twice].sort((a, b) => a - b);
}

export const OVERLAP_TEXT = (year: number) =>
  `Two entries start in ${year}. Entries cannot overlap: change one start year or remove one.`;

/** How the plan's location fills the years the timeline leaves open (null: it leaves none). */
export function locationNotice(s: Scenario): CostNotice | null {
  const t = s.location_timeline ?? [];
  const first = Math.min(...t.map((x) => x.start_year));
  if (!s.location || (t.length > 0 && first <= s.start_year)) return null;
  const where = placeName(s.location, "Your location");
  return {
    key: "timeline-from-location",
    level: "info",
    text:
      t.length === 0
        ? `No timeline entered: ${where} counts as where you live from ${s.start_year}, with no end date. Its state income tax and home property tax are included.`
        : `Before ${first}, ${where} counts as where you live (from ${s.start_year}). Its state income tax and home property tax are included in those years.`,
    tab: "locations",
  };
}

/** The last projected year: the end year, else the last death (the engine's `horizon_end`). */
/** The plan's last year as an input bound; undefined while it cannot be told (no birth date). */
export function planEnd(s: Scenario): number | undefined {
  const people = [s.taxpayer, ...(s.spouse ? [s.spouse] : [])];
  if (people.some((p) => !/^\d{4}/.test(p.birth_date ?? ""))) return undefined;
  const end = horizonEnd(s);
  return Number.isFinite(end) && end >= s.start_year ? end : undefined;
}

export function horizonEnd(s: Scenario): number {
  const people = [s.taxpayer, ...(s.spouse ? [s.spouse] : [])];
  const deaths = people.map(
    (p) => p.death_year ?? Number(p.birth_date.slice(0, 4)) + p.life_expectancy,
  );
  const last = Math.max(...deaths);
  if (s.end_year === null) return last;
  return people.every((p) => p.death_year != null) ? Math.min(s.end_year, last) : s.end_year;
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

/** Whether the profile can price a home's property tax (a rate, or a Grundsteuer with its
 * Messbetrag). */
const canTax = (p: LocationProfile | undefined) => {
  const at = p?.asset_taxes ?? {};
  return (
    at.home_property_rate != null || (at.home_multiplier != null && at.home_base_amount != null)
  );
};

export function housingNotices(s: Scenario): CostNotice[] {
  const out: CostNotice[] = [];
  const m = s.mortgage;
  const escrowTax = Number(m?.escrow_property_tax ?? 0);
  const homeProfile = s.home
    ? [s.location, ...(s.locations ?? [])].find((p) => p?.id === s.home!.location_id)
    : undefined;

  if (s.home && escrowTax > 0)
    out.push({
      key: "escrow-replaces-home-tax",
      level: "info",
      text: `Property tax is counted once: your escrow’s property tax (${money(escrowTax)} a year) is used as the home’s property tax, so the planner does not add its own calculation.`,
      tab: "mortgage",
    });
  else if (s.home && !canTax(homeProfile ?? undefined))
    out.push({
      key: "home-tax-not-calculated",
      level: "warn",
      text: `Property tax on your home is not calculated: ${placeName(homeProfile, s.home.location_id)} has no property tax rate.`,
      detail:
        "Enter the rate in that location’s profile, or enter your yearly bill as the escrow’s property tax.",
      tab: "mortgage",
    });

  const last = lastPaymentYear(s);
  const end = horizonEnd(s);
  if (m && last !== null && Number(m.escrow_annual ?? 0) > 0 && last < end)
    out.push({
      key: "ownership-after-payoff",
      level: "info",
      text: `After the last mortgage payment in ${last}, the property tax and insurance in the escrow are still charged, from ${last + 1} on, as ownership costs.`,
      tab: "mortgage",
    });
  return out;
}
