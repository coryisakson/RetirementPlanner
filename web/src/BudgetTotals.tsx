import type { BudgetYear, ProjectionResult, YearRow } from "./api";
import { money } from "./format";
import { HEALTH_COSTS_NOT_IN_SPENDING } from "./help";

/** The total-budget lines, in the order they are added (income taxes come last, on their own). */
const LINES: [keyof BudgetYear, string][] = [
  ["living", "Living spending"],
  ["one_off", "One-off items"],
  ["inheritance_tax", "Inheritance tax (survivor)"],
  ["health_premiums", "Health premiums"],
  ["out_of_pocket", "Out-of-pocket medical"],
  ["housing", "Housing (mortgage, property tax)"],
  ["local_costs", "Local costs (asset taxes, health abroad)"],
  ["income_taxes", "Income taxes"],
];

const PHASE_LABELS: Record<string, string> = {
  working: "while working",
  before_65: "retired before 65",
  age_65_plus: "65 and over",
};

/** "taxpayer before_65 premium" (the engine's wording) as "taxpayer, retired before 65: premium". */
export function notEnteredText(item: string): string {
  const [who, phase, ...what] = item.split(" ");
  return `${who}, ${PHASE_LABELS[phase] ?? phase}: ${what.join(" ")}`;
}

/** The same items grouped by person, then by phase: one line per person. */
export function notEnteredByPerson(items: string[]): { who: string; text: string }[] {
  const people = new Map<string, Map<string, string[]>>();
  for (const item of items) {
    const [who, phase, ...what] = item.split(" ");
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

/** The years the Budget total shows, from the result's own rows: this year, the first retired year
 * (nobody working) and the first year everyone is 65 or older. A year that does not exist is left
 * out, and a year that is two of these shows once, under both names. */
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

/** The total of the first column, for the collapsed summary ("" without a result). */
export function budgetTotalSummary(result: ProjectionResult | null, real: boolean): string {
  if (!result) return "";
  const [first] = budgetColumns(result);
  if (!first?.row.budget) return "";
  return `Total budget ${money(amount(first.row, first.row.budget.total, real))}/yr in ${first.row.year}`;
}

function amount(row: YearRow, value: string, real: boolean): number {
  const n = Number(value);
  return real ? n / Number(row.deflator) : n;
}

/** The Budget area's total: living spending, one-offs, health premiums, out-of-pocket, housing and
 * local costs, with income taxes on their own line, and the grand total. Every figure is read
 * from the result row, so the lines add up to the total exactly. */
export default function BudgetTotals({
  result,
  real,
  onOpenHealthCosts,
}: {
  result: ProjectionResult | null;
  real: boolean;
  onOpenHealthCosts?: () => void;
}) {
  const columns = result ? budgetColumns(result) : [];
  return (
    <fieldset className="budget-market-group budget-totals" data-testid="budget-totals">
      <legend>Total budget</legend>
      <p className="muted small">
        {HEALTH_COSTS_NOT_IN_SPENDING}{" "}
        {onOpenHealthCosts && (
          <button type="button" className="link" onClick={onOpenHealthCosts}>
            Open Health costs
          </button>
        )}
      </p>
      {columns.length === 0 ? (
        <p className="muted small">The total shows after the next run.</p>
      ) : (
        <div className="table-wrap">
          <table className="budget-total-table">
            <caption className="muted small">
              {real ? "Today's dollars" : "Nominal dollars of each year"}; each figure comes from
              that year&apos;s result row.
            </caption>
            <thead>
              <tr>
                <th scope="col">Line</th>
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
              {LINES.map(([key, label]) => (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  {columns.map((c) => (
                    <td key={c.row.year} className="num">
                      {c.row.budget ? money(amount(c.row, c.row.budget[key], real)) : ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total budget</th>
                {columns.map((c) => (
                  <td key={c.row.year} className="num" data-testid={`budget-total-${c.row.year}`}>
                    <strong>
                      {c.row.budget ? money(amount(c.row, c.row.budget.total, real)) : ""}
                    </strong>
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
            .map(notEnteredText)
            .join("; ")}
          .
        </p>
      )}
    </fieldset>
  );
}
