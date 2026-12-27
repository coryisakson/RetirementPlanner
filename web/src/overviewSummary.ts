import type { ProjectionResult } from "./api";
import { money } from "./format";

/** The Overview's answer: does the money last, and if not, from when and by how much. Built only
 * from figures the client already holds. It is the one place below the header that states the
 * funded status; the hero figures (heirs, income tax) are not repeated in it. It describes the
 * projection; it makes no recommendation. */
export interface OverviewAnswer {
  /** Whether every projected year is covered. */
  funded: boolean;
  text: string;
}

/** "2065", "2064–2065", or "3 years from 2050 (not every year)". */
function span(years: number[]): string {
  const first = years[0];
  const last = years[years.length - 1];
  const unbroken = years.every((y, i) => i === 0 || y === years[i - 1] + 1);
  if (!unbroken) return `${years.length} years from ${first} (not every year)`;
  return first === last ? String(first) : `${first}–${last}`;
}

/** The balance chart's text answer, so the page reads without the chart: when savings peak, and
 * when they run out or what is left at the end. Null without rows. */
export function balanceLine(result: ProjectionResult, real: boolean): string | null {
  const points = result.rows.map((r) => ({
    year: r.year,
    total: Number(r.end_total) / (real ? Number(r.deflator) : 1),
  }));
  if (points.length === 0) return null;
  const peak = points.reduce((a, b) => (b.total > a.total ? b : a));
  const units = real ? "start-year $" : "nominal $";
  const empty = points.find((p) => Math.round(p.total) <= 0);
  const last = points[points.length - 1];
  const high =
    peak === points[0]
      ? `Savings are highest at the end of ${peak.year} (${money(Math.round(peak.total))})`
      : `Savings peak at ${money(Math.round(peak.total))} in ${peak.year}`;
  const end = empty
    ? `run out in ${empty.year}`
    : `end at ${money(Math.round(last.total))} in ${last.year}`;
  return `${high} and ${end} (${units}).`;
}

export function overviewAnswer(result: ProjectionResult, real: boolean): OverviewAnswer {
  const years = [...result.summary.shortfall_years].sort((a, b) => a - b);
  if (years.length === 0)
    return {
      funded: true,
      text: `Funded through ${result.end_year}: spending is covered in every year.`,
    };
  const short = result.rows
    .filter((r) => years.includes(r.year))
    .reduce((sum, r) => sum + Number(r.shortfall) / (real ? Number(r.deflator) : 1), 0);
  const amount = `${money(Math.round(short))} (${real ? "start-year $" : "nominal $"})`;
  const lead =
    years[0] > result.start_year
      ? `Money lasts to ${years[0] - 1}; short`
      : "Short from the first year:";
  return { funded: false, text: `${lead} ${amount} in ${span(years)}.` };
}
