import type { ProjectionResult, YearRow } from "./api";
import { budgetColumns } from "./BudgetTotals";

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

/** Property tax on the home and on a foreign home, as charged: the `asset_taxes` trace entry
 * (living at the home) plus `home_property_away` (living elsewhere), less what
 * `home_property_in_escrow` dropped because the escrow's tax replaces it (that one is already in
 * Housing with the escrow). The per-property taxes of other properties have no client-readable
 * split yet and stay in Taxes. */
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

/** Regroup a result row's budget into the five buckets. Null for a result without a budget. */
export function yearCosts(row: YearRow): YearCosts | null {
  const b = row.budget;
  if (!b) return null;
  const premiums = cents(b.health_premiums);
  const entered = cents(row.health_premiums?.employer) + cents(row.health_premiums?.extra);
  const outOfPocket = cents(b.out_of_pocket);
  const abroad = cents(row.local_health_cost);
  const propertyTax = homePropertyTax(row);
  const housingBase = cents(b.housing);
  const assetTaxRest = cents(b.local_costs) - abroad - propertyTax;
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
  const mortgage = mg ? cents(mg.interest) + cents(mg.principal) + cents(mg.payoff) : 0;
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
      escrow: housingBase - mortgage,
      propertyTax,
      federal,
      stateLocal: incomeTaxes - federal,
      assetTaxes: assetTaxRest,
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
      ["property tax", l.propertyTax ?? 0],
    ],
    taxes: [
      ["federal income tax", l.federal ?? 0],
      ["state / local income tax, after foreign credit", l.stateLocal ?? 0],
      ["other property and wealth taxes", l.assetTaxes ?? 0],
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
