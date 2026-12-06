import { Fragment } from "react";
import type { YearRow } from "./api";

/** The year's spending need split the way the engine builds it (projection `run.py`):
 * `spending` = base (the strategy's amount, or the plan's indexed spending) + one-time items +
 * inheritance tax the survivor owes + location living costs + housing (mortgage and escrow).
 * One-time items come from the `spending` trace entry's `one_off` line; living costs are what is
 * left, which is exactly the `living_cost` trace entry's baseline change + extra. Nominal. */
export interface SpendingSplit {
  base: number;
  oneTime: number;
  inheritanceTax: number;
  housing: number;
  living: number;
  total: number;
}

export function spendingSplit(row: YearRow): SpendingSplit {
  const step = row.trace.find((t) => t.step === "spending");
  const base = Number(row.base_spending ?? 0);
  const oneTime = Number(step?.lines.one_off ?? 0);
  const inheritanceTax = Number(row.inheritance_tax_paid ?? 0);
  const housing = Number(row.housing_cost ?? 0);
  const total = Number(row.spending);
  // Rounded to cents: the remainder of decimal strings summed as floats.
  const living = Math.round((total - base - oneTime - inheritanceTax - housing) * 100) / 100;
  return { base, oneTime, inheritanceTax, housing, living, total };
}

export function SpendingDetail({ row, m }: { row: YearRow; m: (v: string) => string }) {
  const s = spendingSplit(row);
  const lines: [string, number][] = [
    [
      row.spending_rule && row.spending_rule !== "fixed" ? `base (${row.spending_rule})` : "base",
      s.base,
    ],
    ["one-time items", s.oneTime],
  ];
  if (s.inheritanceTax) lines.push(["inheritance tax (survivor)", s.inheritanceTax]);
  if (s.living) lines.push(["living costs (location)", s.living]);
  if (s.housing) lines.push(["housing (mortgage, escrow)", s.housing]);
  lines.push(["total spending need", s.total]);
  return (
    <section>
      <details>
        <summary>
          <h4>Spending</h4>
        </summary>
        <dl className="lines" aria-label={`Spending ${row.year}`}>
          {lines.map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd>{m(String(v))}</dd>
            </Fragment>
          ))}
        </dl>
      </details>
    </section>
  );
}
