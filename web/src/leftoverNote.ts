import type { YearRow } from "./api";
import { money } from "./format";

const num = (v: string | undefined) => Number(v ?? 0);

/** The yearly amount, averaged over the years that have one ("about $X a year"). */
function average(rows: YearRow[], pick: (r: YearRow) => number): number {
  const years = rows.filter((r) => pick(r) > 0);
  return years.length ? years.reduce((n, r) => n + pick(r), 0) / years.length : 0;
}

const SOURCE_LABELS: Record<string, string> = {
  surplus: "surplus",
  sale_proceeds: "sale proceeds",
  social_security: "Social Security",
};

/** Plain sentences on where income left over goes, for the Overview: the rule while working, what
 * a non-working surplus does, and every deposit made because of a reinvest option. Nominal dollars. */
export function leftoverLines(rows: YearRow[]): string[] {
  const lines: string[] = [];
  const working = rows.some((r) => Object.values(r.working).some(Boolean));
  const leftover = average(rows, (r) => num(r.leftover_spent));
  if (working) {
    lines.push(
      `While working, income left after tax, contributions and planned spending${
        leftover > 0 ? ` (about ${money(Math.round(leftover))} a year)` : ""
      } is spent. To invest more, enter a yearly contribution on an account.`,
    );
  }
  const surplusYears = rows.filter((r) => num(r.surplus_spent) > 0);
  const surplus = average(rows, (r) => num(r.surplus_spent));
  if (surplus > 0) {
    lines.push(
      `After retirement, surplus above spending (about ${money(Math.round(surplus))} a year, in ${
        surplusYears.length
      } years) is spent. Turn on "Reinvest surplus" to invest it.`,
    );
  }
  const by: Record<string, number> = {};
  for (const r of rows) {
    for (const [k, v] of Object.entries(r.reinvested_by_source ?? {}))
      by[k] = (by[k] ?? 0) + num(v);
  }
  const parts = Object.entries(by)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${money(Math.round(v))} of ${SOURCE_LABELS[k] ?? k}`);
  if (parts.length) lines.push(`Reinvested because of your settings: ${parts.join(", ")}.`);
  return lines;
}
