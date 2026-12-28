import { Fragment, useState } from "react";
import type { CliffYear, Headroom, TraceEntry, YearRow } from "./api";
import { notEnteredText } from "./BudgetTotals";
import { money, percent, traceValue } from "./format";
import { capitalize, humanize, purposeLabel, treatmentLabel } from "./labels";
import { SpendingDetail } from "./SpendingSplit";

export function display(row: YearRow, value: string, real: boolean): number {
  return real ? Number(value) / Number(row.deflator) : Number(value);
}

export function Trace({
  entries,
  rulesLabel = "Rule values used",
}: {
  entries: TraceEntry[];
  rulesLabel?: string;
}) {
  return (
    <ol className="trace">
      {entries.map((t, i) => (
        <li key={`${t.step}-${i}`}>
          <strong>{t.step}</strong>: {t.description}
          {Object.keys(t.rules).length > 0 && (
            <ul className="rules" aria-label={rulesLabel}>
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

export const CLIFF_NAMES: Record<Headroom["cliff"], string> = {
  aca: "ACA cliff",
  aca_silver: "ACA Silver",
  aca_target: "ACA cap",
  medicaid: "Medicaid line",
  irmaa: "Medicare surcharge",
};

/** Thresholds this year's MAGI is within `margin` dollars of (below them). */
export function nearCliffs(cliffs: CliffYear, margin: number): Headroom[] {
  return cliffs.headroom.filter((h) => h.headroom !== null && Number(h.headroom) <= margin);
}

/** Where MAGI stands against the strategy's own ACA cap, in plain English; null with no cap. */
export function capStanding(
  row: YearRow,
  m: (v: string) => string,
): { text: string; over: boolean } | null {
  const h = row.cliffs.headroom.find((x) => x.cliff === "aca_target");
  if (!h) return null;
  const cap = h.target_fpl_pct != null ? `${h.target_fpl_pct}% cap` : "ACA cap";
  if (h.headroom !== null) {
    return { text: `${m(h.headroom)} of MAGI room left under your ${cap}`, over: false };
  }
  if (h.over_by === null) return null;
  // The cap-fill withdrawal flags years whose income before any withdrawal is already over.
  const forced = row.trace.some(
    (t) => t.step === "cap_fill" && Number(t.lines.over_cap_before_draws) === 1,
  );
  return {
    text:
      `MAGI is ${m(h.over_by)} over your ${cap}` +
      (forced ? ": RMDs, wages and benefits alone exceed the cap, so it is unavoidable" : ""),
    over: true,
  };
}

function CliffDetail({ row, m }: { row: YearRow; m: (v: string) => string }) {
  const c = row.cliffs;
  const standing = capStanding(row, m);
  return (
    <section>
      <details>
        <summary>
          <h4>Health coverage and cliffs</h4>
        </summary>
        <dl className="lines">
          {Object.entries(c.coverage).map(([who, kind]) => (
            <Fragment key={who}>
              <dt>coverage {who}</dt>
              <dd>{kind}</dd>
            </Fragment>
          ))}
          {Object.entries(c.magi).map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k} MAGI</dt>
              <dd>{m(v)}</dd>
            </Fragment>
          ))}
          {c.aca && (
            <>
              <dt>
                ACA (line 5 {c.aca.fpl_percent}% FPL, figure {c.aca.applicable_figure})
              </dt>
              <dd>
                credit {m(c.aca.credit)}
                {Number(c.aca.cliff_loss) > 0 && `, lost to cliff ${m(c.aca.cliff_loss)}`}
              </dd>
            </>
          )}
          {c.medicaid && (
            <>
              <dt>Medicaid (limit {m(c.medicaid.income_limit)})</dt>
              <dd>{c.medicaid.people.map((p) => `${p.owner}: ${p.status}`).join(", ")}</dd>
            </>
          )}
          {c.irmaa && (
            <>
              <dt>
                Medicare surcharge (IRMAA, {c.irmaa.lookback_year} MAGI,{" "}
                {c.irmaa.magi_source.replace("_", " ")})
              </dt>
              <dd>
                tier {c.irmaa.tier}, {m(c.irmaa.total_surcharge)}
              </dd>
            </>
          )}
          {standing && (
            <>
              <dt>ACA cap</dt>
              <dd className={standing.over ? "over-cap" : undefined} data-testid="cap-standing">
                {standing.text}
              </dd>
            </>
          )}
          {c.headroom
            .filter((h) => h.cliff !== "aca_target")
            .map((h) => (
              <Fragment key={h.cliff}>
                <dt>headroom: {h.label}</dt>
                <dd>
                  {h.headroom !== null
                    ? m(h.headroom)
                    : h.over_by !== null
                      ? `over by ${m(h.over_by)}`
                      : "none above"}
                </dd>
              </Fragment>
            ))}
        </dl>
      </details>
    </section>
  );
}

function LocationDetail({ row, m }: { row: YearRow; m: (v: string) => string }) {
  if (!row.location_id && !row.itemized_deductions) return null;
  const lines: [string, string][] = [];
  if (row.location_id) {
    lines.push(["location", `${row.location_name} (${row.currency})`]);
    if (row.currency !== "USD") lines.push(["FX (USD per unit)", String(row.usd_per_unit)]);
    if (row.regime) lines.push(["special regime", row.regime]);
    lines.push(["local income tax", m(row.local_tax ?? "0")]);
    if (row.currency !== "USD")
      lines.push([`local income tax (${row.currency})`, String(row.local_tax_local)]);
    lines.push(["foreign tax credit (simplified)", m(row.foreign_tax_credit ?? "0")]);
    lines.push(["US tax after credit", m(row.us_tax ?? row.federal_tax)]);
    lines.push(["property and wealth taxes", m(row.asset_tax ?? "0")]);
    for (const u of row.unknown_costs ?? []) lines.push(["NOT COUNTED (unknown)", u]);
  }
  if (row.itemized_deductions)
    lines.push([`Schedule A offered (${row.deduction_kind} used)`, m(row.itemized_deductions)]);
  return (
    <section>
      <details>
        <summary>
          <h4>Location and local tax</h4>
        </summary>
        <dl className="lines">
          {lines.map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </Fragment>
          ))}
        </dl>
      </details>
    </section>
  );
}

const cents = (n: number) => String(Math.round(n * 100) / 100);

/** The year's health costs from the row's own fields: computed premiums (charged with the tax),
 * entered premiums and out-of-pocket (in spending), and health care abroad. Nominal. */
function HealthDetail({
  row,
  m,
  people,
}: {
  row: YearRow;
  m: (v: string) => string;
  people?: Record<string, string>;
}) {
  const hp = row.health_premiums;
  const lines: [string, string][] = [];
  if (hp) {
    lines.push([
      Number(hp.aca_credit)
        ? `ACA premium, after ${m(hp.aca_credit)} credit`
        : "ACA premium, after credit",
      m(hp.aca_net),
    ]);
    lines.push(["Medicare Part B", m(hp.medicare_part_b)]);
    lines.push(["IRMAA surcharge", m(hp.irmaa)]);
    lines.push(["Employee share of employer premium", m(hp.employer)]);
    lines.push(["Premiums you entered", m(hp.extra)]);
  }
  lines.push(["Out-of-pocket medical", m(row.out_of_pocket ?? "0")]);
  lines.push(["Health care abroad", m(row.local_health_cost ?? "0")]);
  const total =
    Number(hp?.total ?? 0) + Number(row.out_of_pocket ?? 0) + Number(row.local_health_cost ?? 0);
  lines.push(["Health care total", m(cents(total))]);
  // The income-cliff effect is already inside the lines above (major-costs.md §6.1), so it is a
  // note, never a line of its own.
  const cliffLoss = Number(row.cliffs.aca_cliff_loss);
  const surcharge = Number(row.cliffs.irmaa_surcharge);
  const overAca = row.cliffs.aca?.status === "over_cliff";
  return (
    <section>
      <details>
        <summary>
          <h4>Health care</h4>
        </summary>
        <dl className="lines" aria-label={`Health care ${row.year}`}>
          {lines.map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </Fragment>
          ))}
        </dl>
        {cliffLoss + surcharge > 0 && (
          <p className="muted help">
            Income-cliff effect inside Health care: {m(cents(cliffLoss + surcharge))} (ACA credit
            lost {m(row.cliffs.aca_cliff_loss)}, Medicare surcharge {m(row.cliffs.irmaa_surcharge)}
            ). Already in the lines above, not an extra cost.
          </p>
        )}
        {overAca && cliffLoss === 0 && (
          <p className="muted help">
            Over the ACA subsidy cliff this year. You would have received $0 credit anyway, so
            crossing it cost $0.
          </p>
        )}
        {(row.health_not_entered?.length ?? 0) > 0 && (
          <p className="muted help">
            Not entered, counted as $0:{" "}
            {row.health_not_entered!.map((item) => notEnteredText(item, people)).join("; ")}.
          </p>
        )}
      </details>
    </section>
  );
}

function HousingDetail({ row, m }: { row: YearRow; m: (v: string) => string }) {
  const housing = Number(row.housing_cost ?? 0);
  if (!row.mortgage && !housing) return null;
  const lines: [string, string][] = [];
  if (row.mortgage) {
    const mg = row.mortgage;
    lines.push(["Mortgage interest", m(mg.interest)]);
    lines.push(["Mortgage principal", m(mg.principal)]);
    if (Number(mg.payoff) > 0) lines.push(["Mortgage payoff", m(mg.payoff)]);
    const escrow = housing - Number(mg.interest) - Number(mg.principal) - Number(mg.payoff);
    lines.push(["Escrow", m(cents(escrow))]);
    lines.push(["Mortgage balance (Dec 31)", m(mg.end_balance)]);
  }
  lines.push(["Housing total", m(row.housing_cost ?? "0")]);
  return (
    <section>
      <details>
        <summary>
          <h4>Housing</h4>
        </summary>
        <dl className="lines" aria-label={`Housing ${row.year}`}>
          {lines.map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </Fragment>
          ))}
        </dl>
      </details>
    </section>
  );
}

/** One account's contribution this year, read from its `contribution_<id>` trace entry (amounts
 * after the limits, nominal). Plan money splits into deferral, match and after-tax; IRA, HSA,
 * brokerage and cash deposits are `other`. */
export interface ContributionSplit {
  accountId: string;
  plan: boolean;
  requested: number;
  accepted: number;
  excess: number;
  deferral: number;
  employer: number;
  afterTax: number;
  /** After-tax money converted to Roth in-plan this year (basis + earnings), from the
   * `roth_conversion_<id>` trace entry; `convertedTaxed` is the earnings taxed as ordinary income. */
  converted: number;
  convertedTaxed: number;
  other: number;
  description: string;
}

export function contributionSplits(row: YearRow): ContributionSplit[] {
  return row.trace
    .filter((t) => t.step.startsWith("contribution_"))
    .map((t) => {
      const n = (k: string) => Number(t.lines[k] ?? 0);
      const plan = "employer_pre_tax" in t.lines;
      const deferral = plan ? n("pre_tax") + n("roth") : 0;
      const employer = plan ? n("employer_pre_tax") + n("employer_roth") : 0;
      const afterTax = plan ? n("after_tax") : 0;
      const accountId = t.step.slice("contribution_".length);
      const conv = row.trace.find((c) => c.step === `roth_conversion_${accountId}`);
      return {
        accountId,
        plan,
        requested: n("requested"),
        accepted: n("accepted"),
        excess: n("excess"),
        deferral,
        employer,
        afterTax,
        converted: Number(conv?.lines["accepted"] ?? 0),
        convertedTaxed: Number(conv?.lines["earnings_taxed"] ?? 0),
        other: plan ? 0 : n("accepted"),
        description: t.description,
      };
    });
}

function ContributionDetail({ row, m }: { row: YearRow; m: (v: string) => string }) {
  const splits = contributionSplits(row);
  if (splits.length === 0) return null;
  const mm = (v: number) => m(String(v));
  const sum = (f: (s: ContributionSplit) => number) => splits.reduce((t, s) => t + f(s), 0);
  return (
    <section className="wide">
      <details>
        <summary>
          <h4>Contributions</h4>
        </summary>
        <div className="table-wrap">
          <table className="mini contributions" aria-label={`Contributions ${row.year}`}>
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col">Employee deferral</th>
                <th scope="col">Employer match</th>
                <th scope="col">After-tax</th>
                <th scope="col">After-tax converted to Roth</th>
                <th scope="col">Other</th>
                <th scope="col">Over limit</th>
              </tr>
            </thead>
            <tbody>
              {splits.map((s) => (
                <tr key={s.accountId} title={s.description}>
                  <td>{s.accountId}</td>
                  <td>{s.plan ? mm(s.deferral) : "—"}</td>
                  <td>{s.plan ? mm(s.employer) : "—"}</td>
                  <td>{s.plan ? mm(s.afterTax) : "—"}</td>
                  <td
                    title={
                      s.convertedTaxed > 0
                        ? `${mm(s.convertedTaxed)} of earnings taxed as ordinary income`
                        : undefined
                    }
                  >
                    {s.plan ? mm(s.converted) : "—"}
                  </td>
                  <td>{s.plan ? "—" : mm(s.other)}</td>
                  <td>{mm(s.excess)}</td>
                </tr>
              ))}
            </tbody>
            {splits.length > 1 && (
              <tfoot>
                <tr>
                  <th scope="row">Total</th>
                  <td>{mm(sum((s) => s.deferral))}</td>
                  <td>{mm(sum((s) => s.employer))}</td>
                  <td>{mm(sum((s) => s.afterTax))}</td>
                  <td>{mm(sum((s) => s.converted))}</td>
                  <td>{mm(sum((s) => s.other))}</td>
                  <td>{mm(sum((s) => s.excess))}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        <p className="muted help">
          Amounts after the limits (the 415(c) cap cuts after-tax money first, then the match).
          Where the plan allows in-plan Roth conversion, the whole after-tax sub-balance (basis +
          earnings, including this year's contribution) is converted to Roth each year: basis is
          tax-free, earnings are ordinary income that year. The converted column shows that amount;
          $0 means the plan does not convert.
        </p>
      </details>
    </section>
  );
}

export function Detail({
  row,
  real,
  policy,
  labels = {},
  people,
}: {
  row: YearRow;
  real: boolean;
  policy?: string;
  /** Entered account names by internal account id; the id shows only if it has no entry. */
  labels?: Record<string, string>;
  /** People's names by owner id (`personNames`). */
  people?: Record<string, string>;
}) {
  const acct = (id: string) => (Object.hasOwn(labels, id) ? labels[id] : id);
  const m = (v: string) => money(display(row, v, real));
  return (
    <div className="detail">
      <div className="detail-grid">
        <section>
          <details>
            <summary>
              <h4>Income</h4>
            </summary>
            <dl className="lines">
              {Object.entries(row.income).map(([k, v]) => (
                <Fragment key={k}>
                  <dt>{capitalize(humanize(k))}</dt>
                  <dd>{m(v)}</dd>
                </Fragment>
              ))}
            </dl>
          </details>
        </section>
        <section className="wide">
          {policy && <p className="muted">Chosen policy: {policy}</p>}
          <details open>
            <summary>
              <h4>Withdrawals by source</h4>
            </summary>
            {row.withdrawals.length === 0 ? (
              <p className="muted">None</p>
            ) : (
              <div className="table-wrap">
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
                        <td>{acct(w.account_id)}</td>
                        <td>{purposeLabel(w.purpose)}</td>
                        <td>{treatmentLabel(w.treatment)}</td>
                        <td>{m(w.amount)}</td>
                        <td>{m(w.taxable)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {row.penalties.map((p, i) => (
              <p key={i} className="warn">
                {p.rule}: {m(p.tax)} on {m(p.base)} from {acct(p.account_id)}
              </p>
            ))}
          </details>
        </section>
        <section>
          <details>
            <summary>
              <h4>End balances</h4>
            </summary>
            <dl className="lines">
              {Object.entries(row.end_balances).map(([k, v]) => (
                <Fragment key={k}>
                  <dt>{acct(k)}</dt>
                  <dd>{m(v)}</dd>
                </Fragment>
              ))}
            </dl>
          </details>
        </section>
        {row.alternatives && (
          <section>
            <details>
              <summary>
                <h4>Alternative holdings</h4>
              </summary>
              <dl className="lines">
                <dt>Value at year end</dt>
                <dd>{m(row.alternatives.balance_end)}</dd>
                <dt>Sold (cash received, after cost to sell)</dt>
                <dd>{m(row.alternatives.sale_proceeds)}</dd>
                <dt>Cost to sell</dt>
                <dd>{m(row.alternatives.sale_cost)}</dd>
                <dt>Gain: collectibles (28% cap)</dt>
                <dd>{m(row.alternatives.gain_collectible)}</dd>
                <dt>Gain: property (0/15/20%)</dt>
                <dd>{m(row.alternatives.gain_property)}</dd>
                <dt>Federal tax caused by the sales</dt>
                <dd>{m(row.alternatives.tax_attributable)}</dd>
              </dl>
            </details>
          </section>
        )}
        <ContributionDetail row={row} m={m} />
        <CliffDetail row={row} m={m} />
        <LocationDetail row={row} m={m} />
        <HealthDetail row={row} m={m} people={people} />
        <HousingDetail row={row} m={m} />
        {/* Last, so no row holds a fourth section: auto-fit would then keep a fourth track
            and squeeze the withdrawals table into the balances. */}
        <SpendingDetail row={row} m={m} />
      </div>
      <h4>Show the math (nominal dollars)</h4>
      <Trace entries={row.trace} />
      <h4>Cliff math: MAGI, ACA credit, Medicaid, IRMAA (nominal dollars)</h4>
      <Trace entries={row.cliffs.trace} rulesLabel="Cliff rule values used" />
    </div>
  );
}

const ALT_COLUMN = "Alternative holdings";

/** Tooltip of the alternative-holdings cell: the year's sales, their cost and tax. */
function altTitle(row: YearRow, m: (v: string) => string): string {
  const a = row.alternatives;
  if (!a || Number(a.sale_proceeds) === 0) return "No alternative holdings sold this year";
  const gain = String(Number(a.gain_collectible) + Number(a.gain_property));
  return `Sold for ${m(a.sale_proceeds)} after ${m(a.sale_cost)} cost to sell; gain ${m(gain)}; federal tax from the sales ${m(a.tax_attributable)}`;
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
  "Location",
  "Local tax",
  "Effective rate",
  "Marginal rate",
  "10% early-withdrawal tax (in federal tax)",
  "ACA credit",
  "Medicaid",
  "Medicare surcharge",
  "Room before the next income line",
  "Extra spent (working)",
  "Extra spent (retired)",
  "Reinvested",
  "End balance",
  "Status",
  "Math",
];

/** Plain tooltips for the columns that say where money went. */
const COLUMN_TIPS: Record<string, string> = {
  "Federal tax":
    "Federal income tax, with the net investment income tax and the 10% additional tax on early withdrawals.",
  "Local tax":
    "State and local income tax, at home or abroad, for the location in force that year.",
  "10% early-withdrawal tax (in federal tax)":
    "The 10% additional tax on early withdrawals (penalties). It is already inside Federal tax and is not added again.",
  "Medicare surcharge":
    "IRMAA: the Medicare premium surcharge tier and amount, set by income two years earlier. Tier 0 pays no surcharge.",
  "Room before the next income line":
    "Cliff headroom: how far income is below the nearest ACA, Medicaid or Medicare surcharge line.",
  "Extra spent (working)":
    "Leftover spent. Working years: the income left after tax, contributions and planned spending. It is spent (extra spending), not invested. To invest more, enter a yearly contribution on an account.",
  "Extra spent (retired)":
    "Surplus spent. Years nobody works: cash above planned spending and tax (pension, RMDs, bracket fill, sale proceeds). It is spent (extra spending) unless 'Reinvest surplus' or a sale's 'Reinvest proceeds in' is set.",
  Reinvested:
    "Money deposited because of an option you set: surplus, sale proceeds, Social Security reinvestment. Hover a figure for the source. Yearly contributions on accounts are not counted here.",
};

/** "$1,000 surplus, $500 sale proceeds" for the Reinvested cell's tooltip. */
const SOURCE_LABELS: Record<string, string> = {
  surplus: "surplus",
  sale_proceeds: "sale proceeds",
  social_security: "Social Security",
};

function reinvestedTitle(row: YearRow, m: (v: string) => string): string | undefined {
  const parts = Object.entries(row.reinvested_by_source ?? {})
    .filter(([, v]) => Number(v) > 0)
    .map(([k, v]) => `${m(v)} ${SOURCE_LABELS[k] ?? k}`);
  return parts.length ? parts.join(", ") : undefined;
}

function TightestHeadroom({ cliffs, m }: { cliffs: CliffYear; m: (v: string) => string }) {
  const rooms = cliffs.headroom.filter((h) => h.headroom !== null);
  if (rooms.length === 0) return <>—</>;
  const tightest = rooms.reduce((a, b) => (Number(b.headroom) < Number(a.headroom) ? b : a));
  return (
    <>
      {m(tightest.headroom!)} <span className="muted">to {CLIFF_NAMES[tightest.cliff]}</span>
    </>
  );
}

export default function YearTable({
  rows,
  real,
  margin = 0,
  policy,
  labels,
  people,
}: {
  rows: YearRow[];
  real: boolean;
  margin?: number;
  /** Entered account names by internal account id. */
  labels?: Record<string, string>;
  /** People's names by owner id (`personNames`). */
  people?: Record<string, string>;
  /** The tax-minimizing search's chosen policy, when the projection ran one. */
  policy?: string;
}) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const toggle = (year: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(year)) next.delete(year);
      else next.add(year);
      return next;
    });
  const [compact, setCompact] = useState(true);
  const hasAlt = rows.some((r) => r.alternatives);
  const columns = hasAlt
    ? COLUMNS.flatMap((c) => (c === "End balance" ? [ALT_COLUMN, c] : [c]))
    : COLUMNS;
  return (
    <div className="table-wrap">
      <button
        type="button"
        className="secondary"
        aria-pressed={!compact}
        onClick={() => setCompact((c) => !c)}
      >
        {compact ? `Show all ${columns.length} columns` : "Show the main columns only"}
      </button>
      <table className={compact ? "years compact" : "years"}>
        <caption>
          Year-by-year projection in {real ? "start-year (real)" : "nominal"} dollars
        </caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col" title={COLUMN_TIPS[c]}>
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
                <tr
                  className={row.shortfall_flag ? "shortfall clickable" : "clickable"}
                  onClick={() => toggle(row.year)}
                >
                  <th scope="row">{row.year}</th>
                  <td>{Object.values(row.ages).join(" / ")}</td>
                  <td>{m(row.income.wages)}</td>
                  <td>{m(row.income.social_security)}</td>
                  <td>{m(row.withdrawals_total)}</td>
                  <td>{m(row.rmd_required)}</td>
                  <td>{m(row.taxable_income)}</td>
                  <td>{m(row.federal_tax)}</td>
                  <td>
                    {row.location_name || "—"}
                    {row.regime && <span className="badge">{row.regime}</span>}
                    {(row.unknown_costs ?? []).length > 0 && (
                      <span className="badge warn" title={row.unknown_costs!.join("; ")}>
                        cost unknown
                      </span>
                    )}
                  </td>
                  <td>
                    {m(row.local_tax ?? "0")}
                    {row.currency && row.currency !== "USD" && (
                      <span className="muted">
                        {" "}
                        ({row.currency} {Number(row.local_tax_local ?? 0).toLocaleString()})
                      </span>
                    )}
                    {Number(row.foreign_tax_credit ?? 0) > 0 && (
                      <span className="muted"> credit {m(row.foreign_tax_credit!)}</span>
                    )}
                  </td>
                  <td>{percent(row.effective_rate)}</td>
                  <td>{percent(row.marginal_rate, 0)}</td>
                  <td>{money(real ? penalties / Number(row.deflator) : penalties)}</td>
                  <td>
                    {row.cliffs.aca ? m(row.cliffs.aca_credit) : "—"}
                    {Number(row.cliffs.aca_cliff_loss) > 0 ? (
                      <span className="badge danger">
                        Over ACA cliff: lost {m(row.cliffs.aca_cliff_loss)}
                      </span>
                    ) : (
                      row.cliffs.aca?.status === "over_cliff" && (
                        <span className="badge">Over ACA cliff ($0 lost)</span>
                      )
                    )}
                  </td>
                  <td>
                    {row.cliffs.medicaid_eligible.length
                      ? `Eligible: ${row.cliffs.medicaid_eligible.join(", ")}`
                      : row.cliffs.medicaid
                        ? "No"
                        : "—"}
                  </td>
                  <td>
                    {row.cliffs.irmaa
                      ? `Tier ${row.cliffs.irmaa.tier}: ${m(row.cliffs.irmaa_surcharge)}`
                      : "—"}
                    {row.cliffs.irmaa?.magi_source === "missing" && (
                      <span
                        className="badge"
                        title={`No MAGI entered for ${row.cliffs.irmaa.lookback_year}; assumed below tier 1`}
                      >
                        lookback MAGI missing
                      </span>
                    )}
                  </td>
                  <td>
                    <TightestHeadroom cliffs={row.cliffs} m={m} />
                  </td>
                  <td>{m(row.leftover_spent ?? "0")}</td>
                  <td>{m(row.surplus_spent ?? "0")}</td>
                  <td title={reinvestedTitle(row, m)}>{m(row.reinvested ?? "0")}</td>
                  {hasAlt && (
                    <td title={altTitle(row, m)}>{m(row.alternatives?.balance_end ?? "0")}</td>
                  )}
                  <td>{m(row.end_total)}</td>
                  <td>
                    {row.shortfall_flag && (
                      <span className="badge danger">Shortfall {m(row.shortfall)}</span>
                    )}{" "}
                    {capStanding(row, m)?.over && (
                      <span className="badge danger" title={capStanding(row, m)?.text}>
                        Over ACA cap
                      </span>
                    )}{" "}
                    {nearCliffs(row.cliffs, margin).map((h) => (
                      <span
                        key={h.cliff}
                        className="badge warn"
                        title={`${h.label}: MAGI can rise ${money(Number(h.headroom))} before it is crossed (affects ${h.applies_to_year})`}
                      >
                        Near {CLIFF_NAMES[h.cliff]}
                      </span>
                    ))}{" "}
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
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(row.year);
                      }}
                    >
                      {isOpen ? "Hide" : "Show"} math for {row.year}
                    </button>
                  </td>
                </tr>
                {isOpen && (
                  <tr id={`detail-${row.year}`}>
                    <td colSpan={columns.length}>
                      <Detail
                        row={row}
                        real={real}
                        policy={policy}
                        labels={labels}
                        people={people}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      <p className="help">Click a year for income, per-account withdrawals and end balances.</p>
    </div>
  );
}
