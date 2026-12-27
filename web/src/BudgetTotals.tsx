import { Fragment } from "react";
import type { ProjectionResult, YearRow } from "./api";
import {
  BUCKET_LABEL,
  BUCKETS,
  subLines,
  sumCosts,
  type Bucket,
  type CostTotals,
} from "./costBuckets";
import { money } from "./format";
import { personName } from "./labels";

/** Beside the Spending note in the same bar, so it does not repeat it. */
export const YEARLY_COSTS_NOTE =
  "Living is the spending you entered. Health care, Housing, Taxes and Other come from their own inputs and the tax rules, and are added on top.";

const PHASE_LABELS: Record<string, string> = {
  working: "while working",
  before_65: "retired before 65",
  age_65_plus: "65 and over",
};

/** "taxpayer before_65 premium" (the engine's wording) as "Alex, retired before 65: premium",
 * by the names in `names` (from `personNames`; the owner id without one). */
export function notEnteredText(item: string, names?: Record<string, string>): string {
  const [who, phase, ...what] = item.split(" ");
  return `${personName(names, who)}, ${PHASE_LABELS[phase] ?? phase}: ${what.join(" ")}`;
}

/** The same items grouped by person, then by phase: one line per person. */
export function notEnteredByPerson(
  items: string[],
  names?: Record<string, string>,
): { who: string; text: string }[] {
  const people = new Map<string, Map<string, string[]>>();
  for (const item of items) {
    const [owner, phase, ...what] = item.split(" ");
    const who = personName(names, owner);
    const phases = people.get(who) ?? new Map<string, string[]>();
    const label = PHASE_LABELS[phase] ?? phase;
    phases.set(label, [...(phases.get(label) ?? []), what.join(" ")]);
    people.set(who, phases);
  }
  return [...people].map(([who, phases]) => ({
    who,
    text: [...phases].map(([phase, what]) => `${phase}: ${what.join(", ")}`).join("; "),
  }));
}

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

const dollars = (cents: number) => money(cents / 100);

/** The first column's yearly costs, for the collapsed summary ("" without a result). */
export function budgetTotalSummary(result: ProjectionResult | null, real: boolean): string {
  if (!result) return "";
  const [first] = budgetColumns(result);
  if (!first?.row.budget) return "";
  return `Yearly costs ${dollars(sumCosts([first.row], real).total)}/yr in ${first.row.year}`;
}

/** The sub-lines of bucket `b` that are non-zero in any column, in their own order. */
function subLineNames(b: Bucket, columns: { costs: CostTotals }[]): string[] {
  const shown = new Set(columns.flatMap((c) => subLines(b, c.costs).map(([k]) => k)));
  return subLines(b, columns[0].costs, true)
    .map(([k]) => k)
    .filter((k) => shown.has(k));
}

/** The Budget area's yearly costs: the five buckets of the Overview card (Living, Health care,
 * Housing, Taxes, Other) with their sub-lines, and the total. Every figure is regrouped from
 * the result row, so the buckets add up to the row's total exactly. */
export default function BudgetTotals({
  result,
  real,
  onOpenHealthCosts,
  names,
}: {
  result: ProjectionResult | null;
  real: boolean;
  onOpenHealthCosts?: () => void;
  /** People by owner id, for the not-entered note. */
  names?: Record<string, string>;
}) {
  const columns = (result ? budgetColumns(result) : []).map((c) => ({
    ...c,
    costs: sumCosts([c.row], real),
  }));
  return (
    <fieldset className="budget-market-group budget-totals" data-testid="budget-totals">
      <legend>Yearly costs</legend>
      <p className="muted small">
        {YEARLY_COSTS_NOTE}{" "}
        {onOpenHealthCosts && (
          <button type="button" className="link" onClick={onOpenHealthCosts}>
            Open Health costs
          </button>
        )}
      </p>
      {columns.length === 0 ? (
        <p className="muted small">The yearly costs show after the next run.</p>
      ) : (
        <div className="table-wrap">
          <table className="budget-total-table">
            <caption className="muted small">
              {real ? "Today's dollars" : "Nominal dollars of each year"}; each figure comes from
              that year&apos;s result row.
            </caption>
            <thead>
              <tr>
                <th scope="col">Cost</th>
                {columns.map((c) => (
                  <th key={c.row.year} scope="col" className="num">
                    {c.label}
                    <br />
                    <span className="muted">{c.row.year}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {BUCKETS.map((b) => (
                <Fragment key={b}>
                  <tr>
                    <th scope="row">{BUCKET_LABEL[b]}</th>
                    {columns.map((c) => (
                      <td key={c.row.year} className="num">
                        {dollars(c.costs.buckets[b])}
                      </td>
                    ))}
                  </tr>
                  {subLineNames(b, columns).map((name) => (
                    <tr key={name} className="muted small">
                      <th scope="row">↳ {name}</th>
                      {columns.map((c) => (
                        <td key={c.row.year} className="num">
                          {dollars(subLines(b, c.costs, true).find(([k]) => k === name)?.[1] ?? 0)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Yearly costs</th>
                {columns.map((c) => (
                  <td key={c.row.year} className="num" data-testid={`budget-total-${c.row.year}`}>
                    <strong>{dollars(c.costs.total)}</strong>
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {columns.some((c) => (c.row.health_not_entered ?? []).length > 0) && (
        <p className="muted small" data-testid="budget-not-entered">
          Not entered (counted as 0):{" "}
          {[...new Set(columns.flatMap((c) => c.row.health_not_entered ?? []))]
            .map((item) => notEnteredText(item, names))
            .join("; ")}
          .
        </p>
      )}
    </fieldset>
  );
}
