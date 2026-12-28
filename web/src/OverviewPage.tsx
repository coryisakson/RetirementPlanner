import { useState, type ReactNode } from "react";
import type { AccountPlan, ProjectionResult, Scenario } from "./api";
import { distinctBalances } from "./balanceFigures";
import BalanceChart from "./BalanceChart";
import { money } from "./format";
import { sourceUrl, WHY } from "./help";
import { INCOME_TAX_LABEL, incomeTaxParts, lifetimeIncomeTax } from "./incomeTax";
import { LEFTOVER_HOW, leftoverLine } from "./leftoverNote";
import { balanceLine, overviewAnswer } from "./overviewSummary";
import ProjectionStatus from "./ProjectionStatus";
import { whyTrace } from "./why";
import WhereMoneyGoes from "./WhereMoneyGoes";

export interface OverviewPageProps {
  /** The editor's live projection result; null until one has run. */
  result: ProjectionResult | null;
  planName: string;
  /** Real (start-year) dollars instead of nominal: the page's one shared switch. */
  real: boolean;
  onReal: (real: boolean) => void;
  running: boolean;
  /** The last run's error, and a rerun, for the empty state. */
  error: Error | null;
  onRun: () => void;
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
  /** The plan's inputs, for notices about costs the planner leaves out. */
  scenario?: Scenario;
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

const WHY_PANEL_ID = "overview-why";
const TRACE_MAX = 140;
const clip = (text: string) => (text.length > TRACE_MAX ? `${text.slice(0, TRACE_MAX)}…` : text);

/** The shared "Why this number?" panel: the explainer text, its source and the plan's own trace. */
function WhyPanel({
  result,
  why,
  title,
  onClose,
}: {
  result: ProjectionResult;
  why: string;
  title: string;
  onClose: () => void;
}) {
  const entry = WHY[why];
  if (!entry) return null;
  const url = sourceUrl(entry.sourceKey);
  const trace = whyTrace(result, why);
  return (
    <section id={WHY_PANEL_ID} className="ov-why" role="region" aria-label="Why this number">
      <div className="ov-why-head">
        <h4>{title}</h4>
        <button type="button" className="secondary" onClick={onClose}>
          Close
        </button>
      </div>
      <p>{entry.body.join(" ")}</p>
      {url && (
        <p>
          <a href={url} target="_blank" rel="noopener noreferrer">
            Source
          </a>
        </p>
      )}
      {trace && trace.entries.length > 0 && (
        <>
          <p className="small">From your plan:</p>
          <ul className="small">
            {trace.entries.map((e, i) => (
              <li key={`${e.step}-${i}`}>{`${trace.year} - ${e.step}: ${clip(e.description)}`}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Kpi({
  name,
  label,
  unit,
  onDetails,
  why,
  whyOpen,
  onWhy,
  delta,
  children,
}: {
  /** Full name with units: the tooltip and accessible name. */
  name: string;
  label: string;
  unit: string;
  onDetails: () => void;
  /** The WHY registry key: adds a "Why?" button that opens the page's shared panel. */
  why?: string;
  whyOpen?: boolean;
  onWhy?: () => void;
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
      <div className="kpi-links">
        <button
          type="button"
          className="link kpi-details"
          aria-label={`Details: ${name}`}
          onClick={onDetails}
        >
          Details
        </button>
        {why && (
          <button
            type="button"
            className="link kpi-details"
            aria-label={`Why? ${name}`}
            aria-expanded={whyOpen ?? false}
            aria-controls={WHY_PANEL_ID}
            onClick={onWhy}
          >
            Why?
          </button>
        )}
      </div>
    </div>
  );
}

/** One item of the Milestones line: plain text with the same Details and Why? links as a KPI. */
function Milestone({
  name,
  onDetails,
  whyOpen,
  onWhy,
  children,
}: {
  name: string;
  onDetails: () => void;
  /** The WHY key (spread in by whyProps); the shared panel opens through onWhy. */
  why?: string;
  whyOpen: boolean;
  onWhy: () => void;
  children: ReactNode;
}) {
  return (
    <li role="group" aria-label={name}>
      <span>{children}</span>{" "}
      <button
        type="button"
        className="link kpi-details"
        aria-label={`Details: ${name}`}
        onClick={onDetails}
      >
        Details
      </button>{" "}
      <button
        type="button"
        className="link kpi-details"
        aria-label={`Why? ${name}`}
        aria-expanded={whyOpen}
        aria-controls={WHY_PANEL_ID}
        onClick={onWhy}
      >
        Why?
      </button>
    </li>
  );
}

/** Where leftover income goes, in one line; how to invest it instead opens under it. */
function LeftoverNote({ text, onOpenTab }: { text: string; onOpenTab: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ov-leftover" aria-label="Where leftover income goes">
      <p className="muted">
        {text}{" "}
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          How to invest it
        </button>
        {" · "}
        <button type="button" className="link" onClick={() => onOpenTab("projection")}>
          By year
        </button>
      </p>
      {open && <p className="muted small">{LEFTOVER_HOW}</p>}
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
  error,
  onRun,
  accounts,
  owners,
  issueCount,
  onOpenIssues,
  onOpenTab,
  onOpenInput,
  saved,
  scenario,
}: OverviewPageProps) {
  // The KPI whose "Why?" panel is open: its WHY key and heading.
  const [whyOpen, setWhyOpen] = useState<{ key: string; title: string } | null>(null);
  if (!result) {
    return (
      <section className="overview-page" aria-label="Overview">
        <h3>{planName}</h3>
        <ProjectionStatus
          hasResult={false}
          pending={running}
          error={error}
          onRun={onRun}
          what="the overview"
        />
      </section>
    );
  }
  const s = result.summary;
  const before = saved?.summary;
  const tax = lifetimeIncomeTax(s);
  const units = real ? "real dollars" : "nominal dollars";
  const balances = distinctBalances([
    {
      key: "net_to_heirs",
      label: "Net to heirs",
      short: "net to heirs",
      value: real ? s.net_to_heirs_real : s.net_to_heirs,
    },
    {
      key: "ending",
      label: `Ending balance (${result.end_year})`,
      short: "ending balance",
      value: real ? s.ending_balance_real : s.ending_balance,
    },
  ]);
  const heirsLabel = balances.find((b) => b.key === "net_to_heirs")?.label ?? "Net to heirs";
  const showEnding = balances.some((b) => b.key === "ending");
  const unitNote = real ? "real (start-year) $" : "nominal $";
  const dollars = (v: string | null | undefined) => money(Number(v));
  const answer = overviewAnswer(result, real);
  const leftover = leftoverLine(result.rows);
  const chartLine = balanceLine(result, real);

  // Social Security: first claim year per person, and the lifetime benefits received.
  const ssStarts = Object.entries(s.social_security_start).filter(
    (e): e is [string, number] => e[1] !== null,
  );
  const ssTotal = result.rows.reduce(
    (sum, r) => sum + Number(r.income.social_security) / (real ? Number(r.deflator) : 1),
    0,
  );
  const showTiming = ssStarts.length > 0 || ssTotal > 0 || s.first_rmd_year != null;
  const who = (role: string) => owners[role] || role;

  const issues: Issue[] = [];
  if (issueCount > 0)
    issues.push({
      key: "inputs",
      text: `${plural(issueCount, "input issue")} to fix`,
      open: onOpenIssues,
    });
  // The shortfall is not an issue here: the answer at the top of the page states it.
  if (s.over_aca_cliff_years.length > 0)
    issues.push({
      key: "over-cliff",
      text: `Over the ACA subsidy cliff in ${years(s.over_aca_cliff_years)}${Number(s.lifetime_aca_cliff_loss) === 0 ? " (no credit lost: it would have been $0 anyway)" : ""}`,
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
  const whyProps = (key: string, title: string) => ({
    why: key,
    whyOpen: whyOpen?.key === key,
    onWhy: () => setWhyOpen({ key, title }),
  });

  return (
    <section className="overview-page" aria-label="Overview">
      <div className="ov-summary" aria-label="Plain-language summary">
        <div className="ov-banner-row">
          <p
            className={`ov-banner ${answer.funded ? "good" : "bad"}`}
            role="status"
            aria-label="Funded state"
          >
            {answer.text}
          </p>
          <button
            type="button"
            className="secondary"
            aria-pressed={real}
            onClick={() => onReal(!real)}
          >
            {real ? "Show nominal dollars" : "Show real dollars"}
          </button>
        </div>
        <p className="small">
          {!answer.funded && (
            <>
              <button type="button" className="link" onClick={() => onOpenTab("projection")}>
                See the short years
              </button>
              {" · "}
            </>
          )}
          <button type="button" className="link" onClick={() => onOpenTab("ideas")}>
            See which inputs move these figures in Ideas
          </button>
        </p>
      </div>

      <div className="kpi-grid kpi-hero">
        {s.net_to_heirs != null && (
          <Kpi
            name={`Net to heirs, ${units}`}
            label={heirsLabel}
            unit={unitNote}
            {...whyProps("net_to_heirs", "Net to heirs")}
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
          name={`${INCOME_TAX_LABEL}, nominal dollars`}
          label={INCOME_TAX_LABEL}
          unit={`${incomeTaxParts(tax)}; nominal $`}
          {...whyProps("lifetime_tax", INCOME_TAX_LABEL)}
          onDetails={() => onOpenTab("projection")}
          delta={
            before && (
              <Delta
                id="lifetime_income_tax"
                now={String(tax.total)}
                before={String(lifetimeIncomeTax(before).total)}
                goodWhen="down"
              />
            )
          }
        >
          {money(tax.total)}
        </Kpi>
      </div>
      {showEnding && (
        <div className="kpi-groups">
          <div className="kpi-group" role="group" aria-label="Balance">
            <h4 className="kpi-subhead">Balance</h4>
            <div className="kpi-grid kpi-detail">
              <Kpi
                name={`Ending balance, ${units}`}
                label={`Ending balance (${result.end_year})`}
                unit={unitNote}
                {...whyProps("ending_balance", "Ending balance")}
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
            </div>
          </div>
        </div>
      )}
      {showTiming && (
        <ul className="ov-milestones" aria-label="Milestones">
          <li className="ov-milestones-head" aria-hidden="true">
            Milestones
          </li>
          {(ssStarts.length > 0 || ssTotal > 0) && (
            <Milestone
              name={`Social Security start and total, ${units}`}
              onDetails={() => onOpenInput("income")}
              {...whyProps("social_security", "Social Security")}
            >
              Social Security
              {ssStarts.length > 0
                ? ` starts ${ssStarts.map(([role, y]) => `${who(role)} ${y}`).join(", ")}`
                : ""}
              , {money(ssTotal)} in all ({unitNote})
            </Milestone>
          )}
          {s.first_rmd_year != null && (
            <Milestone
              name="First RMD year"
              onDetails={() => onOpenTab("waterfall")}
              {...whyProps("first_rmd", "First RMD year")}
            >
              First required withdrawal (RMD): {s.first_rmd_year}
            </Milestone>
          )}
        </ul>
      )}
      {whyOpen && (
        <WhyPanel
          result={result}
          why={whyOpen.key}
          title={whyOpen.title}
          onClose={() => setWhyOpen(null)}
        />
      )}

      <WhereMoneyGoes
        result={result}
        real={real}
        scenario={scenario}
        onOpenTab={onOpenTab}
        onOpenInput={onOpenInput}
      />

      {leftover && <LeftoverNote text={leftover} onOpenTab={onOpenTab} />}

      <div className="ov-lower">
        <div className="ov-chart">
          {chartLine && (
            <p className="ov-chart-answer" data-testid="balance-answer">
              {chartLine}
            </p>
          )}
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
          <p className="muted small">
            Check what you entered:{" "}
            <button type="button" className="link" onClick={() => onOpenInput("review")}>
              Review your inputs
            </button>
          </p>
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
