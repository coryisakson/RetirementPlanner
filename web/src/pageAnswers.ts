import type { ProjectionResult } from "./api";
import { money, percent } from "./format";
import { KIND_LABELS } from "./labels";
import { shortfallLabel } from "./shortfall";

/** The one-sentence answer that opens each results page (UX review P1), built only from figures
 * the page already holds. Each describes the projection on screen; none recommends anything. */

/** Years as runs: [2035, 2041, 2042, 2043] -> "2035, 2041–2043". */
export function yearSpans(list: number[]): string {
  const sorted = [...new Set(list)].sort((a, b) => a - b);
  const spans: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
    spans.push(start === sorted[i] ? String(start) : `${start}–${sorted[i]}`);
  }
  return spans.join(", ");
}

const units = (real: boolean) => (real ? "start-year dollars" : "nominal dollars");

/** "Jordan", "Jordan and Riley", "Jordan, Riley and Sam". */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Year by year: is spending covered, and where the detail is. */
export function projectionAnswer(result: ProjectionResult): string {
  const short = result.summary.shortfall_years;
  const lead =
    short.length > 0
      ? `${shortfallLabel(short)}: spending is not fully covered in those years.`
      : `Funded through ${result.end_year}: spending is covered in every year from ${result.start_year}.`;
  return `${lead} Each row below is one year; open a year to see its math.`;
}

/** Withdrawals: how much comes out of savings over the plan, and from which account types. */
export function withdrawalsAnswer(
  result: ProjectionResult,
  accounts: Map<string, { kind: string }>,
  real: boolean,
): string {
  const byKind = new Map<string, number>();
  let total = 0;
  for (const row of result.rows) {
    const scale = real ? Number(row.deflator) : 1;
    for (const w of row.withdrawals) {
      const amount = Number(w.amount) / scale;
      total += amount;
      const kind = accounts.get(w.account_id)?.kind ?? "";
      byKind.set(kind, (byKind.get(kind) ?? 0) + amount);
    }
  }
  if (Math.round(total) === 0)
    return "This projection takes nothing from savings: income covers spending in every year.";
  const shares = [...byKind.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([kind, v]) => `${percent(v / total, 0)} from ${KIND_LABELS[kind] ?? "other accounts"}`);
  return `From ${result.start_year} to ${result.end_year} the plan takes ${money(total)} from savings (${units(real)}): ${shares.join(", ")}.`;
}

/** Income waterfall: when income tax is due in retirement, and whether RMDs alone cause it. */
export function waterfallAnswer(result: ProjectionResult): string {
  const t = result.tax_outlook;
  const r = result.rmd_outlook;
  const tax =
    t.permanent_tax_year == null
      ? t.first_retired_year == null
        ? "Nobody retires inside the projection."
        : "You owe no income tax in any retired year."
      : t.taxed_until != null && t.taxed_until < result.end_year
        ? `From ${t.permanent_tax_year} you owe income tax every year; it stops after ${t.taxed_until}.`
        : `From ${t.permanent_tax_year} you owe income tax every year to the end of the plan.`;
  const rmd =
    r.first_rmd_year == null
      ? "No RMDs fall inside the plan."
      : r.threshold_year == null
        ? "RMDs alone never push you into tax."
        : `From ${r.threshold_year}, RMDs alone push your income past the tax-free amount.`;
  return `${tax} ${rmd}`;
}

/** Roth conversions: what this plan converts today. The optimizer's own result says the rest. */
export function rothAnswer(result: ProjectionResult, real: boolean): string {
  let total = 0;
  const years: number[] = [];
  for (const row of result.rows) {
    const v = Number(row.conversions);
    if (v <= 0) continue;
    years.push(row.year);
    total += real ? v / Number(row.deflator) : v;
  }
  if (years.length === 0)
    return "This plan converts nothing to Roth. The optimizer below searches for a conversion schedule that lowers lifetime tax.";
  return `This plan converts ${money(total)} to Roth in ${yearSpans(years)} (${units(real)}). The optimizer below searches for a better schedule.`;
}

/** Cliffs: the years over an income line that costs money, and the years just below one. "Near"
 * uses the same test as the count under the chart (headroom at or under the margin). */
export function cliffsAnswer(result: ProjectionResult, margin: number): string {
  const s = result.summary;
  const over: string[] = [];
  if (s.over_aca_cliff_years.length > 0)
    over.push(
      `${yearSpans(s.over_aca_cliff_years)} (ACA subsidy limit${Number(s.lifetime_aca_cliff_loss) === 0 ? ", no credit lost" : ""})`,
    );
  if ((s.over_aca_target_years ?? []).length > 0)
    over.push(`${yearSpans(s.over_aca_target_years!)} (your ACA cap)`);
  if (s.irmaa_years.length > 0) over.push(`${yearSpans(s.irmaa_years)} (Medicare surcharge)`);
  const near = result.rows
    .filter((r) =>
      r.cliffs.headroom.some((h) => h.headroom !== null && Number(h.headroom) <= margin),
    )
    .map((r) => r.year);
  return `Over an income line: ${over.length > 0 ? over.join("; ") : "none"}. Within ${money(margin)} below a line: ${near.length > 0 ? yearSpans(near) : "none"}.`;
}

/** Heirs: who receives how much after every tax, or why nothing is left. */
export function inheritanceAnswer(result: ProjectionResult, real: boolean): string {
  const inh = result.inheritance;
  if (!inh)
    return "No heirs entered: add heirs on Inputs › Estate to see what they receive after estate, inheritance and income tax.";
  if (inh.blocked.length > 0)
    return "What the heirs receive is not shown yet: a value it needs is unverified (see below).";
  const year = inh.events[inh.events.length - 1]?.year ?? result.end_year;
  const deflator = Number(result.rows.find((r) => r.year === year)?.deflator ?? 1);
  const names = [
    ...new Map(inh.events.flatMap((e) => e.heirs).map((h) => [h.heir_id, h.name])).values(),
  ];
  const who = joinNames(names) || "your heirs";
  const net = Number(real ? inh.net_to_heirs_real : inh.net_to_heirs);
  if (Math.round(net) <= 0) {
    // Savings ran out at the start of the unbroken run of short years ending at the death year
    // (the Overview's year), not necessarily in the death year itself.
    const short = new Set(result.summary.shortfall_years);
    let ranOut = short.has(year) ? year : NaN;
    while (short.has(ranOut - 1)) ranOut--;
    return Number.isNaN(ranOut)
      ? `Nothing is left for ${who} in ${year}.`
      : ranOut === year
        ? `Nothing is left for ${who} in ${year}: savings run out that year.`
        : `Nothing is left for ${who} in ${year}: savings run out in ${ranOut}.`;
  }
  const tax = Number(inh.tax_on_heirs) / (real ? deflator : 1);
  const verb = names.length === 1 ? "receives" : "receive";
  return `${who.charAt(0).toUpperCase()}${who.slice(1)} ${verb} ${money(net)} in ${year} after ${money(tax)} of tax (${units(real)}).`;
}

/** Version history: how many versions, and which one is on screen. */
export function historyAnswer(versions: { number: number }[], current: number): string {
  const latest = versions[versions.length - 1]?.number ?? current;
  const count = `${versions.length} saved version${versions.length === 1 ? "" : "s"}.`;
  return current === latest
    ? `${count} You are viewing version ${current}, the newest.`
    : `${count} You are viewing version ${current}; the newest is version ${latest}.`;
}
