import type { ReactNode } from "react";
import type { AccountPlan, PersonPlan, Scenario } from "./api";
import { fromPercent, toPercent } from "./format";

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
  const ss = person.social_security;
  const set = (patch: Partial<PersonPlan>) => onChange({ ...person, ...patch });
  return (
    <fieldset>
      <legend>{title}</legend>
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
      <MoneyInput
        label="Annual wages (today's $)"
        value={person.wages}
        onChange={(v) => set({ wages: v })}
      />
      <Field label="Life expectancy (age)">
        <input
          type="number"
          min={50}
          max={120}
          value={person.life_expectancy}
          onChange={(e) => set({ life_expectancy: Number(e.target.value) })}
        />
      </Field>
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

function newAccount(kind: string, scenario: Scenario): AccountPlan {
  const n = scenario.accounts.length + 1;
  const id = `${kind.replace("_", "-")}-${n}`;
  const base = { kind, id, name: `${KIND_LABELS[kind]} ${n}`, owner: "taxpayer" };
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
        : { ...base, balance: "0" };
  return {
    account,
    asset_mix: kind === "cash" ? null : { stocks: "0.60", bonds: "0.40" },
  };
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
      {(BALANCE_FIELDS[a.kind] ?? []).map(([field, label]) => (
        <MoneyInput
          key={field}
          label={label}
          value={a[field] ?? "0"}
          onChange={(v) => setAccount({ [field]: v })}
        />
      ))}
      {stocks !== null && (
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
      <button type="button" className="secondary" onClick={onRemove}>
        Remove {name}
      </button>
    </fieldset>
  );
}

export default function ScenarioForm({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
}) {
  const set = (patch: Partial<Scenario>) => onChange({ ...scenario, ...patch });
  const owners: Owner[] = scenario.spouse ? ["taxpayer", "spouse"] : ["taxpayer"];
  const returns = scenario.assumptions.returns;
  const setReturn = (cls: string, v: string) =>
    set({ assumptions: { ...scenario.assumptions, returns: { ...returns, [cls]: v } } });

  return (
    <form className="scenario-form" aria-label="Scenario" onSubmit={(e) => e.preventDefault()}>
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

      <fieldset>
        <legend>Spending and assumptions</legend>
        <MoneyInput
          label="Annual spending (today's $)"
          value={scenario.spending.annual}
          onChange={(v) => set({ spending: { ...scenario.spending, annual: v } })}
        />
        <label className="check">
          <input
            type="checkbox"
            checked={scenario.spending.indexed}
            onChange={(e) => set({ spending: { ...scenario.spending, indexed: e.target.checked } })}
          />
          Rise with inflation
        </label>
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
      </fieldset>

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
            {["cash", "taxable", "traditional_ira", "roth_ira"].map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </Field>
      </fieldset>
    </form>
  );
}
