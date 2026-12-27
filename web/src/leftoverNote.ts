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

/** One plain line on where income left over goes, for the Overview: what is spent while working
 * and after retirement, and every deposit made because of a reinvest option. Nominal dollars.
 * How to invest more lives on the line's tooltip and in the year table's column help. Null when
 * nothing is left over and nothing was reinvested. */
export function leftoverLine(rows: YearRow[]): string | null {
  const spent: string[] = [];
  const leftover = average(rows, (r) => num(r.leftover_spent));
  if (leftover > 0) spent.push(`about ${money(Math.round(leftover))} a year while working`);
  const surplus = average(rows, (r) => num(r.surplus_spent));
  if (surplus > 0) spent.push(`about ${money(Math.round(surplus))} a year after retirement`);
  const by: Record<string, number> = {};
  for (const r of rows) {
    for (const [k, v] of Object.entries(r.reinvested_by_source ?? {}))
      by[k] = (by[k] ?? 0) + num(v);
  }
  const parts = Object.entries(by)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${money(Math.round(v))} of ${SOURCE_LABELS[k] ?? k}`);
  const out: string[] = [];
  if (spent.length) out.push(`Income left over is spent, not invested: ${spent.join(", ")}.`);
  if (parts.length) out.push(`Reinvested because of your settings: ${parts.join(", ")}.`);
  return out.length ? out.join(" ") : null;
}

/** How to invest leftover income instead: the line's tooltip. */
export const LEFTOVER_HOW =
  'To invest more while working, enter a yearly contribution on an account; after retirement, turn on "Reinvest surplus" in the Active strategy bar.';
