import { useRef, useState, type ReactNode, type RefObject } from "react";
import type {
  AccountPlan,
  CoverageKind,
  CoveragePeriod,
  HealthPlan,
  PersonPlan,
  Scenario,
} from "./api";
import EstateFields from "./EstateFields";
import { fromPercent, toPercent } from "./format";
import { LocationsSection, MortgageSection } from "./LocationPanel";
import { Badge, TabBar, TabPanel, useTabState } from "./Tabs";

type Owner = "taxpayer" | "spouse";

const KIND_LABELS: Record<string, string> = {
  cash: "Cash",
  taxable: "Taxable brokerage",
  traditional_ira: "Traditional IRA",
  roth_ira: "Roth IRA",
  employer_plan: "401(k)/403(b)/457(b)",
  hsa: "HSA",
};

// Balance fields shown for each account kind: [field, label].
const BALANCE_FIELDS: Record<string, [string, string][]> = {
  cash: [["balance", "Balance"]],
  taxable: [
    ["balance", "Balance"],
    ["cost_basis", "Cost basis"],
  ],
  traditional_ira: [["balance", "Balance"]],
  hsa: [["balance", "Balance"]],
  roth_ira: [
    ["contributions", "Contributions (basis)"],
    ["earnings", "Earnings"],
  ],
  employer_plan: [
    ["pre_tax", "Pre-tax"],
    ["roth_contributions", "Roth contributions"],
    ["roth_earnings", "Roth earnings"],
  ],
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function MoneyInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: unknown;
  onChange: (v: string) => void;
}) {
  return (
    <Field label={label}>
      <input
        type="number"
        min={0}
        step={1}
        inputMode="decimal"
        value={value == null ? "" : String(value)}
        onChange={(e) => onChange(e.target.value === "" ? "0" : e.target.value)}
      />
    </Field>
  );
}

function PercentInput({
  label,
  value,
  onChange,
  min = -100,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (v: string) => void;
  min?: number;
}) {
  return (
    <Field label={`${label} (%)`}>
      <input
        type="number"
        step={0.1}
        min={min}
        max={100}
        value={toPercent(value)}
        onChange={(e) => onChange(fromPercent(e.target.value))}
      />
    </Field>
  );
}

function PersonFields({
  title,
  person,
  onChange,
}: {
  title: string;
  person: PersonPlan;
  onChange: (p: PersonPlan) => void;
}) {
  const set = (patch: Partial<PersonPlan>) => onChange({ ...person, ...patch });
  return (
    <fieldset>
      <legend>{title}</legend>
      <Field label="Name (for labels)">
        <input value={person.name ?? ""} onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <Field label="Birth date">
        <input
          type="date"
          value={person.birth_date}
          onChange={(e) => set({ birth_date: e.target.value })}
        />
      </Field>
      <Field label="Retirement date (first day not working)">
        <input
          type="date"
          value={person.retirement_date ?? ""}
          onChange={(e) => set({ retirement_date: e.target.value || null })}
        />
      </Field>
      <Field label="Life expectancy (age)">
        <input
          type="number"
          min={50}
          max={120}
          value={person.life_expectancy}
          onChange={(e) => set({ life_expectancy: Number(e.target.value) })}
        />
      </Field>
      <Field label="Death year (blank: lives to the end; enter a year or an age below)">
        <input
          type="number"
          min={1900}
          max={9999}
          value={person.death_year ?? ""}
          onChange={(e) => set({ death_year: e.target.value ? Number(e.target.value) : null })}
        />
      </Field>
      <Field label="… or age at death">
        <input
          type="number"
          min={0}
          max={120}
          value={person.death_year ? person.death_year - Number(person.birth_date.slice(0, 4)) : ""}
          onChange={(e) =>
            set({
              death_year: e.target.value
                ? Number(person.birth_date.slice(0, 4)) + Number(e.target.value)
                : null,
            })
          }
        />
      </Field>
    </fieldset>
  );
}

/** Wages and Social Security for one person (the Income and Social Security tab). */
function PersonIncomeFields({
  title,
  person,
  onChange,
}: {
  title: string;
  person: PersonPlan;
  onChange: (p: PersonPlan) => void;
}) {
  const ss = person.social_security;
  const set = (patch: Partial<PersonPlan>) => onChange({ ...person, ...patch });
  return (
    <fieldset>
      <legend>{title}</legend>
      <MoneyInput
        label="Annual wages (today's $)"
        value={person.wages}
        onChange={(v) => set({ wages: v })}
      />
      <MoneyInput
        label="Social Security PIA, monthly (today's $)"
        value={ss?.pia_monthly ?? ""}
        onChange={(v) =>
          set({
            social_security:
              Number(v) > 0
                ? {
                    claim_age_years: ss?.claim_age_years ?? 67,
                    claim_age_months: ss?.claim_age_months ?? 0,
                    pia_monthly: v,
                  }
                : null,
          })
        }
      />
      {ss && (
        <div className="row">
          <Field label="Claim age (years)">
            <input
              type="number"
              min={62}
              max={70}
              value={ss.claim_age_years}
              onChange={(e) =>
                set({ social_security: { ...ss, claim_age_years: Number(e.target.value) } })
              }
            />
          </Field>
          <Field label="and months">
            <input
              type="number"
              min={0}
              max={11}
              value={ss.claim_age_months}
              onChange={(e) =>
                set({ social_security: { ...ss, claim_age_months: Number(e.target.value) } })
              }
            />
          </Field>
        </div>
      )}
    </fieldset>
  );
}

// Prefix for new account names: "401(k) 2", "Roth IRA 1".
const NAME_PREFIX: Record<string, string> = { ...KIND_LABELS, employer_plan: "401(k)" };

const PLAN_TYPES: [string, string][] = [
  ["401k", "401(k)"],
  ["403b", "403(b)"],
  ["457b", "457(b)"],
];

// Mix given to new accounts (cash accounts are all cash).
const DEFAULT_MIX = { stocks: "0.60", bonds: "0.40" };

function newAccount(kind: string, scenario: Scenario): AccountPlan {
  // Number per kind, skipping ids and names already in the plan (after a removal, or in a saved
  // plan), so a second 401(k) is "401(k) 2" with a fresh id.
  const ids = new Set(scenario.accounts.map((p) => p.account.id));
  const names = new Set(scenario.accounts.map((p) => p.account.name));
  const prefix = NAME_PREFIX[kind] ?? kind;
  const slug = kind.split("_").join("-");
  let n = scenario.accounts.filter((p) => p.account.kind === kind).length + 1;
  while (ids.has(`${slug}-${n}`) || names.has(`${prefix} ${n}`)) n += 1;
  const base = { kind, id: `${slug}-${n}`, name: `${prefix} ${n}`, owner: "taxpayer" };
  const account =
    kind === "roth_ira"
      ? {
          ...base,
          contributions: "0",
          earnings: "0",
          first_contribution_year: scenario.start_year,
        }
      : kind === "taxable"
        ? { ...base, balance: "0", cost_basis: "0" }
        : kind === "employer_plan"
          ? {
              ...base,
              plan_type: "401k",
              employer: "",
              pre_tax: "0",
              roth_contributions: "0",
              roth_earnings: "0",
              roth_percentage: "0",
              separation_year: null,
            }
          : { ...base, balance: "0" };
  const plan: AccountPlan = {
    account,
    asset_mix: kind === "cash" ? null : { ...DEFAULT_MIX },
  };
  // Blank separation year: still working there, so the plan's separation is the retirement year.
  if (kind === "employer_plan") plan.current_employer = true;
  return plan;
}

function EmployerPlanFields({
  plan,
  setAccount,
  onChange,
}: {
  plan: AccountPlan;
  setAccount: (patch: Record<string, unknown>) => void;
  onChange: (p: AccountPlan) => void;
}) {
  const a = plan.account;
  const separation = plan.current_employer ? "" : ((a.separation_year as number | null) ?? "");
  return (
    <>
      <Field label="Employer name">
        <input
          value={(a.employer as string | undefined) ?? ""}
          onChange={(e) => setAccount({ employer: e.target.value })}
        />
      </Field>
      <Field label="Plan type">
        <select
          value={(a.plan_type as string | undefined) ?? "401k"}
          onChange={(e) => setAccount({ plan_type: e.target.value })}
        >
          {PLAN_TYPES.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Separation year (blank = still working there)">
        <input
          type="number"
          min={1900}
          max={9999}
          value={separation}
          onChange={(e) => {
            const year = e.target.value ? Number(e.target.value) : null;
            // Still working there: the engine uses the owner's retirement year.
            onChange({
              ...plan,
              account: { ...a, separation_year: year },
              current_employer: year === null,
            });
          }}
        />
      </Field>
      <p className="muted help">
        Rule of 55 and the still-working RMD delay apply to this plan only.
      </p>
    </>
  );
}

function AccountFields({
  plan,
  owners,
  startYear,
  onChange,
  onRemove,
}: {
  plan: AccountPlan;
  owners: Owner[];
  startYear: number;
  onChange: (p: AccountPlan) => void;
  onRemove: () => void;
}) {
  const a = plan.account;
  const setAccount = (patch: Record<string, unknown>) => {
    const next = { ...a, ...patch };
    // Roth money needs the year its 5-year clock started.
    if (a.kind === "roth_ira" && Number(next.contributions) > 0 && !next.first_contribution_year)
      next.first_contribution_year = startYear;
    if (
      a.kind === "employer_plan" &&
      Number(next.roth_contributions) > 0 &&
      !next.roth_first_contribution_year
    )
      next.roth_first_contribution_year = startYear;
    onChange({ ...plan, account: next });
  };
  const stocks = plan.asset_mix ? Math.round(Number(plan.asset_mix.stocks ?? 0) * 100) : null;
  const contributions = plan.contributions ?? {};
  const contributionField = a.kind === "employer_plan" ? "employee_deferral" : "amount";
  const name = a.name || a.id;
  return (
    <fieldset className="account">
      <legend>
        {name} <span className="muted">({KIND_LABELS[a.kind] ?? a.kind})</span>
      </legend>
      <Field label="Name">
        <input value={a.name ?? ""} onChange={(e) => setAccount({ name: e.target.value })} />
      </Field>
      <Field label="Owner">
        <select value={a.owner} onChange={(e) => setAccount({ owner: e.target.value })}>
          {owners.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </Field>
      {a.kind === "employer_plan" && (
        <EmployerPlanFields plan={plan} setAccount={setAccount} onChange={onChange} />
      )}
      {(BALANCE_FIELDS[a.kind] ?? []).map(([field, label]) => (
        <MoneyInput
          key={field}
          label={label}
          value={a[field] ?? "0"}
          onChange={(v) => setAccount({ [field]: v })}
        />
      ))}
      {a.kind === "employer_plan" && (
        <>
          <PercentInput
            label="Roth share of my contributions"
            min={0}
            value={(a.roth_percentage as string | undefined) ?? "0"}
            onChange={(v) => setAccount({ roth_percentage: v })}
          />
          <p className="muted help">
            Share of your own deferrals made as designated Roth; the rest goes in pre-tax. Employer
            match stays pre-tax.
          </p>
        </>
      )}
      {a.kind !== "cash" && (
        <MoneyInput
          label={
            a.kind === "employer_plan"
              ? "Yearly deferral while working"
              : "Yearly contribution while working"
          }
          value={contributions[contributionField] ?? "0"}
          onChange={(v) =>
            onChange({ ...plan, contributions: { ...contributions, [contributionField]: v } })
          }
        />
      )}
      {a.kind === "employer_plan" && (
        <MoneyInput
          label="Yearly employer match"
          value={contributions.employer ?? "0"}
          onChange={(v) => onChange({ ...plan, contributions: { ...contributions, employer: v } })}
        />
      )}
      {stocks !== null && (
        <details className="advanced">
          <summary>Advanced: asset mix</summary>
          <p className="muted help">
            Growth uses the plan-wide stock and bond returns at this mix.
          </p>
          <Field label="Stocks (%), rest bonds">
            <input
              type="number"
              min={0}
              max={100}
              step={5}
              value={stocks}
              onChange={(e) => {
                const s = Math.min(100, Math.max(0, Math.round(Number(e.target.value))));
                onChange({
                  ...plan,
                  asset_mix: { stocks: (s / 100).toFixed(2), bonds: ((100 - s) / 100).toFixed(2) },
                });
              }}
            />
          </Field>
        </details>
      )}
      <button type="button" className="secondary" onClick={onRemove}>
        Remove {name}
      </button>
    </fieldset>
  );
}

const COVERAGE_LABELS: Record<CoverageKind, string> = {
  employer: "Employer plan",
  aca: "ACA marketplace",
  medicare: "Medicare",
  other: "Other / none",
};

const EMPTY_HEALTH: HealthPlan = {
  coverage: [],
  household_size: null,
  prior_magi: {},
  near_cliff_margin: "5000",
};

function CoverageFields({
  period,
  owners,
  onChange,
  onRemove,
}: {
  period: CoveragePeriod;
  owners: Owner[];
  onChange: (p: CoveragePeriod) => void;
  onRemove: () => void;
}) {
  const set = (patch: Partial<CoveragePeriod>) => onChange({ ...period, ...patch });
  return (
    <div
      className="health-row"
      role="group"
      aria-label={`Coverage ${period.person} from ${period.start_year}`}
    >
      <Field label="Person">
        <select value={period.person} onChange={(e) => set({ person: e.target.value })}>
          {owners.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Coverage">
        <select
          value={period.kind}
          onChange={(e) => {
            const kind = e.target.value as CoverageKind;
            set(
              kind === "aca"
                ? { kind, slcsp_annual: period.slcsp_annual ?? "0" }
                : { kind, slcsp_annual: null, premium_annual: null },
            );
          }}
        >
          {(Object.keys(COVERAGE_LABELS) as CoverageKind[]).map((k) => (
            <option key={k} value={k}>
              {COVERAGE_LABELS[k]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="From year">
        <input
          type="number"
          value={period.start_year}
          onChange={(e) => set({ start_year: Number(e.target.value) })}
        />
      </Field>
      <Field label="To year (blank: end)">
        <input
          type="number"
          value={period.end_year ?? ""}
          onChange={(e) => set({ end_year: e.target.value ? Number(e.target.value) : null })}
        />
      </Field>
      {period.kind === "aca" && (
        <>
          <MoneyInput
            label="Benchmark SLCSP premium, yearly (today's $)"
            value={period.slcsp_annual ?? "0"}
            onChange={(v) => set({ slcsp_annual: v })}
          />
          <MoneyInput
            label="Plan premium, yearly (blank: benchmark)"
            value={period.premium_annual ?? ""}
            onChange={(v) => set({ premium_annual: Number(v) > 0 ? v : null })}
          />
        </>
      )}
      {period.kind === "medicare" && (
        <label className="check">
          <input
            type="checkbox"
            checked={period.part_d ?? true}
            onChange={(e) => set({ part_d: e.target.checked })}
          />
          Part D
        </label>
      )}
      <button type="button" className="secondary" onClick={onRemove}>
        Remove coverage
      </button>
    </div>
  );
}

function HealthFields({
  scenario,
  owners,
  onChange,
}: {
  scenario: Scenario;
  owners: Owner[];
  onChange: (patch: Partial<Scenario>) => void;
}) {
  const health = { ...EMPTY_HEALTH, ...scenario.health };
  const setHealth = (patch: Partial<HealthPlan>) => onChange({ health: { ...health, ...patch } });
  const priorYears = [scenario.start_year - 2, scenario.start_year - 1];
  const cliff = scenario.law?.aca_subsidy_cliff ?? null;
  const loc = scenario.location;
  const expansion = loc?.medicaid_expansion.value;
  return (
    <fieldset>
      <legend>Health coverage and cliffs</legend>
      <p className="muted">
        Years without a row: employer plan while working, Medicare from 65, otherwise other/none.
        Enter the benchmark (second-lowest-cost silver) premium from HealthCare.gov for each ACA
        year range.
      </p>
      {health.coverage.map((c, i) => (
        <CoverageFields
          key={i}
          period={c}
          owners={owners}
          onChange={(p) =>
            setHealth({ coverage: health.coverage.map((x, j) => (j === i ? p : x)) })
          }
          onRemove={() => setHealth({ coverage: health.coverage.filter((_, j) => j !== i) })}
        />
      ))}
      <button
        type="button"
        className="secondary"
        onClick={() =>
          setHealth({
            coverage: [
              ...health.coverage,
              {
                person: "taxpayer",
                kind: "aca",
                start_year: scenario.start_year,
                slcsp_annual: "0",
              },
            ],
          })
        }
      >
        Add coverage
      </button>
      <div className="row">
        <Field label="Household size for FPL (blank: the people in the plan)">
          <input
            type="number"
            min={1}
            max={20}
            value={health.household_size ?? ""}
            onChange={(e) =>
              setHealth({ household_size: e.target.value ? Number(e.target.value) : null })
            }
          />
        </Field>
        {priorYears.map((y) => (
          <MoneyInput
            key={y}
            label={`IRMAA MAGI for ${y} (sets ${y + 2} premiums)`}
            value={health.prior_magi[String(y)] ?? ""}
            onChange={(v) => {
              const next = { ...health.prior_magi };
              if (Number(v) > 0) next[String(y)] = v;
              else delete next[String(y)];
              setHealth({ prior_magi: next });
            }}
          />
        ))}
      </div>
      <Field label="ACA 400% FPL subsidy cliff (law scenario)">
        <select
          value={cliff === null ? "rules" : cliff ? "on" : "off"}
          onChange={(e) =>
            onChange({
              law: {
                aca_subsidy_cliff: e.target.value === "rules" ? null : e.target.value === "on",
              },
            })
          }
        >
          <option value="rules">As in the tax rules</option>
          <option value="on">On (no credit above 400% FPL)</option>
          <option value="off">Off (credit continues above 400%)</option>
        </select>
      </Field>
      <p className="muted">
        Location:{" "}
        {loc ? `${loc.name || loc.id}${loc.us_resident ? "" : " (not US-resident)"}` : "none"}.
        Medicaid adult group:{" "}
        {expansion === true
          ? "covered (expansion state)"
          : expansion === false
            ? "not covered"
            : "unknown, not evaluated"}
        {loc?.medicaid_expansion.source &&
          ` (source: ${loc.medicaid_expansion.source}, verified ${loc.medicaid_expansion.verified})`}
        .
      </p>
    </fieldset>
  );
}

/** The input tabs, in order, and the sections each one holds. */
export const INPUT_TABS = [
  { id: "household", label: "Household", sections: ["Household", "Taxpayer", "Spouse"] },
  {
    id: "accounts",
    label: "Accounts and 401(k)s",
    sections: ["Accounts (balances at December 31 before the start year)"],
  },
  {
    id: "income",
    label: "Income and Social Security",
    sections: ["Taxpayer wages and Social Security", "Spouse wages and Social Security"],
  },
  { id: "spending", label: "Spending", sections: ["Spending"] },
  { id: "health", label: "Health and cliffs", sections: ["Health coverage and cliffs"] },
  { id: "locations", label: "Locations and timeline", sections: ["Locations and timeline"] },
  {
    id: "mortgage",
    label: "Mortgage and housing",
    sections: ["Mortgage", "Home (property taxes)"],
  },
  { id: "assumptions", label: "Assumptions and markets", sections: ["Assumptions"] },
  { id: "estate", label: "Estate and heirs", sections: ["Estate: heirs and beneficiaries"] },
] as const;

export type InputTab = (typeof INPUT_TABS)[number]["id"];
export const INPUT_TAB_IDS: string[] = INPUT_TABS.map((t) => t.id);

/** The input tab holding a scenario field, from a validation path like "taxpayer.birth_date". */
export function inputTabOf(path: string): InputTab | null {
  const [head, next] = path.split(".");
  if (["name", "filing_status", "start_year", "end_year"].includes(head)) return "household";
  if (head === "taxpayer" || head === "spouse")
    return next === "wages" || next === "social_security" ? "income" : "household";
  if (head === "accounts") return "accounts";
  if (head === "spending") return "spending";
  if (head === "health" || head === "law") return "health";
  if (head === "locations" || head === "location_timeline") return "locations";
  if (head === "assumptions") return next === "fx" ? "locations" : "assumptions";
  if (head === "mortgage" || head === "home") return "mortgage";
  if (head === "estate") return "estate";
  return null;
}

/** Fields the browser rejects (out of range, bad date), counted per tab panel; recounted on
 * every edit in the form. */
function useInvalidCounts(
  form: RefObject<HTMLFormElement | null>,
): [Record<string, number>, () => void] {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const recount = () => {
    const next: Record<string, number> = {};
    for (const t of INPUT_TABS) {
      const panel = form.current?.querySelector(`#input-panel-${t.id}`);
      const n = Array.from(panel?.querySelectorAll("input, select") ?? []).filter(
        (el) => !(el as HTMLInputElement).validity.valid,
      ).length;
      if (n) next[t.id] = n;
    }
    setCounts((old) => (canonicalCounts(old) === canonicalCounts(next) ? old : next));
  };
  return [counts, recount];
}

const canonicalCounts = (c: Record<string, number>) =>
  JSON.stringify(Object.entries(c).sort(([a], [b]) => (a < b ? -1 : 1)));

/** All plan inputs, one tab per area. Every tab stays mounted (inputs are light), so field
 * validity can be counted on tabs that are not shown. */
export default function ScenarioForm({
  scenario,
  onChange,
  errors = [],
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
  /** Validation paths from the server ("taxpayer.birth_date"), badged on their tab. */
  errors?: string[];
}) {
  const set = (patch: Partial<Scenario>) => onChange({ ...scenario, ...patch });
  const owners: Owner[] = scenario.spouse ? ["taxpayer", "spouse"] : ["taxpayer"];
  const returns = scenario.assumptions.returns;
  const setReturn = (cls: string, v: string) =>
    set({ assumptions: { ...scenario.assumptions, returns: { ...returns, [cls]: v } } });
  const [tab, setTab] = useTabState("in", INPUT_TAB_IDS, "household");
  const ref = useRef<HTMLFormElement>(null);
  const [invalid, recount] = useInvalidCounts(ref);
  const serverErrors: Record<string, number> = {};
  for (const p of errors) {
    const t = inputTabOf(p);
    if (t) serverErrors[t] = (serverErrors[t] ?? 0) + 1;
  }
  const tabs = INPUT_TABS.map((t) => {
    const n = (invalid[t.id] ?? 0) + (serverErrors[t.id] ?? 0);
    return {
      id: t.id,
      label: t.label,
      badge: n ? (
        <Badge kind="danger">
          {n} error{n === 1 ? "" : "s"}
        </Badge>
      ) : undefined,
    };
  });
  const panel = (id: InputTab, children: ReactNode) => (
    <TabPanel prefix="input" id={id} active={tab === id}>
      <div className="tab-grid">{children}</div>
    </TabPanel>
  );

  return (
    <form
      ref={ref}
      className="scenario-form"
      aria-label="Scenario"
      onSubmit={(e) => e.preventDefault()}
      onChange={recount}
    >
      <TabBar label="Plan inputs" prefix="input" tabs={tabs} active={tab} onSelect={setTab} />
      {panel(
        "household",
        <>
          <fieldset>
            <legend>Household</legend>
            <Field label="Scenario name">
              <input value={scenario.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label="Filing status">
              <select
                value={scenario.filing_status}
                onChange={(e) => {
                  const status = e.target.value;
                  if (status === "mfj") set({ filing_status: status });
                  else
                    set({
                      filing_status: status,
                      spouse: null,
                      accounts: scenario.accounts.filter((a) => a.account.owner !== "spouse"),
                    });
                }}
              >
                <option value="mfj">Married filing jointly</option>
                <option value="single">Single</option>
                <option value="hoh">Head of household</option>
              </select>
            </Field>
            <Field label="Start year">
              <input
                type="number"
                value={scenario.start_year}
                onChange={(e) => set({ start_year: Number(e.target.value) })}
              />
            </Field>
            <Field label="End year (blank: last life expectancy)">
              <input
                type="number"
                value={scenario.end_year ?? ""}
                onChange={(e) => set({ end_year: e.target.value ? Number(e.target.value) : null })}
              />
            </Field>
          </fieldset>

          <PersonFields
            title="Taxpayer"
            person={scenario.taxpayer}
            onChange={(p) => set({ taxpayer: p })}
          />
          {scenario.spouse && (
            <PersonFields
              title="Spouse"
              person={scenario.spouse}
              onChange={(p) => set({ spouse: p })}
            />
          )}
        </>,
      )}

      {panel(
        "income",
        <>
          <PersonIncomeFields
            title="Taxpayer wages and Social Security"
            person={scenario.taxpayer}
            onChange={(p) => set({ taxpayer: p })}
          />
          {scenario.spouse && (
            <PersonIncomeFields
              title="Spouse wages and Social Security"
              person={scenario.spouse}
              onChange={(p) => set({ spouse: p })}
            />
          )}
        </>,
      )}

      {panel(
        "spending",
        <fieldset>
          <legend>Spending</legend>
          <MoneyInput
            label="Annual spending (today's $)"
            value={scenario.spending.annual}
            onChange={(v) => set({ spending: { ...scenario.spending, annual: v } })}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={scenario.spending.indexed}
              onChange={(e) =>
                set({ spending: { ...scenario.spending, indexed: e.target.checked } })
              }
            />
            Rise with inflation
          </label>
          <p className="muted help">
            The spending strategy (4% rule, guardrails, …) is on the strategy bar and the Monte
            Carlo tab.
          </p>
        </fieldset>,
      )}

      {panel(
        "assumptions",
        <fieldset>
          <legend>Assumptions</legend>
          <p className="muted help">
            Fixed growth rates for the projection; the market model for Monte Carlo is on the
            strategy bar and the Monte Carlo tab.
          </p>
          <PercentInput
            label="Inflation"
            value={scenario.assumptions.inflation}
            onChange={(v) => set({ assumptions: { ...scenario.assumptions, inflation: v } })}
          />
          <PercentInput
            label="Stocks return"
            value={returns.stocks}
            onChange={(v) => setReturn("stocks", v)}
          />
          <PercentInput
            label="Bonds return"
            value={returns.bonds}
            onChange={(v) => setReturn("bonds", v)}
          />
          <PercentInput
            label="Cash return"
            value={returns.cash}
            onChange={(v) => setReturn("cash", v)}
          />
          <PercentInput
            label="Real estate return"
            value={returns.real_estate}
            onChange={(v) => setReturn("real_estate", v)}
          />
        </fieldset>,
      )}

      {panel("health", <HealthFields scenario={scenario} owners={owners} onChange={set} />)}

      {panel("locations", <LocationsSection scenario={scenario} onChange={onChange} />)}

      {panel("mortgage", <MortgageSection scenario={scenario} onChange={onChange} />)}

      {panel(
        "accounts",
        <fieldset className="accounts">
          <legend>Accounts (balances at December 31 before the start year)</legend>
          <div className="account-grid">
            {scenario.accounts.map((plan, i) => (
              <AccountFields
                key={plan.account.id}
                plan={plan}
                owners={owners}
                startYear={scenario.start_year}
                onChange={(p) =>
                  set({ accounts: scenario.accounts.map((x, j) => (j === i ? p : x)) })
                }
                onRemove={() => set({ accounts: scenario.accounts.filter((_, j) => j !== i) })}
              />
            ))}
          </div>
          <Field label="Add account">
            <select
              value=""
              onChange={(e) => {
                if (e.target.value)
                  set({ accounts: [...scenario.accounts, newAccount(e.target.value, scenario)] });
              }}
            >
              <option value="">Choose a type…</option>
              {["cash", "taxable", "traditional_ira", "roth_ira", "employer_plan"].map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </Field>
        </fieldset>,
      )}

      {panel("estate", <EstateFields scenario={scenario} onChange={set} />)}
    </form>
  );
}
