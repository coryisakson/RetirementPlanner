import type { BudgetYear, ProjectionResult, YearRow } from "./api";

export interface BudgetColumn {
  label: string;
  row: YearRow;
}

/** The years the Yearly costs table shows, from the result's own rows: this year, the first
 * retired year (nobody working) and the first year everyone is 65 or older. A year that does
 * not exist is left out, and a year that is two of these shows once, under both names. */
export function budgetColumns(
  result: ProjectionResult,
  today = new Date().getFullYear(),
): BudgetColumn[] {
  const rows = result.rows.filter((r) => r.budget);
  const named: [string, YearRow | undefined][] = [
    ["This year", rows.find((r) => r.year === today) ?? rows[0]],
    ["First retired year", rows.find((r) => Object.values(r.working).every((w) => !w))],
    ["First year all 65+", rows.find((r) => Object.values(r.ages).every((a) => a >= 65))],
  ];
  const out: BudgetColumn[] = [];
  for (const [label, row] of named) {
    if (!row) continue;
    const same = out.find((c) => c.row.year === row.year);
    if (same) same.label += ` / ${label.toLowerCase()}`;
    else out.push({ label, row });
  }
  return out;
}

/** The five cost buckets of `_bmad-output/ux-audit/major-costs.md` §6.1, in display order. */
export const BUCKETS = ["living", "health", "housing", "taxes", "other"] as const;
export type Bucket = (typeof BUCKETS)[number];

export const BUCKET_LABEL: Record<Bucket, string> = {
  living: "Living",
  health: "Health care",
  housing: "Housing",
  taxes: "Taxes",
  other: "Other",
};

/** One year's costs in whole cents, nominal. Each line sits in exactly one bucket, and the
 * buckets add up to `budget.total` of the row. */
export interface YearCosts {
  year: number;
  deflator: number;
  buckets: Record<Bucket, number>;
  /** The ↳ lines, by key. */
  lines: Record<string, number>;
  total: number;
  /** Income-cliff effect inside Health care (shown, never added). */
  cliffAca: number;
  cliffIrmaa: number;
}

const cents = (v: string | number | null | undefined): number => Math.round(Number(v ?? 0) * 100);

/** For a result stored before the engine's budget splits (major-costs S9): property tax on the
 * home and on a foreign home, as charged: the `asset_taxes` trace entry (living at the home)
 * plus `home_property_away` (living elsewhere), less what `home_property_in_escrow` dropped
 * because the escrow's tax replaces it (that one is already in Housing with the escrow). The
 * per-property taxes of other properties stay in Taxes there. */
function homePropertyTax(row: YearRow): number {
  const line = (step: string, key: string) =>
    cents(row.trace.find((t) => t.step === step)?.lines?.[key]);
  return (
    line("asset_taxes", "home_property") +
    line("asset_taxes", "foreign_property") +
    line("home_property_away", "property_tax") -
    line("home_property_in_escrow", "calculated_property_tax")
  );
}

/** The engine's splits of a budget (S9), in cents; null for a budget stored before them. */
function splits(b: BudgetYear) {
  if (b.property_tax == null || b.wealth_tax == null || b.health_abroad == null) return null;
  return {
    propertyTax: cents(b.property_tax),
    wealthTax: cents(b.wealth_tax),
    abroad: cents(b.health_abroad),
    escrow: cents(b.escrow),
    escrowTax: cents(b.escrow_property_tax),
  };
}

/** The five buckets of one budget (a year, or the engine's lifetime sum) in cents. Property
 * tax is Housing and wealth tax is Taxes. Null without the engine's splits. */
export function budgetBuckets(b: BudgetYear | null | undefined): Record<Bucket, number> | null {
  const s = b ? splits(b) : null;
  if (!b || !s) return null;
  return {
    living: cents(b.living),
    health: cents(b.health_premiums) + cents(b.out_of_pocket) + s.abroad,
    housing: cents(b.housing) + s.propertyTax,
    taxes: cents(b.income_taxes) + s.wealthTax,
    other: cents(b.one_off) + cents(b.inheritance_tax),
  };
}

/** Regroup a result row's budget into the five buckets. Null for a result without a budget. */
export function yearCosts(row: YearRow): YearCosts | null {
  const b = row.budget;
  if (!b) return null;
  const s = splits(b);
  const premiums = cents(b.health_premiums);
  const entered = cents(row.health_premiums?.employer) + cents(row.health_premiums?.extra);
  const outOfPocket = cents(b.out_of_pocket);
  const abroad = s ? s.abroad : cents(row.local_health_cost);
  const propertyTax = s ? s.propertyTax : homePropertyTax(row);
  const housingBase = cents(b.housing);
  const assetTaxRest = s ? s.wealthTax : cents(b.local_costs) - abroad - propertyTax;
  const incomeTaxes = cents(b.income_taxes);
  const federal = cents(row.federal_tax);
  const buckets: Record<Bucket, number> = {
    living: cents(b.living),
    health: premiums + outOfPocket + abroad,
    housing: housingBase + propertyTax,
    taxes: incomeTaxes + assetTaxRest,
    other: cents(b.one_off) + cents(b.inheritance_tax),
  };
  const mg = row.mortgage;
  const fromRow = mg ? cents(mg.interest) + cents(mg.principal) + cents(mg.payoff) : 0;
  const mortgage = s ? housingBase - s.escrow : fromRow;
  return {
    year: row.year,
    deflator: Number(row.deflator) || 1,
    buckets,
    lines: {
      premiumsCalculated: premiums - entered,
      premiumsEntered: entered,
      outOfPocket,
      healthAbroad: abroad,
      mortgage,
      // With the splits the escrow's property tax joins Property tax and the rest is insurance;
      // a result stored before them keeps one escrow line.
      escrow: s ? 0 : housingBase - mortgage,
      insurance: s ? s.escrow - s.escrowTax : 0,
      propertyTax: propertyTax + (s ? s.escrowTax : 0),
      federal,
      stateLocal: incomeTaxes - federal,
      assetTaxes: s ? 0 : assetTaxRest,
      wealthTax: s ? assetTaxRest : 0,
    },
    total: cents(b.total),
    cliffAca: cents(row.cliffs?.aca_cliff_loss),
    cliffIrmaa: cents(row.cliffs?.irmaa_surcharge),
  };
}

export interface CostScope {
  key: string;
  label: string;
  /** The years it covers, e.g. "2026–2065". */
  span: string;
  rows: YearRow[];
}

/** The scopes the card offers: lifetime, then this year / first retired year / first year all 65+
 * (the Budget bar's own milestone years). Years without a budget are left out. */
export function costScopes(
  result: ProjectionResult,
  today = new Date().getFullYear(),
): CostScope[] {
  const rows = result.rows.filter((r) => r.budget);
  if (rows.length === 0) return [];
  const first = rows[0].year;
  const last = rows[rows.length - 1].year;
  return [
    {
      key: "lifetime",
      label: "Lifetime",
      span: first === last ? `${first}` : `${first}–${last}`,
      rows,
    },
    ...budgetColumns(result, today).map((c) => ({
      key: c.label,
      label: c.label,
      span: `${c.row.year}`,
      rows: [c.row],
    })),
  ];
}

export interface CostTotals {
  buckets: Record<Bucket, number>;
  lines: Record<string, number>;
  total: number;
  cliffAca: number;
  cliffIrmaa: number;
}

/** The ↳ sub-lines of a bucket, by their §6.1 names. Zero lines are skipped (except Taxes'
 * federal line) unless `all` is set. */
export function subLines(b: Bucket, t: CostTotals, all = false): [string, number][] {
  const l = t.lines;
  const lines: Record<Bucket, [string, number][]> = {
    living: [],
    health: [
      ["premiums the planner calculates", l.premiumsCalculated ?? 0],
      ["premiums you entered", l.premiumsEntered ?? 0],
      ["out-of-pocket medical", l.outOfPocket ?? 0],
      ["health care abroad", l.healthAbroad ?? 0],
    ],
    housing: [
      ["mortgage payments", l.mortgage ?? 0],
      ["escrow", l.escrow ?? 0],
      ["home insurance (escrow)", l.insurance ?? 0],
      ["property tax", l.propertyTax ?? 0],
    ],
    taxes: [
      ["federal income tax", l.federal ?? 0],
      ["state / local income tax, after foreign credit", l.stateLocal ?? 0],
      ["other property and wealth taxes", l.assetTaxes ?? 0],
      ["wealth tax", l.wealthTax ?? 0],
    ],
    other: [],
  };
  return lines[b].filter(([, v], i) => all || v !== 0 || (b === "taxes" && i === 0));
}

/** Sum the rows' costs in cents. `real` converts each year to start-year dollars first (rounded
 * per line and per year), so the buckets still add up to the total exactly. */
export function sumCosts(rows: YearRow[], real: boolean): CostTotals {
  const out: CostTotals = {
    buckets: { living: 0, health: 0, housing: 0, taxes: 0, other: 0 },
    lines: {},
    total: 0,
    cliffAca: 0,
    cliffIrmaa: 0,
  };
  const conv = (n: number, d: number) => (real ? Math.round(n / d) : n);
  for (const row of rows) {
    const y = yearCosts(row);
    if (!y) continue;
    for (const k of BUCKETS) {
      const v = conv(y.buckets[k], y.deflator);
      out.buckets[k] += v;
      out.total += v;
    }
    for (const [k, v] of Object.entries(y.lines))
      out.lines[k] = (out.lines[k] ?? 0) + conv(v, y.deflator);
    out.cliffAca += conv(y.cliffAca, y.deflator);
    out.cliffIrmaa += conv(y.cliffIrmaa, y.deflator);
  }
  return out;
}
