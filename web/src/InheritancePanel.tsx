import type { DeathEvent, HeirResult, InheritedAccount, ProjectionResult } from "./api";
import { money, percent } from "./format";
import { arrows, humanize } from "./labels";
import PageAnswer from "./PageAnswer";
import { inheritanceAnswer } from "./pageAnswers";
import PhoneCards from "./PhoneCards";
import { cell, colHead, row, rowgroup, rowHead, stackTable } from "./stackTable";
import { Trace } from "./YearTable";

const WHO: Record<string, string> = { taxpayer: "Taxpayer", spouse: "Spouse" };

function Schedule({ a }: { a: InheritedAccount }) {
  if (a.schedule.length === 0) return null;
  return (
    <details>
      <summary>
        {a.schedule.length}-year withdrawal schedule ({humanize(a.policy)})
      </summary>
      <div className="table-wrap">
        <table className="year-table" aria-label={`Schedule ${a.account_name} to ${a.heir_id}`}>
          <thead>
            <tr>
              <th>Year</th>
              <th>Heir age</th>
              <th>Start balance</th>
              <th>Required (RMD)</th>
              <th>Withdrawal</th>
              <th>Heir tax</th>
              <th>After tax</th>
              <th>Marginal rate</th>
            </tr>
          </thead>
          <tbody>
            {a.schedule.map((y) => (
              <tr key={y.year}>
                <td>{y.year}</td>
                <td>{y.heir_age}</td>
                <td>{money(Number(y.start_balance))}</td>
                <td>
                  {money(Number(y.required))}
                  {y.divisor && <span className="muted"> (÷ {y.divisor})</span>}
                </td>
                <td>{money(Number(y.distribution))}</td>
                <td>{money(Number(y.heir_tax))}</td>
                <td>{money(Number(y.after_tax))}</td>
                <td>{percent(y.marginal_rate, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {Object.keys(a.candidates).length > 1 && (
        <p className="muted">
          Schedules tried (heir tax in death-year dollars, discounted at {percent(a.growth_rate)}):{" "}
          {Object.entries(a.candidates)
            .map(([k, v]) => `${k} ${money(Number(v))}`)
            .join("; ")}
          . Kept the lowest. Amounts in this table are nominal.
        </p>
      )}
    </details>
  );
}

function HeirAccounts({ heir, scale }: { heir: HeirResult; scale: (v: string) => number }) {
  return (
    <div className="table-wrap">
      <table
        className="year-table stack-table"
        aria-label={`Inherited by ${heir.name}`}
        {...stackTable}
      >
        <thead {...rowgroup}>
          <tr {...row}>
            <th {...colHead}>Account</th>
            <th {...colHead}>Value at death</th>
            <th {...colHead}>Rule</th>
            <th {...colHead}>Heir income tax</th>
            <th {...colHead}>After tax</th>
          </tr>
        </thead>
        <tbody {...rowgroup}>
          {heir.accounts.map((a) => (
            <tr key={`${a.account_id}-${a.kind}`} {...row}>
              <th {...rowHead}>
                {a.account_name} <span className="muted">({a.kind})</span>
              </th>
              <td {...cell("Value at death")}>{money(scale(a.value))}</td>
              <td className="small" {...cell("Rule")}>
                {arrows(a.rule_text)}
                {Number(a.basis_step_up) > 0 && (
                  <span className="muted">
                    {" "}
                    Gain wiped out by the step-up: {money(scale(a.basis_step_up))}.
                  </span>
                )}
                <Schedule a={a} />
              </td>
              <td {...cell("Heir income tax")}>{money(scale(a.income_tax))}</td>
              <td {...cell("After tax")}>{money(scale(a.after_tax))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const LOCAL_COLS = ["Class", "Received (local)", "Allowances", "Taxable", "Rate", "Tax (USD)"];

function Event({
  e,
  scale,
  names,
}: {
  e: DeathEvent;
  scale: (v: string) => number;
  names: Record<string, string>;
}) {
  const who = e.decedents.map((d) => names[d] || WHO[d] || d).join(" and ");
  return (
    <section aria-label={`Death in ${e.year}`}>
      <h4>
        {e.year}: {who}{" "}
        {e.survivor
          ? `dies; ${names[e.survivor] || WHO[e.survivor]} survives`
          : "— estate to the heirs"}
        {e.location_name && <span className="muted"> (at {e.location_name})</span>}
      </h4>
      <p className="muted">
        Estate {money(scale(e.gross_estate))}
        {Number(e.to_spouse) > 0 && `, to the spouse ${money(scale(e.to_spouse))}`}
        {Number(e.to_heirs) > 0 && `, to heirs ${money(scale(e.to_heirs))}`}
        {Number(e.debts) > 0 && `, debts ${money(scale(e.debts))}`}; federal estate tax{" "}
        {money(scale(e.estate_tax))}, inheritance tax {money(scale(e.inheritance_tax))}
        {Number(e.inheritance_tax_to_spouse) > 0 &&
          ` (the spouse pays ${money(scale(e.inheritance_tax_to_spouse))} the next year)`}
        .
      </p>
      {e.blocked.length > 0 && (
        <p role="alert" className="error">
          Needs unverified values: {e.blocked.join("; ")}
        </p>
      )}
      {e.notes.map((n) => (
        <p key={n} className="muted">
          {arrows(n)}
        </p>
      ))}
      {e.heirs.map((h) => (
        <div key={h.heir_id}>
          <h5>
            {h.name} ({h.relationship.replace("_", "/")}): net {money(scale(h.net))}
          </h5>
          <HeirAccounts heir={h} scale={scale} />
        </div>
      ))}
      {e.local_lines.length > 0 && (
        <div className="table-wrap">
          <table
            className="year-table stack-table"
            aria-label={`Inheritance tax ${e.year}`}
            {...stackTable}
          >
            <thead {...rowgroup}>
              <tr {...row}>
                <th {...colHead}>Recipient</th>
                {LOCAL_COLS.map((h) => (
                  <th key={h} {...colHead}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody {...rowgroup}>
              {e.local_lines.map((l) => (
                <tr key={l.heir_id} {...row}>
                  <th {...rowHead}>{names[l.heir_id] || l.heir_id}</th>
                  {[
                    l.tax_class ?? "—",
                    Number(l.received_local).toLocaleString("en-US"),
                    Number(l.exemption_local).toLocaleString("en-US"),
                    Number(l.taxable_local).toLocaleString("en-US"),
                    l.rate ? percent(l.rate, 0) : "—",
                    money(scale(l.tax)),
                  ].map((v, i) => (
                    <td key={LOCAL_COLS[i]} {...cell(LOCAL_COLS[i]!)}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details>
        <summary>Show the math ({e.year})</summary>
        <Trace entries={[...Object.values(e.estate_taxes).map((t) => t.trace), ...e.trace]} />
      </details>
    </section>
  );
}

/** Step 11: what the heirs receive after estate tax, inheritance tax and their own income tax. */
export default function InheritancePanel({
  result,
  real,
  names = {},
}: {
  result: ProjectionResult;
  real: boolean;
  names?: Record<string, string>;
}) {
  const inh = result.inheritance;
  const deflator = (year: number) =>
    Number(result.rows.find((r) => r.year === year)?.deflator ?? 1);
  if (!inh) {
    return (
      <section aria-label="Inheritance">
        <PageAnswer>{inheritanceAnswer(result, real)}</PageAnswer>
      </section>
    );
  }
  const finalYear = inh.events[inh.events.length - 1]?.year ?? result.end_year;
  const scale = (v: string) => (real ? Number(v) / deflator(finalYear) : Number(v));
  const heirs = inh.events.flatMap((e) => e.heirs);
  const ids = [...new Set(heirs.map((h) => h.heir_id))];
  const sum = (id: string, f: (h: HeirResult) => string) =>
    heirs.filter((h) => h.heir_id === id).reduce((t, h) => t + Number(f(h)), 0);
  const label = Object.fromEntries(heirs.map((h) => [h.heir_id, h.name]));
  const lines: [string, (h: HeirResult) => string, string][] = [
    ["Estate at death", (h) => h.received, ""],
    ["− Mortgage still owed", (h) => h.debts, "−"],
    ["− Federal estate tax", (h) => h.estate_tax, "−"],
    ["− Inheritance tax (location)", (h) => h.inheritance_tax, "−"],
    ["− Income tax heirs pay on inherited pre-tax accounts", (h) => h.income_tax, "−"],
    ["= Left to heirs", (h) => h.net, ""],
  ];
  // With two or more heirs, phones show the line items for all heirs in the table and one card
  // per heir below it, instead of a column per heir. One heir's column is the All heirs column.
  const perHeir = ids.length > 1;
  // Event notes that repeat a plan-level note (both people die in the last year) show once.
  const shown = new Set(inh.notes);
  return (
    <section aria-label="Inheritance">
      <PageAnswer>{inheritanceAnswer(result, real)}</PageAnswer>
      {inh.blocked.length > 0 && (
        <p role="alert" className="error">
          Left to heirs is not shown: a needed value is unverified ({inh.blocked.join("; ")}).
        </p>
      )}
      <dl className="tiles" aria-label="Inheritance summary">
        <div>
          <dt>Left to heirs, after all tax</dt>
          <dd>{money(real ? Number(inh.net_to_heirs_real) : Number(inh.net_to_heirs))}</dd>
        </div>
        <div>
          <dt>Total tax on the way to heirs</dt>
          <dd>{money(scale(inh.tax_on_heirs))}</dd>
        </div>
        <div>
          <dt>Estate at death</dt>
          <dd>{money(scale(inh.gross_estate))}</dd>
        </div>
      </dl>
      <div className="table-wrap">
        <table
          className={perHeir ? "year-table has-heir-cards" : "year-table"}
          aria-label="Inheritance waterfall"
        >
          <thead>
            <tr>
              <th>
                <span className="visually-hidden">Line item</span>
              </th>
              <th>All heirs</th>
              {ids.map((id) => (
                <th key={id} className="heir-col">
                  {label[id]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map(([text, f]) => (
              <tr key={text}>
                <th scope="row">{text}</th>
                <td>{money(scale(String(ids.reduce((t, id) => t + sum(id, f), 0))))}</td>
                {ids.map((id) => (
                  <td key={id} className="heir-col">
                    {money(scale(String(sum(id, f))))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {perHeir && (
        <PhoneCards
          label="Left to each heir"
          cards={ids.map((id) => ({
            key: id,
            title: label[id],
            lines: lines.map(([text, f]): [string, string] => [
              text,
              money(scale(String(sum(id, f)))),
            ]),
          }))}
        />
      )}
      <p className="muted small" data-testid="heir-policy">
        Heirs withdraw inherited accounts with the {humanize(inh.policy)} schedule.
      </p>
      {inh.notes.map((n) => (
        <p key={n} className="muted">
          {arrows(n)}
        </p>
      ))}
      {inh.events.map((e) => (
        <Event
          key={e.year}
          e={{ ...e, notes: e.notes.filter((n) => !shown.has(n)) }}
          scale={scale}
          names={{ ...names, ...label }}
        />
      ))}
      <details>
        <summary>How this is worked out</summary>
        <p className="muted small">{arrows(inh.method)}</p>
      </details>
    </section>
  );
}
