import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type {
  AccountPlan,
  CoverageKind,
  CoveragePeriod,
  HealthPlan,
  PersonPlan,
  PlanFeatures,
  ProjectionResult,
  Scenario,
} from "./api";
import EstateFields from "./EstateFields";
import { fromPercent, money, toPercent } from "./format";
import { capitalize } from "./labels";
import { LocationsSection, MortgageSection } from "./LocationPanel";
import OneOffSpendingFields from "./OneOffSpending";
import { buckets } from "./PlanSummary";
import RepeatingList, { RecountContext } from "./RepeatingList";
import Sidebar from "./Sidebar";
import { Badge, TabPanel, useTabState, type TabDef } from "./Tabs";
import { contributionSplits, type ContributionSplit } from "./YearTable";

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
    ["after_tax_basis", "After-tax basis"],
    ["after_tax_earnings", "After-tax earnings"],
  ],
};

// Plan balances that need the "after-tax contributions" feature (the engine rejects them without).
const AFTER_TAX_BALANCES = new Set(["after_tax_basis", "after_tax_earnings"]);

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
  disabled = false,
}: {
  label: string;
  value: unknown;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <Field label={label}>
      <input
        type="number"
        min={0}
        step={1}
        inputMode="decimal"
        disabled={disabled}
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
  ssOff = false,
  claimLocked = false,
}: {
  title: string;
  person: PersonPlan;
  onChange: (p: PersonPlan) => void;
  /** The plan never claims Social Security: the entries stay saved but are ignored. */
  ssOff?: boolean;
  /** The plan claims at 62 and reinvests: the claim age shows 62 and the saved one is kept. */
  claimLocked?: boolean;
}) {
  const ss = person.social_security;
  const set = (patch: Partial<PersonPlan>) => onChange({ ...person, ...patch });
  const locked = claimLocked && ss?.pia_monthly != null; // a benefit already received is unchanged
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
        disabled={ssOff}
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
              value={locked ? 62 : ss.claim_age_years}
              disabled={ssOff || locked}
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
              value={locked ? 0 : ss.claim_age_months}
              disabled={ssOff || locked}
              onChange={(e) =>
                set({ social_security: { ...ss, claim_age_months: Number(e.target.value) } })
              }
            />
          </Field>
        </div>
      )}
      {ssOff && (
        <p className="muted help">
          Saved, but ignored while Social Security is switched off for the plan.
        </p>
      )}
      {locked && !ssOff && (
        <p className="muted help">Locked to 62 while this is on; your saved claim age is kept</p>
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
        ? {
            ...base,
            balance: "0",
            cost_basis: "0",
            dividend_yield: "0",
            qualified_dividend_share: "1",
            realized_gain_yield: "0",
          }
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
              after_tax_basis: "0",
              after_tax_earnings: "0",
              features: {
                allows_after_tax: false,
                allows_in_plan_roth_conversion: false,
                allows_roth_employer_contributions: false,
              },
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

/** A copy of an account with a fresh id and name ("Alex 401(k) copy"). */
function duplicateAccount(plan: AccountPlan, scenario: Scenario): AccountPlan {
  const copy = structuredClone(plan);
  const ids = new Set(scenario.accounts.map((p) => p.account.id));
  const names = new Set(scenario.accounts.map((p) => p.account.name));
  const base = copy.account.name || copy.account.id;
  let n = 1;
  const nameOf = () => (n === 1 ? `${base} copy` : `${base} copy ${n}`);
  while (ids.has(`${copy.account.id}-copy-${n}`) || names.has(nameOf())) n += 1;
  copy.account.id = `${copy.account.id}-copy-${n}`;
  copy.account.name = nameOf();
  return copy;
}

const accountBalance = (p: AccountPlan) => buckets(p.account).reduce((s, [, v]) => s + v, 0);

/** The row warning for an account: a negative balance or contribution (the form rejects both). */
function accountWarning(p: AccountPlan): string | null {
  const bad = (v: unknown) => Number(v ?? 0) < 0;
  if ((BALANCE_FIELDS[p.account.kind] ?? []).some(([f]) => bad(p.account[f])))
    return "A balance is below $0";
  if (Object.values(p.contributions ?? {}).some(bad)) return "A contribution is below $0";
  return null;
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

export const IN_PLAN_CONVERSION_HELP =
  "When ticked, the projection assumes after-tax contributions are converted to Roth in-plan " +
  "each year: basis converts tax-free, earnings are taxed as ordinary income at conversion, and " +
  "the balance becomes RMD-exempt Roth. When unticked, after-tax earnings are taxed when withdrawn.";

const FEATURE_LABELS: [keyof PlanFeatures, string][] = [
  ["allows_after_tax", "Plan allows after-tax (non-Roth) contributions"],
  ["allows_in_plan_roth_conversion", "Plan allows in-plan Roth conversion of after-tax money"],
  ["allows_roth_employer_contributions", "Plan allows Roth employer contributions"],
];

/** The first projected year this account received a contribution, from the last run. */
export function firstContribution(
  result: ProjectionResult | null | undefined,
  accountId: string,
): { year: number; split: ContributionSplit; limit415c: string | null } | null {
  for (const row of result?.rows ?? []) {
    const split = contributionSplits(row).find((s) => s.accountId === accountId);
    if (split && split.requested > 0) {
      const entry = row.trace.find((t) => t.step === `contribution_${accountId}`);
      return {
        year: row.year,
        split,
        limit415c: entry?.rules["contributions.defined_contribution_415c"] ?? null,
      };
    }
  }
  return null;
}

/** An HSA's contribution limit for a coverage tier, from the last run's trace (rules-driven). */
export function hsaLimit(
  result: ProjectionResult | null | undefined,
  accountId: string,
  coverage: string,
): { year: number; limit: string } | null {
  for (const row of result?.rows ?? []) {
    const entry = row.trace.find((t) => t.step === `contribution_${accountId}`);
    const limit = entry?.rules[`contributions.hsa_${coverage}`];
    if (limit !== undefined) return { year: row.year, limit };
  }
  return null;
}

/** Plan features, after-tax contributions and the annual additions total (employer plans). */
function PlanAfterTaxFields({
  plan,
  onChange,
  result,
}: {
  plan: AccountPlan;
  onChange: (p: AccountPlan) => void;
  result?: ProjectionResult | null;
}) {
  const a = plan.account;
  const features = a.features ?? {};
  const contributions = plan.contributions ?? {};
  const allowsAfterTax = features.allows_after_tax ?? false;
  const setFeature = (key: keyof PlanFeatures, on: boolean) => {
    const account = {
      ...a,
      features: {
        allows_after_tax: features.allows_after_tax ?? false,
        allows_in_plan_roth_conversion: features.allows_in_plan_roth_conversion ?? false,
        allows_roth_employer_contributions: features.allows_roth_employer_contributions ?? false,
        [key]: on,
      },
    };
    let next = plan.contributions;
    // Unticking removes the money the feature allows: the engine rejects it otherwise.
    if (!on && key === "allows_after_tax") {
      account.after_tax_basis = "0";
      account.after_tax_earnings = "0";
      if (next) next = { ...next, after_tax: "0" };
    }
    if (!on && key === "allows_roth_employer_contributions")
      account.roth_employer_contributions = false;
    onChange({ ...plan, account, contributions: next });
  };
  const deferral = Number(contributions.employee_deferral ?? 0);
  const employer = Number(contributions.employer ?? 0);
  const afterTax = Number(contributions.after_tax ?? 0);
  const applied = firstContribution(result, a.id);
  return (
    <>
      {FEATURE_LABELS.map(([key, label]) => (
        <Fragment key={key}>
          <label className="check">
            <input
              type="checkbox"
              checked={features[key] ?? false}
              onChange={(e) => setFeature(key, e.target.checked)}
            />
            {label}
          </label>
          {key === "allows_in_plan_roth_conversion" && (
            <p className="muted help">{IN_PLAN_CONVERSION_HELP}</p>
          )}
        </Fragment>
      ))}
      {features.allows_roth_employer_contributions && (
        <label className="check">
          <input
            type="checkbox"
            checked={a.roth_employer_contributions ?? false}
            onChange={(e) =>
              onChange({
                ...plan,
                account: { ...a, roth_employer_contributions: e.target.checked },
              })
            }
          />
          Employer match goes in as Roth (taxed as income in the year)
        </label>
      )}
      <MoneyInput
        label="Yearly after-tax contribution while working"
        value={contributions.after_tax ?? "0"}
        disabled={!allowsAfterTax}
        onChange={(v) => onChange({ ...plan, contributions: { ...contributions, after_tax: v } })}
      />
      <p className="muted help">
        {allowsAfterTax
          ? "After-tax (non-Roth) money: not deducted. With the in-plan Roth conversion box ticked " +
            "it is converted to Roth each year (the mega-backdoor); otherwise it stays in the " +
            "plan's after-tax sub-balance and its earnings are taxed when withdrawn."
          : "Disabled: tick “Plan allows after-tax (non-Roth) contributions” to enter an amount."}
      </p>
      {applied && applied.split.excess > 0 && (
        <p className="warn" role="status">
          Not all contributions were applied in {applied.year} (last run): the contribution limits
          cut {money(applied.split.requested)} requested to {money(applied.split.accepted)} applied
          ({money(applied.split.excess)} not contributed). Under the 415(c) annual additions limit
          after-tax money is cut first, then the match. The excess stays in household cash.
        </p>
      )}
      {allowsAfterTax &&
        !(features.allows_in_plan_roth_conversion ?? false) &&
        (afterTax > 0 || Number(a.after_tax_basis ?? 0) > 0) && (
          <p className="warn" role="alert">
            After-tax contributions will NOT be converted to Roth. At death your heirs pay income
            tax on the earnings, with no step-up. Enable in-plan Roth conversion?{" "}
            <button
              type="button"
              onClick={() => setFeature("allows_in_plan_roth_conversion", true)}
            >
              Enable in-plan Roth conversion
            </button>
          </p>
        )}
      {allowsAfterTax && (
        <p className="muted help">
          Funding: after-tax contributions are paid from household cash flow. In a year when wages
          and other income do not cover spending plus the contribution, the default withdrawal order
          sells taxable brokerage to close the gap (the calculator applies the full contribution).
          Cash you hold elsewhere that is not entered in the plan is not counted.
        </p>
      )}
      <p className="total-additions">
        Total annual additions: <strong>{money(deferral + employer + afterTax)}</strong>{" "}
        <span className="muted">
          (deferral {money(deferral)} + employer {money(employer)} + after-tax {money(afterTax)},
          start-year dollars)
        </span>
      </p>
      {applied && (
        <p className="total-additions">
          Applied in {applied.year} (last run, nominal):{" "}
          <strong>{money(applied.split.accepted)}</strong>{" "}
          <span className="muted">
            of {money(applied.split.requested)} requested — deferral {money(applied.split.deferral)}
            , employer {money(applied.split.employer)}, after-tax {money(applied.split.afterTax)}
            {applied.split.excess > 0 && `, ${money(applied.split.excess)} over the limit`}
          </span>
        </p>
      )}
      <p className="muted help">
        The engine caps annual additions at the 415(c) limit
        {applied?.limit415c ? ` (${money(Number(applied.limit415c))} in ${applied.year})` : ""} less
        your non-catch-up deferrals, cutting after-tax money first, then the match; deferrals are
        capped at 402(g) plus catch-up and your wages. The amount applied can be lower than entered
        (and is pro-rated in the retirement year).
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
  result,
}: {
  plan: AccountPlan;
  owners: Owner[];
  startYear: number;
  onChange: (p: AccountPlan) => void;
  onRemove: () => void;
  result?: ProjectionResult | null;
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
          disabled={AFTER_TAX_BALANCES.has(field) && !(a.features?.allows_after_tax ?? false)}
          onChange={(v) => setAccount({ [field]: v })}
        />
      ))}
      {a.kind === "taxable" && (
        <>
          <PercentInput
            label="Average dividend yield"
            min={0}
            value={(a.dividend_yield as string | undefined) ?? "0"}
            onChange={(v) => setAccount({ dividend_yield: v })}
          />
          <PercentInput
            label="Qualified dividend share"
            min={0}
            value={(a.qualified_dividend_share as string | undefined) ?? "1"}
            onChange={(v) => setAccount({ qualified_dividend_share: v })}
          />
          <PercentInput
            label="Average realized gain yield"
            min={0}
            value={(a.realized_gain_yield as string | undefined) ?? "0"}
            onChange={(v) => setAccount({ realized_gain_yield: v })}
          />
          <p className="muted help">
            Paid out each year as taxable dividends and long-term capital gains (Schedule D line
            15), reinvested and added to basis. The rest of the return stays unrealized until you
            sell.
          </p>
        </>
      )}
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
            match stays pre-tax unless the plan allows Roth employer contributions and you mark it
            Roth below.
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
      {a.kind === "hsa" && <HsaCoverageField plan={plan} onChange={onChange} result={result} />}
      {a.kind === "employer_plan" && (
        <MoneyInput
          label="Yearly employer match"
          value={contributions.employer ?? "0"}
          onChange={(v) => onChange({ ...plan, contributions: { ...contributions, employer: v } })}
        />
      )}
      {a.kind === "employer_plan" && (
        <PlanAfterTaxFields plan={plan} onChange={onChange} result={result} />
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

function HsaCoverageField({
  plan,
  onChange,
  result,
}: {
  plan: AccountPlan;
  onChange: (p: AccountPlan) => void;
  result?: ProjectionResult | null;
}) {
  const coverage = String(plan.contributions?.hsa_coverage ?? "self_only");
  const applied = hsaLimit(result, plan.account.id, coverage);
  return (
    <>
      <Field label="HSA coverage tier">
        <select
          value={coverage}
          onChange={(e) =>
            onChange({
              ...plan,
              contributions: {
                ...plan.contributions,
                hsa_coverage: e.target.value === "family" ? "family" : "self_only",
              },
            })
          }
        >
          <option value="self_only">Self-only</option>
          <option value="family">Family</option>
        </select>
      </Field>
      <p className="muted help">
        {applied
          ? `Annual limit ${money(Number(applied.limit))} in ${applied.year}, plus the age-55 catch-up; `
          : "The annual limit comes from the tax rules and shows after the next run; "}
        contributions stop in any year the owner has a Medicare coverage period.
      </p>
    </>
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
      <MoneyInput
        label="Yearly medical expenses (today's $)"
        value={scenario.spending.medical_annual ?? "0"}
        onChange={(v) => onChange({ spending: { ...scenario.spending, medical_annual: v } })}
      />
      <p className="muted help">
        Added to spending and rises with inflation if spending does. HSAs pay it first, tax-free;
        any excess comes from regular spending.
      </p>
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
  {
    id: "household",
    label: "Household",
    short: "Household",
    sections: ["Household", "Taxpayer", "Spouse"],
  },
  {
    id: "accounts",
    label: "Accounts and 401(k)s",
    short: "Accounts",
    sections: ["Accounts (balances at December 31 before the start year)"],
  },
  {
    id: "income",
    label: "Income and Social Security",
    short: "Income",
    sections: [
      "Social Security for the plan",
      "Taxpayer wages and Social Security",
      "Spouse wages and Social Security",
    ],
  },
  { id: "spending", label: "Spending", short: "Spending", sections: ["Spending"] },
  {
    id: "health",
    label: "Health and cliffs",
    short: "Health",
    sections: ["Health coverage and cliffs"],
  },
  {
    id: "locations",
    label: "Locations and timeline",
    short: "Locations",
    sections: ["Locations and timeline"],
  },
  {
    id: "mortgage",
    label: "Mortgage and housing",
    short: "Housing",
    sections: ["Mortgage", "Home (property taxes)", "Other properties (property taxes)"],
  },
  {
    id: "assumptions",
    label: "Assumptions and markets",
    short: "Assumptions",
    sections: ["Assumptions"],
  },
  {
    id: "estate",
    label: "Estate and heirs",
    short: "Estate",
    sections: ["Estate: heirs and beneficiaries"],
  },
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
  if (head === "mortgage" || head === "home" || head === "properties") return "mortgage";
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
      const n =
        Array.from(panel?.querySelectorAll("input, select") ?? []).filter(
          (el) => !(el as HTMLInputElement).validity.valid,
        ).length + (panel?.querySelectorAll("[data-row-invalid]").length ?? 0);
      if (n) next[t.id] = n;
    }
    setCounts((old) => (canonicalCounts(old) === canonicalCounts(next) ? old : next));
  };
  return [counts, recount];
}

const canonicalCounts = (c: Record<string, number>) =>
  JSON.stringify(Object.entries(c).sort(([a], [b]) => (a < b ? -1 : 1)));

/** The input tabs for the navigation, badged with the error counts (browser-rejected fields plus
 * server validation paths). */
export function inputTabDefs(invalid: Record<string, number>, errors: string[]): TabDef[] {
  const server: Record<string, number> = {};
  for (const p of errors) {
    const t = inputTabOf(p);
    if (t) server[t] = (server[t] ?? 0) + 1;
  }
  return INPUT_TABS.map((t) => {
    const n = (invalid[t.id] ?? 0) + (server[t.id] ?? 0);
    return {
      id: t.id,
      label: t.label,
      short: t.short,
      badge: n ? (
        <Badge kind="danger">
          {n} error{n === 1 ? "" : "s"}
        </Badge>
      ) : undefined,
    };
  });
}

/** All plan inputs, one tab per area. Every tab stays mounted (inputs are light), so field
 * validity can be counted on tabs that are not shown. */
export default function ScenarioForm({
  scenario,
  onChange,
  errors = [],
  result,
  tab: controlledTab,
  onTab,
  onInvalid,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
  /** The selected input tab, when the page owns it (so it can open a tab from elsewhere). */
  tab?: string;
  onTab?: (id: string) => void;
  /** Reports the browser-rejected field counts per tab (for the page's navigation badges). */
  onInvalid?: (counts: Record<string, number>) => void;
  /** Validation paths from the server ("taxpayer.birth_date"), badged on their tab. */
  errors?: string[];
  /** The last projection of exactly these inputs: plan cards show the amounts applied. */
  result?: ProjectionResult | null;
}) {
  const set = (patch: Partial<Scenario>) => onChange({ ...scenario, ...patch });
  const owners: Owner[] = scenario.spouse ? ["taxpayer", "spouse"] : ["taxpayer"];
  const returns = scenario.assumptions.returns;
  const setReturn = (cls: string, v: string) =>
    set({ assumptions: { ...scenario.assumptions, returns: { ...returns, [cls]: v } } });
  const own = useTabState("in", INPUT_TAB_IDS, "household");
  const standalone = controlledTab === undefined || !onTab;
  const [tab, setTab] = standalone ? own : [controlledTab, onTab];
  const ref = useRef<HTMLFormElement>(null);
  const [invalid, recount] = useInvalidCounts(ref);
  const counts = canonicalCounts(invalid);
  useEffect(() => {
    onInvalid?.(invalid);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report when the counts change
  }, [counts]);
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
      <RecountContext.Provider value={recount}>
        {standalone && (
          <Sidebar
            label="Plan inputs"
            activeGroup="inputs"
            groups={[
              {
                id: "inputs",
                label: "Inputs",
                prefix: "input",
                tabs: inputTabDefs(invalid, errors),
                active: tab,
                onSelect: setTab,
              },
            ]}
          />
        )}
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
                  onChange={(e) =>
                    set({ end_year: e.target.value ? Number(e.target.value) : null })
                  }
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
            <fieldset>
              <legend>Social Security for the plan</legend>
              <label className="check">
                <input
                  type="checkbox"
                  checked={scenario.never_claim_social_security ?? false}
                  disabled={scenario.ss_claim_early_reinvest ?? false}
                  onChange={(e) => set({ never_claim_social_security: e.target.checked })}
                />
                Never claim Social Security (model retirement without it)
              </label>
              <p className="muted help">
                No Social Security is paid to anyone, including spouse and survivor benefits. Your
                PIA and claim ages stay saved; untick to use them again.
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={scenario.ss_claim_early_reinvest ?? false}
                  disabled={scenario.never_claim_social_security ?? false}
                  onChange={(e) => set({ ss_claim_early_reinvest: e.target.checked })}
                />
                Claim as early as possible (Age 62) and invest 100% into brokerage/investment
                account
              </label>
              <p className="muted help">
                Everyone with a PIA claims at 62, so the benefit is reduced for the early claim. The
                benefit is still taxed as Social Security normally is; what is left after the tax it
                causes goes into its own reinvestment account instead of being spent, and your
                spending comes from your other accounts; that account is drawn only after all your
                other accounts, and only for what they cannot cover. While you work before full
                retirement age, the earnings test withholds part of the benefit (those withheld
                months are not credited back at full retirement age in this model). Your saved claim
                ages are kept; untick to use them again.
              </p>
              {scenario.ss_claim_early_reinvest && (
                <Field label="Reinvestment account: stocks (%), rest bonds">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={5}
                    placeholder="same as brokerage"
                    value={
                      scenario.ss_reinvest_asset_mix
                        ? Math.round(Number(scenario.ss_reinvest_asset_mix.stocks ?? 0) * 100)
                        : ""
                    }
                    onChange={(e) => {
                      if (e.target.value === "") return set({ ss_reinvest_asset_mix: null });
                      const s = Math.min(100, Math.max(0, Math.round(Number(e.target.value))));
                      set({
                        ss_reinvest_asset_mix: {
                          stocks: (s / 100).toFixed(2),
                          bonds: ((100 - s) / 100).toFixed(2),
                        },
                      });
                    }}
                  />
                </Field>
              )}
              {scenario.ss_claim_early_reinvest && (
                <p className="muted help">
                  Blank: same mix as your brokerage account (60% stocks, 40% bonds if you have
                  none).
                </p>
              )}
            </fieldset>
            <PersonIncomeFields
              title="Taxpayer wages and Social Security"
              person={scenario.taxpayer}
              ssOff={scenario.never_claim_social_security ?? false}
              claimLocked={scenario.ss_claim_early_reinvest ?? false}
              onChange={(p) => set({ taxpayer: p })}
            />
            {scenario.spouse && (
              <PersonIncomeFields
                title="Spouse wages and Social Security"
                person={scenario.spouse}
                ssOff={scenario.never_claim_social_security ?? false}
                claimLocked={scenario.ss_claim_early_reinvest ?? false}
                onChange={(p) => set({ spouse: p })}
              />
            )}
          </>,
        )}

        {panel(
          "spending",
          <fieldset className="spending">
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
            <OneOffSpendingFields
              scenario={scenario}
              onChange={(one_off) => set({ spending: { ...scenario.spending, one_off } })}
            />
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
            <RepeatingList<AccountPlan>
              label="Accounts"
              noun="account"
              addLabel="Add account"
              items={scenario.accounts}
              onChange={(accounts) => set({ accounts })}
              itemName={(p) => p.account.name || p.account.id}
              columns={[
                { header: "Name", cell: (p) => p.account.name || p.account.id },
                { header: "Type", cell: (p) => KIND_LABELS[p.account.kind] ?? p.account.kind },
                { header: "Owner", cell: (p) => capitalize(p.account.owner) },
                { header: "Balance ($)", cell: (p) => money(accountBalance(p)), numeric: true },
              ]}
              totals={(all) => [
                "Total",
                null,
                null,
                money(all.reduce((s, p) => s + accountBalance(p), 0)),
              ]}
              warn={accountWarning}
              reorder
              types={["cash", "taxable", "traditional_ira", "roth_ira", "employer_plan", "hsa"].map(
                (k) => [k, KIND_LABELS[k]],
              )}
              empty="No accounts yet. Add each cash, brokerage, IRA, 401(k) and HSA balance you hold."
              newItem={(kind) => newAccount(kind ?? "cash", scenario)}
              duplicate={(p) => duplicateAccount(p, scenario)}
              renderEditor={(plan, update, _i, remove) => (
                <AccountFields
                  plan={plan}
                  owners={owners}
                  startYear={scenario.start_year}
                  onChange={update}
                  onRemove={remove}
                  result={result}
                />
              )}
            />
          </fieldset>,
        )}

        {panel("estate", <EstateFields scenario={scenario} onChange={set} />)}
      </RecountContext.Provider>
    </form>
  );
}
