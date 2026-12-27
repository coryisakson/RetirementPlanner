import type { ProjectionResult, TraceEntry, YearRow } from "./api";

const MAX_ENTRIES = 4;

/** A row's income tax: federal − foreign tax credit + state/local. */
const incomeTax = (r: YearRow) =>
  Number(r.federal_tax) - Number(r.foreign_tax_credit ?? 0) + Number(r.local_tax ?? 0);

/** The year of the plan most relevant to an Overview KPI, and up to four of that year's trace
 * entries (in the order the engine emitted them). The year is picked by a simple rule per KPI:
 *  - first_rmd_year (or first_rmd): the row for `summary.first_rmd_year`; null when there is none.
 *  - social_security: the first row with Social Security income, else the first claim year.
 *  - lifetime_tax: the row with the highest income tax, federal − foreign credit + local (the
 *    earliest on a tie).
 *  - cliff_costs: the first row with an ACA cliff loss or an IRMAA surcharge, else the last row.
 *  - ending_balance, net_to_heirs: the last row.
 * Null for an unknown KPI or when no row is found. */
export function whyTrace(
  result: ProjectionResult,
  kpi: string,
): { year: number; entries: TraceEntry[] } | null {
  const rows = result.rows;
  const last = rows[rows.length - 1];
  let row: YearRow | undefined;
  switch (kpi) {
    case "first_rmd":
    case "first_rmd_year": {
      const y = result.summary.first_rmd_year;
      row = y == null ? undefined : rows.find((r) => r.year === y);
      break;
    }
    case "social_security": {
      row = rows.find((r) => Number(r.income.social_security) > 0);
      if (!row) {
        const claims = Object.values(result.summary.social_security_start).filter(
          (y): y is number => y !== null,
        );
        const first = claims.length > 0 ? Math.min(...claims) : null;
        row = rows.find((r) => r.year === first);
      }
      break;
    }
    case "lifetime_tax":
      for (const r of rows) if (!row || incomeTax(r) > incomeTax(row)) row = r;
      break;
    case "cliff_costs":
      row =
        rows.find(
          (r) => Number(r.cliffs.aca_cliff_loss) > 0 || Number(r.cliffs.irmaa_surcharge) > 0,
        ) ?? last;
      break;
    case "ending_balance":
    case "net_to_heirs":
      row = last;
      break;
  }
  return row ? { year: row.year, entries: row.trace.slice(0, MAX_ENTRIES) } : null;
}
