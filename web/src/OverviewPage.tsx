import type { ReactNode } from "react";
import type { AccountPlan, ProjectionResult } from "./api";
import BalanceChart from "./BalanceChart";
import { money } from "./format";

export interface OverviewPageProps {
  /** The editor's live projection result; null until one has run. */
  result: ProjectionResult | null;
  planName: string;
  /** Real (start-year) dollars instead of nominal: the page's one shared switch. */
  real: boolean;
  onReal: (real: boolean) => void;
  running: boolean;
  accounts: AccountPlan[];
  /** Names of the household members by role, for chart labels and the Social Security card. */
  owners: Record<string, string>;
  /** Validation errors across the input tabs (the header's issue count). */
  issueCount: number;
  onOpenIssues: () => void;
  /** Open a results tab / an input tab by id. */
  onOpenTab: (id: string) => void;
  onOpenInput: (id: string) => void;
  /** The last SAVED version's result, passed only while the inputs are unsaved: the deltas. */
  saved?: ProjectionResult | null;
}

interface Issue {
  key: string;
  text: string;
  open: () => void;
}

const years = (list: number[]) =>
  list.length > 3 ? `${list.slice(0, 3).join(", ")}…` : list.join(", ");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The change of a number versus the saved version: the arrow is the direction of the change, the
 * colour says whether that direction is good (`goodWhen`) or bad. Nothing when it did not move. */
function Delta({
  id,
  now,
  before,
  goodWhen,
}: {
  id: string;
  now: string | null | undefined;
  before: string | null | undefined;
  goodWhen: "up" | "down";
}) {
  if (now == null || before == null) return null;
  const change = Number(now) - Number(before);
  if (Math.round(change) === 0) return null;
  const up = change > 0;
  const amount = money(Math.abs(change));
  return (
    <span
      className={`kpi-delta ${up === (goodWhen === "up") ? "good" : "bad"}`}
      data-testid={`delta-${id}`}
      role="img"
      aria-label={`Change versus the saved version: ${up ? "up" : "down"} ${amount}`}
    >
      {up ? "▲" : "▼"} {amount}
    </span>
  );
}

function Kpi({
  name,
  label,
  unit,
  onDetails,
  delta,
  children,
}: {
  /** Full name with units: the tooltip and accessible name. */
  name: string;
  label: string;
  unit: string;
  onDetails: () => void;
  /** Change versus the saved version, shown under the number when the inputs are unsaved. */
  delta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="kpi" role="group" aria-label={name} title={name}>
      <span className="kpi-label" aria-hidden="true">
        {label}
      </span>
      <span className="kpi-value">{children}</span>
      {delta}
      <span className="kpi-unit" aria-hidden="true">
        {unit}
      </span>
      <button
        type="button"
        className="link kpi-details"
        aria-label={`Details: ${name}`}
        onClick={onDetails}
      >
        Details
      </button>
    </div>
  );
}

/** The results landing page: is the plan funded, the headline numbers, one chart, what to look at. */
export default function OverviewPage({
  result,
  planName,
  real,
  onReal,
  running,
  accounts,
  owners,
  issueCount,
  onOpenIssues,
  onOpenTab,
  onOpenInput,
  saved,
}: OverviewPageProps) {
  if (!result) {
    return (
      <section className="overview-page" aria-label="Overview">
        <h3>{planName}</h3>
        <p className="muted">
          {running
            ? "Calculating the projection…"
            : "Run the projection (strategy bar above) to see the overview."}
        </p>
      </section>
    );
  }
  const s = result.summary;
  const before = saved?.summary;
  const units = real ? "real dollars" : "nominal dollars";
  const unitNote = real ? "real (start-year) $" : "nominal $";
  const dollars = (v: string | null | undefined) => money(Number(v));
  const shortfall = s.shortfall_years;
  const funded =
    shortfall.length > 0
      ? `Shortfall in ${plural(shortfall.length, "year")}, first in ${shortfall[0]}`
      : `Funded through ${result.end_year}`;

  // Social Security: first claim year per person, and the lifetime benefits received.
  const ssStarts = Object.entries(s.social_security_start).filter(
    (e): e is [string, number] => e[1] !== null,
  );
  const ssTotal = result.rows.reduce(
    (sum, r) => sum + Number(r.income.social_security) / (real ? Number(r.deflator) : 1),
    0,
  );
  const who = (role: string) => owners[role] || role;

  const issues: Issue[] = [];
  if (issueCount > 0)
    issues.push({
      key: "inputs",
      text: `${plural(issueCount, "input issue")} to fix`,
      open: onOpenIssues,
    });
  if (shortfall.length > 0)
    issues.push({
      key: "shortfall",
      text: `Shortfall in ${years(shortfall)}: spending is not fully covered`,
      open: () => onOpenTab("projection"),
    });
  if (s.over_aca_cliff_years.length > 0)
    issues.push({
      key: "over-cliff",
      text: `Over the ACA subsidy cliff in ${years(s.over_aca_cliff_years)}`,
      open: () => onOpenTab("cliffs"),
    });
  if (s.near_cliff_years.length > 0)
    issues.push({
      key: "near-cliff",
      text: `Near a cliff in ${years(s.near_cliff_years)}`,
      open: () => onOpenTab("cliffs"),
    });
  if (s.irmaa_missing_lookback_years.length > 0)
    issues.push({
      key: "irmaa-lookback",
      text: `IRMAA prior-year income missing for ${years(s.irmaa_missing_lookback_years)}`,
      open: () => onOpenInput("health"),
    });
  const penaltyYears = result.rows.filter((r) => r.penalties.length > 0).map((r) => r.year);
  if (penaltyYears.length > 0)
    issues.push({
      key: "penalties",
      text: `Early-withdrawal penalty in ${years(penaltyYears)}`,
      open: () => onOpenTab("projection"),
    });
  const unknownYears = result.rows
    .filter((r) => (r.unknown_costs ?? []).length > 0)
    .map((r) => r.year);
  if (unknownYears.length > 0)
    issues.push({
      key: "unknown-costs",
      text: `Some costs are left out (an input is blank) in ${years(unknownYears)}`,
      open: () => onOpenTab("projection"),
    });
  const top = issues.slice(0, 3);

  return (
    <section className="overview-page" aria-label="Overview">
      <div className="ov-banner-row">
        <div
          className={`ov-banner ${shortfall.length > 0 ? "bad" : "good"}`}
          role="status"
          aria-label="Funded state"
        >
          {funded}
        </div>
        <div className="ov-banner-side">
          <h3>{planName}</h3>
          <button
            type="button"
            className="secondary"
            aria-pressed={real}
            onClick={() => onReal(!real)}
          >
            {real ? "Show nominal dollars" : "Show real dollars"}
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        {s.net_to_heirs != null && (
          <Kpi
            name={`Net to heirs, ${units}`}
            label="Net to heirs"
            unit={unitNote}
            onDetails={() => onOpenTab("inheritance")}
            delta={
              before && (
                <Delta
                  id="net_to_heirs"
                  now={real ? s.net_to_heirs_real : s.net_to_heirs}
                  before={real ? before.net_to_heirs_real : before.net_to_heirs}
                  goodWhen="up"
                />
              )
            }
          >
            {dollars(real ? s.net_to_heirs_real : s.net_to_heirs)}
          </Kpi>
        )}
        <Kpi
          name={`Ending balance, ${units}`}
          label={`Ending balance (${result.end_year})`}
          unit={unitNote}
          onDetails={() => onOpenTab("projection")}
          delta={
            before && (
              <Delta
                id="ending_balance"
                now={real ? s.ending_balance_real : s.ending_balance}
                before={real ? before.ending_balance_real : before.ending_balance}
                goodWhen="up"
              />
            )
          }
        >
          {dollars(real ? s.ending_balance_real : s.ending_balance)}
        </Kpi>
        <Kpi
          name="Lifetime federal tax, nominal dollars"
          label="Lifetime federal tax"
          unit="nominal $"
          onDetails={() => onOpenTab("projection")}
          delta={
            before && (
              <Delta
                id="lifetime_federal_tax"
                now={s.lifetime_federal_tax}
                before={before.lifetime_federal_tax}
                goodWhen="down"
              />
            )
          }
        >
          {dollars(s.lifetime_federal_tax)}
        </Kpi>
        <Kpi
          name="Lifetime ACA and IRMAA cliff costs, nominal dollars"
          label="ACA / IRMAA cliff costs"
          unit="nominal $, lifetime"
          onDetails={() => onOpenTab("cliffs")}
        >
          {dollars(s.lifetime_cliff_costs)}
        </Kpi>
        {(ssStarts.length > 0 || ssTotal > 0) && (
          <Kpi
            name={`Social Security start and total, ${units}`}
            label="Social Security"
            unit={`${unitNote}, lifetime`}
            onDetails={() => onOpenInput("income")}
          >
            {ssStarts.length > 0 && (
              <span className="kpi-sub">
                {ssStarts.map(([role, y]) => `${who(role)} ${y}`).join(", ")}
                <br />
              </span>
            )}
            {money(ssTotal)}
          </Kpi>
        )}
        {s.first_rmd_year != null && (
          <Kpi
            name="First RMD year"
            label="First RMD year"
            unit="calendar year"
            onDetails={() => onOpenTab("waterfall")}
          >
            {s.first_rmd_year}
          </Kpi>
        )}
      </div>

      <div className="ov-lower">
        <div className="ov-chart">
          <BalanceChart
            rows={result.rows}
            accounts={accounts}
            info={result.account_info}
            owners={owners}
            real={real}
            height={220}
          />
        </div>
        <div className="ov-issues-card">
          <h3>Top issues</h3>
          {top.length === 0 ? (
            <p className="ov-ok">✓ No issues found</p>
          ) : (
            <ul aria-label="Top issues">
              {top.map((i) => (
                <li key={i.key}>
                  <span>{i.text}</span>{" "}
                  <button type="button" className="link" onClick={i.open}>
                    Open
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <details className="ov-how">
        <summary>How these numbers are calculated</summary>
        <ul>
          <li>
            The projection runs one calendar year at a time, from the start year to the end year.
          </li>
          <li>Each year it adds income, takes required withdrawals, and covers your spending.</li>
          <li>
            Money comes out of your accounts in the order of the chosen strategy, and federal tax is
            worked out on what was taken out.
          </li>
          <li>
            Net to heirs is what is left after estate tax, any inheritance tax, and the income tax
            your heirs pay when they withdraw it.
          </li>
          <li>
            Nominal dollars are the amounts in each future year; real dollars are scaled back to
            start-year buying power using your inflation assumption.
          </li>
        </ul>
        <p className="small">
          <a href="#/locations">Source and rules</a>
        </p>
      </details>
    </section>
  );
}
