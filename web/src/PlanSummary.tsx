import type { ReactNode } from "react";
import type { AccountPlan, CoveragePeriod, HealthPhase, PersonPlan, Scenario } from "./api";
import CostNotices from "./CostNotices";
import { effectiveTimeline, housingNotices, locationNotice, type CostNotice } from "./costWarnings";
import { money, percent } from "./format";
import { SPENDING_NOTE } from "./help";
import {
  COVERAGE_LABELS,
  KIND_LABELS,
  capitalize,
  humanize,
  personName,
  personNames,
} from "./labels";
import {
  PHASE_ORDER,
  PHASE_TITLE,
  costsOf,
  hasPersonEntries,
  oopToday,
  phasesReached,
  startPhase,
  type Owner,
} from "./medical";
import PageAnswer from "./PageAnswer";
import { diffScenarios, showValue } from "./scenarioDiff";

export interface PlanSummaryProps {
  /** The current scenario (including unsaved edits). */
  scenario: Scenario;
  /** Open an input tab by id: each section heading links to the tab holding its fields. */
  onOpenInput: (id: string) => void;
  /** The last SAVED version's scenario: the change list at the top compares against it. */
  saved?: Scenario | null;
  /** Which tab ids `onOpenInput` can open; the other section headings are plain text. */
  canOpen?: (id: string) => boolean;
  /** Show the Print button (default true; the wizard's folded copy leaves it out). */
  printable?: boolean;
  /** Opens the page with a checklist (Review tab): these problems, then the premiums not entered
   * and the cost notices. Each line has an "Edit ›" link. Absent: no checklist (the wizard). */
  problems?: ChecklistItem[];
}

export interface ChecklistItem {
  key: string;
  text: string;
  /** Opens this input tab when `go` is not given. */
  tab?: string;
  go?: () => void;
}

const FILING: Record<string, string> = {
  single: "Single",
  mfj: "Married filing jointly",
  mfs: "Married filing separately",
  hoh: "Head of household",
};

const num = (v: string | null | undefined) => Number(v ?? 0) || 0;
const dash = "—";

/** The premium each phase's entry stands for, shortened from the Health tab's field labels. */
const PREMIUM_WHAT: Record<HealthPhase, string> = {
  working: "Employee share of employer premium",
  before_65: "Retiree, COBRA or dental",
  age_65_plus: "Medigap and Part D",
};

/** The coverage table's premium: an ACA plan's own premium, else its benchmark (what the engine
 * uses when the plan premium is blank); Medicare's are calculated; others are entered below. */
function coveragePremium(c: CoveragePeriod): string {
  if (c.kind === "aca")
    return c.premium_annual
      ? money(num(c.premium_annual))
      : `${money(num(c.slcsp_annual))} (benchmark)`;
  if (c.kind === "medicare") return "Part B and IRMAA calculated";
  return dash;
}

function Section({
  title,
  tab,
  onOpenInput,
  canOpen,
  children,
}: {
  title: string;
  tab: string;
  onOpenInput: (id: string) => void;
  canOpen?: (id: string) => boolean;
  children: ReactNode;
}) {
  return (
    <section className="summary-section" aria-label={`${title} summary`}>
      <h3>
        {canOpen && !canOpen(tab) ? (
          title
        ) : (
          <button type="button" className="link summary-link" onClick={() => onOpenInput(tab)}>
            {title}
          </button>
        )}
      </h3>
      {children}
    </section>
  );
}

/** A table whose columns marked `true` hold numbers (right-aligned, units in the header). */
function Table({
  name,
  head,
  rows,
}: {
  name: string;
  head: [string, boolean?][];
  rows: ReactNode[][];
}) {
  return (
    <div className="table-wrap">
      <table className="summary-table stack-table" role="table" aria-label={name}>
        <thead role="rowgroup">
          <tr role="row">
            {head.map(([h, right]) => (
              <th key={h} scope="col" role="columnheader" className={right ? "num" : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((r, i) => (
            <tr key={i} role="row">
              {r.map((c, j) => (
                <td
                  key={j}
                  role="cell"
                  data-label={j === 0 ? undefined : head[j][0]}
                  className={head[j][1] ? "num" : undefined}
                >
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Balance per tax bucket for one account, whatever its kind. */
export function buckets(a: AccountPlan["account"]): [string, number][] {
  const n = (k: string) => num(a[k] as string | undefined);
  switch (a.kind) {
    case "cash":
      return [["Cash", n("balance")]];
    case "taxable":
      return [["Taxable (brokerage)", n("balance")]];
    case "traditional_ira":
      return [["Pre-tax", n("balance")]];
    case "hsa":
      return [["HSA", n("balance")]];
    case "alternative":
      return [["Alternative holdings", n("balance")]];
    case "roth_ira":
      return [["Roth", n("contributions") + n("earnings")]];
    case "employer_plan":
      return [
        ["Pre-tax", n("pre_tax")],
        ["Roth", n("roth_contributions") + n("roth_earnings")],
        ["After-tax", n("after_tax_basis") + n("after_tax_earnings")],
      ];
    default:
      return [["Other", n("balance")]];
  }
}

/** A read-only, printable one-page summary of every input of the current scenario. */
export default function PlanSummary({
  scenario: s,
  onOpenInput,
  saved,
  canOpen,
  printable = true,
  problems,
}: PlanSummaryProps) {
  const changes = saved ? diffScenarios(saved, s) : [];
  const people: [string, PersonPlan][] = [["taxpayer", s.taxpayer]];
  if (s.spouse) people.push(["spouse", s.spouse]);
  const nameOf = (role: string) => personName(personNames(s), role);
  const locationName = (id: string) =>
    [...(s.locations ?? []), ...(s.location ? [s.location] : [])].find((l) => l.id === id)?.name ??
    id;

  const personOop = hasPersonEntries(s);
  const oopLine = personOop
    ? `Out-of-pocket medical today: ${money(oopToday(s))} a year (${people
        .map(([role]) => {
          const phase = startPhase(s, role as Owner);
          const v = costsOf(s).find((c) => c.person === role)?.[phase]?.out_of_pocket_annual;
          return `${nameOf(role)} ${money(num(v))} ${PHASE_TITLE[phase].toLowerCase()}`;
        })
        .join(", ")}), by person and phase on the Health tab.`
    : `Out-of-pocket medical: ${money(num(s.spending.medical_annual))} a year (household).`;
  const accounts = s.accounts.map(
    (e) => ((e as { account?: AccountPlan["account"] }).account ?? e) as AccountPlan["account"],
  );
  const totals = new Map<string, number>();
  for (const a of accounts)
    for (const [b, v] of buckets(a)) totals.set(b, (totals.get(b) ?? 0) + v);
  const accountTotal = [...totals.values()].reduce((x, y) => x + y, 0);

  const returns = Object.entries(s.assumptions.returns);
  const mortgage = s.mortgage;
  const props = s.properties ?? [];
  const estate = s.estate;
  const entered = s.location_timeline ?? [];
  // As projected: the plan's location fills the years before the first entry.
  const timeline = effectiveTimeline(s);
  const coverage = s.health?.coverage ?? [];
  const oneOff = s.spending.one_off ?? [];
  const link = { onOpenInput, canOpen };
  const checklist: ChecklistItem[] | null = problems
    ? [
        ...problems,
        ...people.flatMap(([role]) => {
          const entry = costsOf(s).find((c) => c.person === role);
          return phasesReached(s, role as Owner)
            .filter((p) => entry?.[p]?.premium_annual == null || entry[p]?.premium_annual === "")
            .map((p) => ({
              key: `premium:${role}:${p}`,
              text: `${nameOf(role)}: ${PHASE_TITLE[p]} premium not entered (counted as $0)`,
              tab: "health",
            }));
        }),
        // D7: no typical dividend yield is assumed, so a brokerage left at 0 is listed.
        ...accounts
          .filter((a) => a.kind === "taxable" && num(a.dividend_yield as string | undefined) === 0)
          .map((a) => ({
            key: `dividends:${a.id}`,
            text: `${a.name || a.id}: dividends not entered (counted as 0% a year)`,
            tab: "accounts",
          })),
        ...[...housingNotices(s), locationNotice(s)]
          .filter((n): n is CostNotice => n !== null && n.level === "warn")
          .map((n) => ({ key: `notice:${n.key}`, text: n.text, tab: n.tab })),
      ]
    : null;

  return (
    <section className="plan-summary" aria-label="Plan summary">
      <PageAnswer>
        {`Check these inputs against your records: ${people.length === 1 ? "1 person" : `${people.length} people`}, ${accounts.length} account${accounts.length === 1 ? "" : "s"} worth ${money(accountTotal)} today.`}
        {saved &&
          (changes.length === 0
            ? " No changes since the saved version."
            : ` ${changes.length} change${changes.length === 1 ? "" : "s"} since the saved version.`)}
      </PageAnswer>
      <div className="summary-head">
        <h3>{s.name || "Plan summary"}</h3>
        {printable && (
          <button type="button" className="secondary no-print" onClick={() => window.print()}>
            Print
          </button>
        )}
      </div>

      {checklist && (
        <section className="summary-checklist" aria-label="Checklist">
          <h3>
            {checklist.length === 0
              ? "✓ All set"
              : `${checklist.length} thing${checklist.length === 1 ? "" : "s"} to check`}
          </h3>
          {checklist.length === 0 ? (
            <p>Nothing is missing or in error. Check the figures below against your records.</p>
          ) : (
            <ul>
              {checklist.map((c) => {
                const open = c.go ?? (c.tab ? () => onOpenInput(c.tab as string) : undefined);
                return (
                  <li key={c.key}>
                    {c.text}{" "}
                    {open && (
                      <button type="button" className="link" onClick={open}>
                        Edit ›
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {saved && (
        <details className="summary-changes no-print" open={changes.length > 0}>
          <summary>Changes since the saved version ({changes.length})</summary>
          {changes.length === 0 ? (
            <p>No changes.</p>
          ) : (
            <ul aria-label="Changed fields">
              {changes.map((c) => (
                <li key={c.path}>{`${c.path}: ${showValue(c.a)} -> ${showValue(c.b)}`}</li>
              ))}
            </ul>
          )}
        </details>
      )}

      <Section title="Household" tab="household" {...link}>
        <p>
          Filing status: <strong>{FILING[s.filing_status] ?? humanize(s.filing_status)}</strong>;
          plan runs {s.start_year} to {s.end_year ?? "the end of life expectancy"}.
        </p>
        <Table
          name="Household"
          head={[
            ["Person"],
            ["Name"],
            ["Born"],
            ["Age at start (years)", true],
            ["Retires"],
            ["Life expectancy (years)", true],
          ]}
          rows={people.map(([role, p]) => [
            role === "spouse" ? "Your spouse" : "You",
            p.name || dash,
            p.birth_date || dash,
            p.birth_date ? s.start_year - Number(p.birth_date.slice(0, 4)) : dash,
            p.retirement_date ?? dash,
            p.life_expectancy,
          ])}
        />
      </Section>

      <Section title="Accounts" tab="accounts" {...link}>
        <Table
          name="Accounts"
          head={[["Account"], ["Type"], ["Owner"], ["Balance ($)", true]]}
          rows={accounts.map((a) => [
            a.name || a.id,
            KIND_LABELS[a.kind] ?? humanize(a.kind),
            nameOf(a.owner),
            money(buckets(a).reduce((sum, [, v]) => sum + v, 0)),
          ])}
        />
        <Table
          name="Totals by tax bucket"
          head={[["Bucket"], ["Total ($)", true]]}
          rows={[
            ...[...totals].filter(([, v]) => v !== 0).map(([b, v]) => [b, money(v)]),
            [<strong key="t">All accounts</strong>, <strong key="v">{money(accountTotal)}</strong>],
          ]}
        />
      </Section>

      <Section title="Income and Social Security" tab="income" {...link}>
        <Table
          name="Income and Social Security"
          head={[
            ["Person"],
            ["Wages ($/year)", true],
            ["Retires"],
            ["Benefit at full age (PIA, $/month)", true],
            ["Claim age (years, months)", true],
          ]}
          rows={people.map(([role, p]) => {
            const ss = p.social_security;
            return [
              nameOf(role),
              money(num(p.wages)),
              p.retirement_date ?? dash,
              ss?.pia_monthly ? money(num(ss.pia_monthly)) : dash,
              ss ? `${ss.claim_age_years} y ${ss.claim_age_months} m` : dash,
            ];
          })}
        />
        {s.never_claim_social_security && <p>No Social Security is paid in this plan.</p>}
        {s.ss_claim_early_reinvest && (
          <p>Claims at 62 and invests the net benefit in its own account.</p>
        )}
      </Section>

      <Section title="Spending" tab="spending" {...link}>
        <p>
          While working, income left after tax, contributions and planned spending is spent. To
          invest more, enter a yearly contribution on an account.{" "}
          {s.reinvest_surplus
            ? `After retirement, surplus is reinvested in ${s.reinvest_surplus_to ?? "the chosen account"}.`
            : "After retirement, surplus is spent unless you turn on Reinvest surplus."}
        </p>
        <p>
          Spending: {money(num(s.spending.annual))} a year in today&apos;s dollars,{" "}
          {s.spending.indexed ? "rising with inflation" : "not indexed to inflation"}.{" "}
          {SPENDING_NOTE} {oopLine}
        </p>
        {oneOff.length > 0 && (
          <Table
            name="One-off spending"
            head={[["Year", true], ["Item"], ["Amount ($)", true]]}
            rows={oneOff.map((o) => [o.year, o.label || dash, money(num(o.amount))])}
          />
        )}
      </Section>

      <Section title="Health and cliffs" tab="health" {...link}>
        {coverage.length === 0 ? (
          <p>No coverage entered.</p>
        ) : (
          <Table
            name="Health coverage"
            head={[
              ["Person"],
              ["Coverage"],
              ["From", true],
              ["To", true],
              ["Premium ($/year)", true],
            ]}
            rows={coverage.map((c) => [
              nameOf(c.person),
              COVERAGE_LABELS[c.kind] ?? humanize(c.kind),
              c.start_year,
              c.end_year ?? dash,
              coveragePremium(c),
            ])}
          />
        )}
        <Table
          name="Other premiums"
          head={[["Person"], ["Phase"], ["Premium"], ["$/year (today's $)", true]]}
          rows={people.flatMap(([role]) => {
            const entry = costsOf(s).find((c) => c.person === role);
            const reached = phasesReached(s, role as Owner);
            return PHASE_ORDER.filter(
              (p) => reached.includes(p) || entry?.[p]?.premium_annual != null,
            ).map((p) => {
              const v = entry?.[p]?.premium_annual;
              return [
                nameOf(role),
                PHASE_TITLE[p],
                PREMIUM_WHAT[p],
                v == null || v === "" ? "not entered (counted as $0)" : money(num(v)),
              ];
            });
          })}
        />
        <p>
          Near-cliff warning margin: {money(num(s.health?.near_cliff_margin ?? "5000"))} of income.
        </p>
      </Section>

      <Section title="Where you live" tab="locations" {...link}>
        {timeline.length === 0 ? (
          <p>No place to live chosen: US federal tax only.</p>
        ) : (
          <Table
            name="Where you live"
            head={[["From (year)", true], ["Until (year)", true], ["Place"], ["Notes"]]}
            rows={timeline.map((seg, i) => [
              seg.start_year,
              i + 1 < timeline.length ? timeline[i + 1].start_year - 1 : "onward",
              locationName(seg.location_id),
              [
                entered.includes(seg) ? "" : "your plan's place (no move saved)",
                seg.sofa_exemption ? "SOFA exemption" : "",
                Object.values(seg.feie ?? {}).some((c) => c?.claim_feie) ? "FEIE claimed" : "",
              ]
                .filter(Boolean)
                .join(", ") || dash,
            ])}
          />
        )}
        <CostNotices notices={[locationNotice(s)].filter((n) => n !== null)} />
      </Section>

      <Section title="Housing" tab="mortgage" {...link}>
        <CostNotices notices={housingNotices(s)} />
        {s.home ? (
          <p>
            {`Home: ${money(num(s.home.value))} in ${locationName(s.home.location_id)}${
              s.home.primary_residence === false ? "" : ", primary residence"
            }${s.home.sold_year ? `, sold ${s.home.sold_year}` : ""}`}
          </p>
        ) : (
          <p>No home entered.</p>
        )}
        {mortgage ? (
          <p>
            {`Mortgage: ${money(num(mortgage.balance))} at ${percent(mortgage.annual_rate, 2)}, ${money(
              num(mortgage.monthly_payment),
            )}/month, ${mortgage.remaining_months} months left, ${capitalize(mortgage.policy)}`}
          </p>
        ) : (
          <p>No mortgage.</p>
        )}
        {props.length === 0 ? (
          <p>No other properties.</p>
        ) : (
          <Table
            name="Properties"
            head={[
              ["Property"],
              ["Location"],
              ["Value ($)", true],
              ["Rented"],
              ["Rent ($/month)", true],
              ["Sale"],
            ]}
            rows={props.map((p) => [
              p.label || p.id,
              locationName(p.location_id),
              money(num(p.value)),
              p.rented ? "Rented" : "No",
              p.rented ? money(num(p.monthly_rent)) : dash,
              p.sold_year ? `Sold ${p.sold_year}` : "No sale",
            ])}
          />
        )}
      </Section>

      <Section title="Assumptions" tab="assumptions" {...link}>
        <p>Inflation: {percent(s.assumptions.inflation)} a year</p>
        {s.assumptions.health_inflation != null && (
          <p>Health inflation: {percent(s.assumptions.health_inflation)} a year</p>
        )}
        <Table
          name="Returns"
          head={[["Asset class"], ["Return (% a year)", true]]}
          rows={returns.map(([k, v]) => [humanize(capitalize(k)), percent(v)])}
        />
      </Section>

      <Section title="Estate and heirs" tab="estate" {...link}>
        {estate && estate.heirs.length > 0 ? (
          <>
            <Table
              name="Heirs"
              head={[["Heir"], ["Relationship"], ["Born"], ["Other income ($/year)", true]]}
              rows={estate.heirs.map((h) => [
                h.name,
                humanize(h.relationship),
                h.birth_date,
                money(num(h.income)),
              ])}
            />
            <p>
              Heirs&apos; withdrawals: {humanize(estate.heir_policy)}. Spouse:{" "}
              {humanize(estate.spouse_election)}.
            </p>
          </>
        ) : (
          <p>No heirs entered.</p>
        )}
      </Section>
    </section>
  );
}
