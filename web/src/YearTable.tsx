import { Fragment, useState } from "react";
import type { TraceEntry, YearRow } from "./api";
import { money, percent, traceValue } from "./format";

export function display(row: YearRow, value: string, real: boolean): number {
  return real ? Number(value) / Number(row.deflator) : Number(value);
}

function Trace({ entries }: { entries: TraceEntry[] }) {
  return (
    <ol className="trace">
      {entries.map((t, i) => (
        <li key={`${t.step}-${i}`}>
          <strong>{t.step}</strong>: {t.description}
          {Object.keys(t.rules).length > 0 && (
            <ul className="rules" aria-label="Rule values used">
              {Object.entries(t.rules).map(([k, v]) => (
                <li key={k}>
                  <code>{k}</code> = {v}
                </li>
              ))}
            </ul>
          )}
          {Object.keys(t.lines).length > 0 && (
            <dl className="lines">
              {Object.entries(t.lines).map(([k, v]) => (
                <Fragment key={k}>
                  <dt>{k}</dt>
                  <dd>{traceValue(k, v)}</dd>
                </Fragment>
              ))}
            </dl>
          )}
        </li>
      ))}
    </ol>
  );
}

function Detail({ row, real }: { row: YearRow; real: boolean }) {
  const m = (v: string) => money(display(row, v, real));
  return (
    <div className="detail">
      <div className="detail-grid">
        <section>
          <h4>Income</h4>
          <dl className="lines">
            {Object.entries(row.income).map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k.replaceAll("_", " ")}</dt>
                <dd>{m(v)}</dd>
              </Fragment>
            ))}
          </dl>
        </section>
        <section>
          <h4>Withdrawals by source</h4>
          {row.withdrawals.length === 0 ? (
            <p className="muted">None</p>
          ) : (
            <table className="mini">
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Purpose</th>
                  <th scope="col">Tax treatment</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Taxable</th>
                </tr>
              </thead>
              <tbody>
                {row.withdrawals.map((w, i) => (
                  <tr key={i}>
                    <td>{w.account_id}</td>
                    <td>{w.purpose}</td>
                    <td>{w.treatment.replaceAll("_", " ")}</td>
                    <td>{m(w.amount)}</td>
                    <td>{m(w.taxable)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {row.penalties.map((p, i) => (
            <p key={i} className="warn">
              {p.rule}: {m(p.tax)} on {m(p.base)} from {p.account_id}
            </p>
          ))}
        </section>
        <section>
          <h4>End balances</h4>
          <dl className="lines">
            {Object.entries(row.end_balances).map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k}</dt>
                <dd>{m(v)}</dd>
              </Fragment>
            ))}
          </dl>
        </section>
      </div>
      <h4>Show the math (nominal dollars)</h4>
      <Trace entries={row.trace} />
    </div>
  );
}

const COLUMNS = [
  "Year",
  "Ages",
  "Wages",
  "Social Security",
  "Withdrawals",
  "RMD",
  "Taxable income",
  "Federal tax",
  "Effective rate",
  "Marginal rate",
  "Penalties",
  "End balance",
  "Status",
  "Math",
];

export default function YearTable({ rows, real }: { rows: YearRow[]; real: boolean }) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const toggle = (year: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(year)) next.delete(year);
      else next.add(year);
      return next;
    });
  return (
    <div className="table-wrap">
      <table className="years">
        <caption>
          Year-by-year projection in {real ? "start-year (real)" : "nominal"} dollars
        </caption>
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const m = (v: string) => money(display(row, v, real));
            const penalties = row.penalties.reduce((s, p) => s + Number(p.tax), 0);
            const isOpen = open.has(row.year);
            return (
              <Fragment key={row.year}>
                <tr className={row.shortfall_flag ? "shortfall" : undefined}>
                  <th scope="row">{row.year}</th>
                  <td>{Object.values(row.ages).join(" / ")}</td>
                  <td>{m(row.income.wages)}</td>
                  <td>{m(row.income.social_security)}</td>
                  <td>{m(row.withdrawals_total)}</td>
                  <td>{m(row.rmd_required)}</td>
                  <td>{m(row.taxable_income)}</td>
                  <td>{m(row.federal_tax)}</td>
                  <td>{percent(row.effective_rate)}</td>
                  <td>{percent(row.marginal_rate, 0)}</td>
                  <td>{money(real ? penalties / Number(row.deflator) : penalties)}</td>
                  <td>{m(row.end_total)}</td>
                  <td>
                    {row.shortfall_flag && (
                      <span className="badge danger">Shortfall {m(row.shortfall)}</span>
                    )}{" "}
                    {row.rules_status === "projected" && (
                      <span
                        className="badge"
                        title={`Projected rule: inflation-indexed from ${row.rules_projected_from}`}
                      >
                        projected rule
                      </span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="link"
                      aria-expanded={isOpen}
                      aria-controls={`detail-${row.year}`}
                      onClick={() => toggle(row.year)}
                    >
                      {isOpen ? "Hide" : "Show"} math for {row.year}
                    </button>
                  </td>
                </tr>
                {isOpen && (
                  <tr id={`detail-${row.year}`}>
                    <td colSpan={COLUMNS.length}>
                      <Detail row={row} real={real} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
