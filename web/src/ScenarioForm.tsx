import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { DEFAULT_ESTATE } from "./api";
import type {
  AccountPlan,
  CoverageKind,
  CoveragePeriod,
  HealthPlan,
  PensionPlan,
  PersonPlan,
  PlanFeatures,
  ProjectionResult,
  Scenario,
} from "./api";
import EstateFields from "./EstateFields";
import PhoneFold from "./PhoneFold";
import { Check, Field, MoneyInput, PercentBox, PercentInput } from "./FormFields";
import NumberInput from "./NumberInput";
import Advanced from "./Advanced";
import Explainer from "./Explainer";
import SpendingTab from "./SpendingTab";
import HealthCostsFields, {
  HEALTH_COSTS_ID,
  HEALTH_COVERAGE_ID,
  NEAR_CLIFF_MARGIN_ID,
  OOP_MEDICAL_ID,
} from "./HealthCosts";
import { confirmRemoveSpouse, withoutSpouse, workingMedical, type Owner } from "./medical";
import { ageInYearText, ageOnText, isAmount, money } from "./format";
import { COVERAGE_LABELS, personName, personNames } from "./labels";
import { LocationsSection, MortgageSection } from "./LocationPanel";
import { SPENDING_FLOOR_NOTE, SPENDING_NOTE } from "./help";
import AlternativeFields from "./AlternativeFields";
import OneOffSpendingFields from "./OneOffSpending";
import { buckets } from "./PlanSummary";
import { collectInvalid, issueSignature, type FieldIssue } from "./issues";
import { coverageOverlaps, overlapText } from "./errors";
import RepeatingList, { AddDrawer, RecountContext } from "./RepeatingList";
import Sidebar from "./Sidebar";
import { TabPanel, useTabState, type TabDef } from "./Tabs";
import { contributionSplits, type ContributionSplit } from "./YearTable";

const KIND_LABELS: Record<string, string> = {
  cash: "Cash",
  taxable: "Taxable brokerage",
  traditional_ira: "Traditional IRA",
  roth_ira: "Roth IRA",
  employer_plan: "401(k)/403(b)/457(b)",
  hsa: "HSA",
  alternative: "Alternative holding",
};

/** The "What kind of account?" choices (input-screens.md §6.2): kind, plain name, what it covers. */
const ACCOUNT_CHOICES: [string, string, string][] = [
  ["cash", "Bank and cash", "checking, savings, CDs, money market"],
  ["taxable", "Brokerage", "regular investment account, taxed each year"],
  ["traditional_ira", "Traditional IRA", "incl. rollover, SEP, SIMPLE"],
  ["roth_ira", "Roth IRA", ""],
  ["employer_plan", "Workplace plan", "401(k), 403(b), 457(b), TSP"],
  ["hsa", "HSA", "health savings account"],
  ["alternative", "Other", "gold, collectibles, crypto"],
];

// Balance fields shown for each account kind: [field, label].
const BALANCE_FIELDS: Record<string, [string, string, string][]> = {
  cash: [["balance", "Balance", "account.balance"]],
  taxable: [
    ["balance", "Balance", "account.balance"],
    ["cost_basis", "Cost basis", "account.cost_basis"],
  ],
  alternative: [
    ["balance", "Current value (your estimate)", "account.balance"],
    ["cost_basis", "Cost basis", "account.cost_basis"],
  ],
  traditional_ira: [["balance", "Balance", "account.balance"]],
  hsa: [["balance", "Balance", "account.balance"]],
  roth_ira: [
    ["contributions", "Contributions (basis)", "account.roth_ira_basis"],
    ["earnings", "Earnings", "account.roth_ira_earnings"],
  ],
  employer_plan: [
    ["roth_contributions", "Roth contributions", "account.roth_contributions"],
    ["roth_earnings", "Roth earnings", "account.roth_earnings"],
    ["after_tax_basis", "After-tax basis", "account.after_tax_basis"],
    ["after_tax_earnings", "After-tax earnings", "account.after_tax_earnings"],
  ],
};

// Plan balances that need the "after-tax contributions" feature (the engine rejects them without).
const AFTER_TAX_BALANCES = new Set(["after_tax_basis", "after_tax_earnings"]);

/** A person's name as the inputs show it: the name entered, else "You" / "Your spouse". */
const personLabel = (owner: Owner, person: PersonPlan | null | undefined) =>
  person?.name?.trim() || (owner === "spouse" ? "Your spouse" : "You");

/** The year a person reaches an age, as "in 2060" (the hint beside an age box), or "". */
function yearOfAge(person: PersonPlan, age: number | null | undefined): string {
  if (!/^\d{4}/.test(person.birth_date ?? "") || age == null || !Number.isFinite(age)) return "";
  return `in ${Number(person.birth_date.slice(0, 4)) + age}`;
}

export function PersonFields({
  owner,
  person,
  onChange,
  startYear,
  basic = false,
}: {
  owner: Owner;
  person: PersonPlan;
  onChange: (p: PersonPlan) => void;
  /** The plan's first year: the birth date shows the age reached in it. */
  startYear?: number;
  /** Leave out the death year and age at death (the guided wizard asks for life expectancy only). */
  basic?: boolean;
}) {
  const set = (patch: Partial<PersonPlan>) => onChange({ ...person, ...patch });
  const name = personLabel(owner, person);
  return (
    <fieldset data-owner={owner} data-issue-prefix={name}>
      <legend>{name}</legend>
      <Field label="Name (for labels)">
        <input value={person.name ?? ""} onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <Field label="Birth date" hint={ageInYearText(person.birth_date, startYear)}>
        <input
          type="date"
          required
          data-path={`${owner}.birth_date`}
          value={person.birth_date}
          onChange={(e) => set({ birth_date: e.target.value })}
        />
      </Field>
      <Field
        label="Retirement date (first day not working)"
        help="taxpayer.retirement_date"
        hint={ageOnText(person.birth_date, person.retirement_date)}
      >
        <input
          type="date"
          data-path={`${owner}.retirement_date`}
          value={person.retirement_date ?? ""}
          onChange={(e) => set({ retirement_date: e.target.value || null })}
        />
      </Field>
      <Field
        label="Life expectancy (age)"
        help="taxpayer.life_expectancy"
        hint={yearOfAge(person, person.life_expectancy)}
      >
        <NumberInput
          min={50}
          max={120}
          inputMode="numeric"
          data-path={`${owner}.life_expectancy`}
          value={person.life_expectancy}
          onValue={(n) => set({ life_expectancy: n })}
        />
      </Field>
      {!basic && (
        <>
          <Field
            label="Death year (blank: lives to the end; enter a year or an age below)"
            help="taxpayer.death_year"
          >
            <NumberInput
              nullable
              min={1900}
              max={9999}
              inputMode="numeric"
              value={person.death_year}
              onValue={(n) => set({ death_year: n })}
            />
          </Field>
          <Field label="… or age at death" help="taxpayer.death_age">
            <NumberInput
              nullable
              min={0}
              max={120}
              inputMode="numeric"
              value={
                person.death_year ? person.death_year - Number(person.birth_date.slice(0, 4)) : ""
              }
              onValue={(n) =>
                set({
                  death_year: n === null ? null : Number(person.birth_date.slice(0, 4)) + n,
                })
              }
            />
          </Field>
        </>
      )}
    </fieldset>
  );
}

/** "Alex: wages and Social Security", "You: wages and Social Security". */
const incomeTitle = (owner: Owner, person: PersonPlan | null | undefined) =>
  `${personLabel(owner, person)}: wages and Social Security`;

/** Wages and Social Security for one person (the Income and Social Security tab). */
export function PersonIncomeFields({
  owner,
  person,
  onChange,
  ssOff = false,
  claimLocked = false,
}: {
  owner: Owner;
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
    <fieldset data-owner={owner}>
      <legend>{incomeTitle(owner, person)}</legend>
      <MoneyInput
        label="Annual wages (today's $)"
        help="taxpayer.wages"
        per="yr"
        value={person.wages}
        onChange={(v) => set({ wages: v })}
      />
      <MoneyInput
        label="Social Security PIA, monthly (today's $)"
        help="taxpayer.social_security.pia_monthly"
        per="mo"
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
          <Field label="Claim age (years)" help="taxpayer.social_security.claim_age">
            <NumberInput
              min={62}
              max={70}
              inputMode="numeric"
              value={locked ? 62 : ss.claim_age_years}
              disabled={ssOff || locked}
              onValue={(n) => set({ social_security: { ...ss, claim_age_years: n } })}
            />
          </Field>
          <Field label="and months" help="taxpayer.social_security.claim_months">
            <NumberInput
              min={0}
              max={11}
              inputMode="numeric"
              label="Claim age months"
              value={locked ? 0 : ss.claim_age_months}
              disabled={ssOff || locked}
              onValue={(n) => set({ social_security: { ...ss, claim_age_months: n } })}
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

/** The year a person's pension starts by default: the year they stop working, else the first plan
 * year. */
function pensionStartYear(person: PersonPlan, startYear: number): number {
  const year = Number((person.retirement_date ?? "").slice(0, 4));
  return year >= startYear ? year : startYear;
}

/** Pensions and annuities (Income tab): one per person, a new input. A plan without one is
 * unchanged. The survivor share is the Estate setting, edited here too (same value). */
function PensionsCard({ scenario, set }: { scenario: Scenario; set: SetScenario }) {
  const names = personNames(scenario);
  const owners: Owner[] = scenario.spouse ? ["taxpayer", "spouse"] : ["taxpayer"];
  const setPension = (owner: Owner, pension: PensionPlan | null) =>
    set({ [owner]: { ...scenario[owner]!, pension } } as Partial<Scenario>);
  const anyPension = owners.some((o) => scenario[o]?.pension);
  const estate = { ...DEFAULT_ESTATE, ...(scenario.estate ?? {}) };
  return (
    <fieldset className="pensions">
      <legend>Pensions and annuities</legend>
      {!anyPension && <p className="muted">No pensions.</p>}
      {owners.map((o) => {
        const person = scenario[o];
        const pension = person?.pension;
        const who = personName(names, o);
        if (!person) return null;
        if (!pension)
          return (
            <p key={o}>
              <button
                type="button"
                onClick={() =>
                  setPension(o, {
                    annual: "0",
                    start_year: pensionStartYear(person, scenario.start_year),
                    indexed: false,
                  })
                }
              >
                {`Add a pension for ${who}`}
              </button>
            </p>
          );
        return (
          <fieldset key={o} data-owner={o} className="pension">
            <legend>{`${who}: pension`}</legend>
            <MoneyInput
              label={`${who}: pension per year`}
              per="yr"
              value={pension.annual}
              onChange={(v) => setPension(o, { ...pension, annual: v })}
            />
            <Field label={`${who}: pension starts in`}>
              <NumberInput
                min={1900}
                max={9999}
                inputMode="numeric"
                data-path={`${o}.pension.start_year`}
                value={pension.start_year}
                onValue={(n) => setPension(o, { ...pension, start_year: n })}
              />
            </Field>
            <Check
              label={`${who}: pension rises with inflation`}
              checked={pension.indexed}
              onChange={(on) => setPension(o, { ...pension, indexed: on })}
            />
            <p className="muted help">
              {pension.indexed
                ? `The amount is in ${scenario.start_year} dollars and rises with the inflation assumption from then on.`
                : "A fixed dollar amount every year from the start year, with no cost-of-living rise."}
            </p>
            <button type="button" onClick={() => setPension(o, null)}>
              {`Remove ${who}'s pension`}
            </button>
          </fieldset>
        );
      })}
      {anyPension && scenario.spouse && (
        <Field label="Pension continued to the survivor (%)" help="estate.pension_survivor">
          <PercentBox
            min={0}
            value={estate.pension_survivor_share ?? "0"}
            onChange={(v) => set({ estate: { ...estate, pension_survivor_share: v } })}
          />
        </Field>
      )}
      <p className="muted help">
        Rental income is entered under Home and property. Other income (such as part-time work after
        you retire) is not modelled yet.
      </p>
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
          // Existing Roth money is usually more than 5 years old (input-screens.md D6). The year
          // is a field on the editor; saved accounts keep theirs.
          first_contribution_year: scenario.start_year - 5,
        }
      : kind === "taxable"
        ? {
            ...base,
            balance: "0",
            cost_basis: "", // what you paid: asked, never a made-up $0
            dividend_yield: "0",
            qualified_dividend_share: "1",
            realized_gain_yield: "0",
          }
        : kind === "alternative"
          ? { ...base, preset: "gold", form: "physical", balance: "0", cost_basis: "0" }
          : kind === "employer_plan"
            ? {
                ...base,
                plan_type: "401k",
                employer: "",
                pre_tax: "0",
                employer_match: "0",
                roth_contributions: "0",
                roth_earnings: "0",
                roth_percentage: "0",
                roth_first_contribution_year: scenario.start_year - 5,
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
    asset_mix: kind === "cash" || kind === "alternative" ? null : { ...DEFAULT_MIX },
  };
  // Blank separation year: still working there, so the plan's separation is the retirement year.
  if (kind === "employer_plan") plan.current_employer = true;
  // The balance the user must type (input-screens.md §14): empty, never a made-up $0.
  (plan.account as Record<string, unknown>)[mainBalance(kind)] = "";
  return plan;
}

/** The account field a new account cannot be added without: its balance, the pre-tax balance of
 * a workplace plan, or a Roth IRA's contributions. */
function mainBalance(kind: string): string {
  return kind === "employer_plan" ? "pre_tax" : kind === "roth_ira" ? "contributions" : "balance";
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

export const accountBalance = (p: AccountPlan) => buckets(p.account).reduce((s, [, v]) => s + v, 0);

/** The row warning for an account: a negative balance or contribution (the form rejects both). */
function accountWarning(p: AccountPlan): string | null {
  const bad = (v: unknown) => Number(v ?? 0) < 0;
  if (
    (BALANCE_FIELDS[p.account.kind] ?? []).some(([f]) => bad(p.account[f])) ||
    bad(p.account.pre_tax) ||
    bad(p.account.employer_match)
  )
    return "A balance is below $0";
  if (toCents(p.account.employer_match) > toCents(p.account.pre_tax))
    return "Employer match exceeds the pre-tax balance";
  if (Object.values(p.contributions ?? {}).some(bad)) return "A contribution is below $0";
  return null;
}

const toCents = (v: unknown) => Math.round(Number(v || 0) * 100);
const fromCents = (c: number) => String(c / 100);

/** The plan's pre-tax balance as two boxes. `pre_tax` stays the total the engine reads; the
 * deferrals box is derived (total - match), so one quantity has one input. */
function PreTaxFields({
  account: a,
  setAccount,
}: {
  account: AccountPlan["account"];
  setAccount: (patch: Record<string, unknown>) => void;
}) {
  const total = toCents(a.pre_tax);
  const match = toCents(a.employer_match);
  return (
    <>
      <MoneyInput
        label="Employee pre-tax"
        help="account.pre_tax"
        // A new account's blank total stays blank until typed.
        value={a.pre_tax === "" || a.pre_tax == null ? "" : fromCents(total - match)}
        onChange={(v) => setAccount({ pre_tax: fromCents(toCents(v) + match) })}
      />
      <MoneyInput
        label="Employer match (already in the account)"
        help="account.employer_match_balance"
        value={a.employer_match ?? "0"}
        // The match is part of the pre-tax balance, not extra: typing it splits it OUT of the
        // existing total (the total stays put), so an older plan's full balance is never inflated.
        onChange={(v) => setAccount({ employer_match: v })}
      />
      <p className="muted small">
        Your pre-tax balance is your deferrals plus your employer&apos;s match. Older plans show the
        full balance under Employee pre-tax; typing a match splits it out of that total, which stays
        the same. Total pre-tax: {fromCents(total)}
      </p>
    </>
  );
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
      <Field label="Plan type" help="account.plan_type">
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
      <Field label="Separation year (blank = still working there)" help="account.separation_year">
        <NumberInput
          nullable
          min={1900}
          max={9999}
          inputMode="numeric"
          value={separation}
          onValue={(year) => {
            // Still working there: the engine uses the owner's retirement year.
            onChange({
              ...plan,
              account: { ...a, separation_year: year },
              current_employer: year === null,
            });
          }}
        />
      </Field>
    </>
  );
}

const FEATURE_LABELS: [keyof PlanFeatures, string, string][] = [
  ["allows_after_tax", "Plan allows after-tax (non-Roth) contributions", "plan.allows_after_tax"],
  [
    "allows_in_plan_roth_conversion",
    "Plan allows in-plan Roth conversion of after-tax money",
    "plan.allows_in_plan_roth_conversion",
  ],
  [
    "allows_roth_employer_contributions",
    "Plan allows Roth employer contributions",
    "plan.allows_roth_employer_contributions",
  ],
];

/** The first projected year this account received a contribution, from the last run. */
function firstContribution(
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
function hsaLimit(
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
    // Unticking removes the money the feature allows: the engine rejects it otherwise. Say how
    // much first.
    if (!on && key === "allows_after_tax") {
      const balance = Number(a.after_tax_basis ?? 0) + Number(a.after_tax_earnings ?? 0);
      const yearly = Number(next?.after_tax ?? 0);
      const lost = [
        balance > 0 && `${money(balance)} of after-tax balance`,
        yearly > 0 && `the ${money(yearly)} yearly after-tax contribution`,
      ].filter(Boolean);
      if (lost.length > 0 && !window.confirm(`This clears ${lost.join(" and ")}. Continue?`))
        return;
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
      {FEATURE_LABELS.map(([key, label, help]) => (
        <Check
          key={key}
          label={label}
          help={help}
          checked={features[key] ?? false}
          onChange={(on) => setFeature(key, on)}
        />
      ))}
      {features.allows_roth_employer_contributions && (
        <Check
          label="Employer match goes in as Roth (taxed as income in the year)"
          help="plan.roth_employer_contributions"
          checked={a.roth_employer_contributions ?? false}
          onChange={(on) =>
            onChange({ ...plan, account: { ...a, roth_employer_contributions: on } })
          }
        />
      )}
      <MoneyInput
        label="Yearly after-tax contribution while working"
        help={allowsAfterTax ? "after_tax_contribution" : "after_tax_contribution_off"}
        per="yr"
        value={contributions.after_tax ?? "0"}
        disabled={!allowsAfterTax}
        onChange={(v) => onChange({ ...plan, contributions: { ...contributions, after_tax: v } })}
      />
      {!allowsAfterTax && (
        <p className="muted help">
          Disabled: tick “Plan allows after-tax (non-Roth) contributions” to enter an amount.
        </p>
      )}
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
      <p className="total-additions">
        Total annual additions: <strong>{money(deferral + employer + afterTax)}</strong>{" "}
        <span className="muted">
          (deferral {money(deferral)} + employer {money(employer)} + after-tax {money(afterTax)},
          start-year dollars)
        </span>
      </p>
      {applied && (
        <p className="total-additions">
          Applied in {applied.year} (last run, that year&apos;s dollars):{" "}
          <strong>{money(applied.split.accepted)}</strong>{" "}
          <span className="muted">
            of {money(applied.split.requested)} requested — deferral {money(applied.split.deferral)}
            , employer {money(applied.split.employer)}, after-tax {money(applied.split.afterTax)}
            {applied.split.excess > 0 && `, ${money(applied.split.excess)} over the limit`}
          </span>
        </p>
      )}
      <p className="muted help">
        Annual additions are capped at the 415(c) limit
        {applied?.limit415c ? ` (${money(Number(applied.limit415c))} in ${applied.year})` : ""}; the
        amount applied can be lower than entered.
      </p>
    </>
  );
}

function AccountFields({
  plan,
  owners,
  names,
  startYear,
  onChange,
  result,
  hsaMedical,
}: {
  plan: AccountPlan;
  owners: Owner[];
  /** People's names by owner id (`personNames`). */
  names: Record<string, string>;
  startYear: number;
  onChange: (p: AccountPlan) => void;
  result?: ProjectionResult | null;
  hsaMedical?: HsaMedical;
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
  const rothYearField =
    a.kind === "employer_plan" ? "roth_first_contribution_year" : "first_contribution_year";
  // Blank when none is saved: the engine then starts the Roth clock at the first contribution or
  // conversion, so showing the plan's first year would claim a year it does not use.
  const rothRaw = a[rothYearField];
  const rothYear =
    rothRaw === null || rothRaw === undefined || rothRaw === "" ? null : Number(rothRaw);
  return (
    <fieldset className="account">
      <legend>
        {name} <span className="muted">({KIND_LABELS[a.kind] ?? a.kind})</span>
      </legend>
      <Field label="Name">
        <input value={a.name ?? ""} onChange={(e) => setAccount({ name: e.target.value })} />
      </Field>
      <Field label="Owner" help="account.owner">
        <select value={a.owner} onChange={(e) => setAccount({ owner: e.target.value })}>
          {owners.map((o) => (
            <option key={o} value={o}>
              {personName(names, o)}
            </option>
          ))}
        </select>
      </Field>
      {a.kind === "taxable" && owners.length > 1 && (
        <p className="muted small">
          For a joint account pick either owner; it only decides whose name appears.
        </p>
      )}
      {a.kind === "alternative" && <AlternativeFields account={a} setAccount={setAccount} />}
      {a.kind === "employer_plan" && (
        <EmployerPlanFields plan={plan} setAccount={setAccount} onChange={onChange} />
      )}
      {a.kind === "employer_plan" && <PreTaxFields account={a} setAccount={setAccount} />}
      {(BALANCE_FIELDS[a.kind] ?? []).map(([field, label, help]) => (
        <MoneyInput
          key={field}
          label={label}
          help={help}
          value={a[field] ?? "0"}
          disabled={AFTER_TAX_BALANCES.has(field) && !(a.features?.allows_after_tax ?? false)}
          onChange={(v) => setAccount({ [field]: v })}
        />
      ))}
      {(a.kind === "roth_ira" ||
        (a.kind === "employer_plan" && Number(a.roth_contributions) > 0)) && (
        <Field
          label="Year of first Roth contribution"
          help="account.roth_first_year"
          hint={
            rothYear === null
              ? "No year saved: the projection treats earnings as not yet tax-free until a contribution or conversion sets one"
              : rothYear <= startYear - 5
                ? "More than 5 years ago: earnings can come out tax-free once you are 59½"
                : "Earnings are tax-free only 5 years after this year, and from age 59½"
          }
        >
          <NumberInput
            nullable
            min={1950}
            max={startYear}
            inputMode="numeric"
            data-path={`${a.id}.${rothYearField}`}
            value={rothYear}
            onValue={(n) => setAccount({ [rothYearField]: n })}
          />
        </Field>
      )}
      {a.kind === "taxable" && (
        <>
          <Advanced id="taxable-yields" title="Advanced: dividends and gains paid out">
            <PercentInput
              label="Average dividend yield"
              help="account.dividend_yield"
              min={0}
              value={(a.dividend_yield as string | undefined) ?? "0"}
              onChange={(v) => setAccount({ dividend_yield: v })}
            />
            <PercentInput
              label="Qualified dividend share"
              help="account.qualified_dividend_share"
              min={0}
              value={(a.qualified_dividend_share as string | undefined) ?? "1"}
              onChange={(v) => setAccount({ qualified_dividend_share: v })}
            />
            <PercentInput
              label="Average realized gain yield"
              help="account.realized_gain_yield"
              min={0}
              value={(a.realized_gain_yield as string | undefined) ?? "0"}
              onChange={(v) => setAccount({ realized_gain_yield: v })}
            />
          </Advanced>
        </>
      )}
      {a.kind === "employer_plan" && (
        <>
          <PercentInput
            label="Roth share of my contributions"
            help="account.roth_percentage"
            min={0}
            value={(a.roth_percentage as string | undefined) ?? "0"}
            onChange={(v) => setAccount({ roth_percentage: v })}
          />
        </>
      )}
      {a.kind !== "cash" && a.kind !== "alternative" && (
        <MoneyInput
          label={
            a.kind === "employer_plan"
              ? "Yearly deferral while working"
              : "Yearly contribution while working"
          }
          help="account.contribution"
          per="yr"
          value={contributions[contributionField] ?? "0"}
          onChange={(v) =>
            onChange({ ...plan, contributions: { ...contributions, [contributionField]: v } })
          }
        />
      )}
      {a.kind === "hsa" && hsaMedical && (
        <HsaMedicalField plan={plan} onChange={onChange} ctx={hsaMedical} />
      )}
      {a.kind === "hsa" && <HsaCoverageField plan={plan} onChange={onChange} result={result} />}
      {a.kind === "employer_plan" && (
        <MoneyInput
          label="Yearly employer match"
          help="account.employer_match"
          per="yr"
          value={contributions.employer ?? "0"}
          onChange={(v) => onChange({ ...plan, contributions: { ...contributions, employer: v } })}
        />
      )}
      {a.kind === "employer_plan" && (
        <PlanAfterTaxFields plan={plan} onChange={onChange} result={result} />
      )}
      {stocks !== null && (
        <Advanced id="asset-mix" title="Advanced: asset mix">
          <Field label="Stocks (%), rest bonds" help="account.stocks_pct">
            <NumberInput
              min={0}
              max={100}
              step={5}
              clamp
              value={stocks}
              onValue={(n) => {
                const s = Math.min(100, Math.max(0, Math.round(n)));
                onChange({
                  ...plan,
                  asset_mix: { stocks: (s / 100).toFixed(2), bonds: ((100 - s) / 100).toFixed(2) },
                });
              }}
            />
          </Field>
        </Advanced>
      )}
    </fieldset>
  );
}

const EMPTY_HEALTH: HealthPlan = {
  coverage: [],
  household_size: null,
  prior_magi: {},
  near_cliff_margin: "5000",
};

function CoverageFields({
  period,
  owners,
  names,
  onChange,
  onRemove,
  overlap,
}: {
  period: CoveragePeriod;
  owners: Owner[];
  /** People's names by owner id (`personNames`). */
  names: Record<string, string>;
  onChange: (p: CoveragePeriod) => void;
  /** Removes the row (a new row's draft has none: its drawer has Cancel). */
  onRemove?: () => void;
  /** "Alex has two coverages in 2031.": this row shares a year with an earlier one. */
  overlap?: string | null;
}) {
  const set = (patch: Partial<CoveragePeriod>) => onChange({ ...period, ...patch });
  const who = personName(names, period.person);
  return (
    <div
      className="health-row"
      role="group"
      aria-label={`Coverage ${who} from ${period.start_year}`}
    >
      {overlap && (
        // Checked here as on the server (which refuses the plan), so it is fixed at the row.
        <p
          className="field-error"
          role="status"
          data-row-invalid=""
          data-row-blocking=""
          data-row-label={`Health care › ${who}`}
          title={overlap}
        >
          {overlap}
        </p>
      )}
      <Field label="Person">
        <select value={period.person} onChange={(e) => set({ person: e.target.value })}>
          {owners.map((o) => (
            <option key={o} value={o}>
              {personName(names, o)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Coverage" help="coverage.kind">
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
        <NumberInput
          inputMode="numeric"
          value={period.start_year}
          onValue={(n) => set({ start_year: n })}
        />
      </Field>
      <Field label="To year (blank: end)">
        <NumberInput
          nullable
          inputMode="numeric"
          value={period.end_year}
          onValue={(n) => set({ end_year: n })}
        />
      </Field>
      {period.kind === "aca" && (
        <>
          <MoneyInput
            label="Benchmark SLCSP premium, yearly (today's $)"
            help="coverage.slcsp"
            per="yr"
            value={period.slcsp_annual ?? "0"}
            onChange={(v) => set({ slcsp_annual: v })}
          />
          <Check
            label="Use the benchmark as my premium"
            help="coverage.premium"
            checked={period.premium_annual == null}
            onChange={(on) =>
              set({
                premium_annual: on
                  ? null
                  : isAmount(period.slcsp_annual)
                    ? period.slcsp_annual
                    : "0",
              })
            }
          />
          {period.premium_annual != null && (
            <MoneyInput
              label="Your plan's premium, yearly (0 is allowed)"
              per="yr"
              value={period.premium_annual}
              onChange={(v) => set({ premium_annual: isAmount(v) ? v : "0" })}
            />
          )}
        </>
      )}
      {period.kind === "medicare" && (
        <Check
          label="Part D"
          help="coverage.part_d"
          checked={period.part_d ?? true}
          onChange={(on) => set({ part_d: on })}
        />
      )}
      {onRemove && (
        <button type="button" className="secondary" onClick={onRemove}>
          Remove coverage
        </button>
      )}
    </div>
  );
}

/** A new coverage row can be added: whole years in order, and an ACA row's benchmark typed in. */
function coverageReady(c: CoveragePeriod): boolean {
  if (!Number.isInteger(c.start_year)) return false;
  if (c.end_year != null && c.end_year < c.start_year) return false;
  return c.kind !== "aca" || isAmount(c.slcsp_annual);
}

/** Where a new coverage row starts: the year after the person's last row ends, else the plan's
 * start year. A new row never starts on top of one already there (input-screens.md I5). */
function newCoverageStart(coverage: CoveragePeriod[], person: string, startYear: number): number {
  const own = coverage.filter((c) => c.person === person);
  if (!own.length) return startYear;
  const last = Math.max(...own.map((c) => c.end_year ?? c.start_year));
  return Math.max(startYear, last + 1);
}

/** The household's medical expenses and what the other HSAs already take, for the HSA cap field. */
interface HsaMedical {
  medical: number;
  others: number;
  onOpenMedical?: () => void;
}

/** Yearly medical spend from this HSA while working. Empty keeps the old behaviour (the HSA pays
 * all medical expenses). A value above what is left of the household's medical expenses is shown as
 * a field error and is not sent. */
function HsaMedicalField({
  plan,
  onChange,
  ctx,
}: {
  plan: AccountPlan;
  onChange: (p: AccountPlan) => void;
  ctx: HsaMedical;
}) {
  const saved = plan.contributions?.hsa_medical_while_working ?? null;
  const max = Math.max(ctx.medical - ctx.others, 0);
  const send = (v: string | null) =>
    onChange({ ...plan, contributions: { ...plan.contributions, hsa_medical_while_working: v } });
  const none = ctx.medical <= 0;
  const left = ctx.medical - ctx.others - Number(saved ?? 0);
  return (
    <>
      <Field
        label="Yearly medical spend from this HSA while working"
        help="account.hsa_medical_while_working"
      >
        <NumberInput
          nullable
          strict
          min={0}
          max={max}
          step={1}
          grouped
          prefix="$"
          suffix="/yr"
          disabled={none}
          value={none ? "" : saved}
          onValue={(n, text) => send(n === null ? null : text)}
        />
      </Field>
      {none ? (
        <p className="muted help">Enter medical expenses in Health first</p>
      ) : (
        <>
          <p className="muted help">
            Medical expenses entered: {money(ctx.medical)} a year (
            {ctx.onOpenMedical ? (
              <button type="button" className="link" onClick={ctx.onOpenMedical}>
                Health tab
              </button>
            ) : (
              "Health tab"
            )}
            )
          </p>
          {saved === null ? (
            <p className="muted help">Empty: the HSA pays all medical expenses, as before</p>
          ) : (
            left >= 0 && (
              <p className="muted help">Leave {money(left)} invested, pay medical from income</p>
            )
          )}
        </>
      )}
    </>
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
      <Field label="HSA coverage tier" help="account.hsa_coverage">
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
          ? `Annual limit ${money(Number(applied.limit))} in ${applied.year}, plus the age-55 catch-up.`
          : "The annual limit shows after the next run."}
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
  const loc = scenario.location;
  const expansion = loc?.medicaid_expansion.value;
  const overlaps = coverageOverlaps(health.coverage);
  // A new row is a draft until "Add coverage": empty benchmark, after the person's last row.
  const [newCoverage, setNewCoverage] = useState<CoveragePeriod | null>(null);
  const addCoverage = useRef<HTMLButtonElement>(null);
  const endNewCoverage = () => {
    setNewCoverage(null);
    addCoverage.current?.focus();
  };
  const newOverlap = newCoverage
    ? (coverageOverlaps([...health.coverage, newCoverage]).at(-1) ?? null)
    : null;
  return (
    <fieldset id={HEALTH_COVERAGE_ID}>
      <legend>Health coverage and cliffs</legend>
      <Explainer id="health" />
      {health.coverage.map((c, i) => (
        <CoverageFields
          key={i}
          period={c}
          owners={owners}
          names={personNames(scenario)}
          overlap={
            overlaps[i] === null ? null : overlapText(scenario, c.person, overlaps[i] ?? undefined)
          }
          onChange={(p) =>
            setHealth({ coverage: health.coverage.map((x, j) => (j === i ? p : x)) })
          }
          onRemove={() => setHealth({ coverage: health.coverage.filter((_, j) => j !== i) })}
        />
      ))}
      <button
        type="button"
        className="secondary"
        ref={addCoverage}
        onClick={() =>
          setNewCoverage({
            person: "taxpayer",
            kind: "aca",
            start_year: newCoverageStart(health.coverage, "taxpayer", scenario.start_year),
            slcsp_annual: "",
          })
        }
      >
        Add coverage
      </button>
      {newCoverage && (
        <AddDrawer
          title="New coverage"
          addText="Add coverage"
          canAdd={newOverlap === null && coverageReady(newCoverage)}
          onCancel={endNewCoverage}
          onAdd={() => {
            setHealth({ coverage: [...health.coverage, newCoverage] });
            endNewCoverage();
          }}
        >
          {newOverlap !== null && (
            <p className="field-error" role="status">
              {overlapText(scenario, newCoverage.person, newOverlap)} Change the years first.
            </p>
          )}
          <CoverageFields
            period={newCoverage}
            owners={owners}
            names={personNames(scenario)}
            onChange={(p) =>
              setNewCoverage(
                p.person === newCoverage.person
                  ? p
                  : {
                      ...p,
                      start_year: newCoverageStart(health.coverage, p.person, scenario.start_year),
                    },
              )
            }
          />
        </AddDrawer>
      )}
      <p className="muted wrap-anywhere">
        Location:{" "}
        {loc ? `${loc.name || loc.id}${loc.us_resident ? "" : " (not US-resident)"}` : "none"}.
        Medicaid adult group:{" "}
        {expansion === true
          ? "covered (expansion state)"
          : expansion === false
            ? "not covered"
            : "unknown, not evaluated"}
        {loc?.medicaid_expansion.source && (
          <>
            {" ("}
            <a href={loc.medicaid_expansion.source} target="_blank" rel="noopener noreferrer">
              Source
            </a>
            {`, verified ${loc.medicaid_expansion.verified})`}
          </>
        )}
        .
      </p>
      <div id={NEAR_CLIFF_MARGIN_ID}>
        <MoneyInput
          label="Near-cliff warning margin ($ of income below a line)"
          help="health.near_cliff_margin"
          value={health.near_cliff_margin}
          onChange={(v) => setHealth({ near_cliff_margin: v })}
        />
      </div>
    </fieldset>
  );
}

/** The rarely edited health inputs; shown last on the Health tab, below the costs. */
function HealthAdvanced({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (patch: Partial<Scenario>) => void;
}) {
  const health = { ...EMPTY_HEALTH, ...scenario.health };
  const setHealth = (patch: Partial<HealthPlan>) => onChange({ health: { ...health, ...patch } });
  const priorYears = [scenario.start_year - 2, scenario.start_year - 1];
  return (
    <Advanced id="health" title="Advanced: poverty-level size and IRMAA history">
      <div className="row">
        <Field
          label="Household size for FPL (blank: the people in the plan)"
          help="health.household_size"
        >
          <NumberInput
            nullable
            min={1}
            max={20}
            inputMode="numeric"
            value={health.household_size}
            onValue={(n) => setHealth({ household_size: n })}
          />
        </Field>
        {priorYears.map((y) => (
          <MoneyInput
            key={y}
            label={`IRMAA MAGI for ${y} (sets ${y + 2} premiums)`}
            help="health.irmaa_magi"
            nullable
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
    </Advanced>
  );
}

/** The input tabs, in order, and the sections each one holds. */
export const INPUT_TABS = [
  {
    id: "household",
    label: "You and your household",
    short: "You and household",
    // Plus one section per person (`data-owner`), headed by the person's name.
    sections: ["Household"],
  },
  {
    id: "income",
    label: "Income",
    short: "Income",
    // One section per person (`data-owner`): "Alex: wages and Social Security".
    sections: ["Pensions and annuities"],
  },
  {
    id: "accounts",
    label: "Savings and accounts",
    short: "Savings",
    sections: ["Accounts (balances at December 31 before the start year)"],
  },
  {
    id: "spending",
    label: "Spending",
    short: "Spending",
    sections: ["Spending"],
  },
  {
    id: "mortgage",
    label: "Home and property",
    short: "Home",
    sections: ["Mortgage", "Home (property taxes)", "Other properties (property taxes)"],
  },
  {
    id: "health",
    label: "Health care",
    short: "Health care",
    sections: ["Health coverage and cliffs", "Health costs"],
  },
  {
    id: "locations",
    label: "Where you live",
    short: "Where you live",
    sections: ["Where you live"],
  },
  {
    id: "estate",
    label: "Heirs",
    short: "Heirs",
    sections: ["Estate: heirs and beneficiaries"],
  },
] as const;

export type InputTab = (typeof INPUT_TABS)[number]["id"];
export const INPUT_TAB_IDS: string[] = INPUT_TABS.map((t) => t.id);

/** The market assumptions are not an input tab: the Assumptions bar holds them (the wizard still has
 * a step for them). */
export const BUDGET_MARKET_AREAS: readonly string[] = ["assumptions"];

/** The input tab (or the Assumptions bar) holding a scenario field, from a validation path like
 * "taxpayer.birth_date". */
export function inputTabOf(path: string): InputTab | "assumptions" | null {
  const [head, next] = path.split(".");
  if (["name", "filing_status", "start_year", "end_year"].includes(head)) return "household";
  if (head === "taxpayer" || head === "spouse")
    return next === "wages" || next === "social_security" || next === "pension"
      ? "income"
      : "household";
  if (head === "accounts") return "accounts";
  if (head === "spending") return "spending";
  if (head === "health" || head === "law") return "health";
  if (head === "locations" || head === "location_timeline") return "locations";
  if (head === "assumptions") return next === "fx" ? "locations" : "assumptions";
  if (head === "mortgage" || head === "home" || head === "properties") return "mortgage";
  if (head === "estate") return next === "pension_survivor_share" ? "income" : "estate";
  return null;
}

/** Fields the browser rejects (out of range, bad date), per tab panel; recounted on every edit in
 * the form. */
function useInvalidFields(form: RefObject<HTMLFormElement | null>): [FieldIssue[], () => void] {
  const [items, setItems] = useState<FieldIssue[]>([]);
  const recount = () => {
    const next = INPUT_TABS.flatMap((t) =>
      collectInvalid(form.current?.querySelector(`#input-panel-${t.id}`), t.id),
    );
    setItems((old) => (issueSignature(old) === issueSignature(next) ? old : next));
  };
  return [items, recount];
}

const countsByTab = (items: FieldIssue[]) => {
  const counts: Record<string, number> = {};
  for (const i of items) counts[i.tab] = (counts[i.tab] ?? 0) + 1;
  return counts;
};

const canonicalCounts = (c: Record<string, number>) =>
  JSON.stringify(Object.entries(c).sort(([a], [b]) => (a < b ? -1 : 1)));

/** The input tabs for the navigation. `attention` names the tabs with a problem: they show ●, the
 * others ✓ (the issues fly-out lists the problems). */
export function inputTabDefs(attention?: ReadonlySet<string>): TabDef[] {
  return INPUT_TABS.map((t) => ({
    id: t.id,
    label: t.label,
    short: t.short,
    badge: attention && attentionMark(attention.has(t.id)),
  }));
}

/** ● needs attention, ✓ all set. Decoration: the Review checklist and issues fly-out say it in words. */
export function attentionMark(needs: boolean) {
  return (
    <span
      className={`tab-mark ${needs ? "needs" : "ok"}`}
      aria-hidden="true"
      title={needs ? "Needs attention" : "All set"}
    >
      {needs ? "●" : "✓"}
    </span>
  );
}

type SetScenario = (patch: Partial<Scenario>) => void;

/** Plan name, filing status and years. `basic` leaves out the end year. */
/** The start years a plan may have: this year ± 1, widened to include `current`. */
export function startYearBounds(current: number, now = new Date().getFullYear()) {
  const ok = Number.isFinite(current);
  return {
    min: ok ? Math.min(current, now - 1) : now - 1,
    max: ok ? Math.max(current, now + 1) : now + 1,
  };
}

export function HouseholdFields({
  scenario,
  set,
  basic = false,
}: {
  scenario: Scenario;
  set: SetScenario;
  basic?: boolean;
}) {
  // A plan starts this year, give or take one; the year it was opened with stays allowed, so an
  // older plan is not flagged for its own start.
  const [years] = useState(() => startYearBounds(scenario.start_year));
  return (
    <fieldset>
      <legend>Household</legend>
      <Explainer id="household" />
      <Field label="Scenario name">
        <input value={scenario.name} onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <Field label="Filing status" help="filing_status">
        <select
          value={scenario.filing_status}
          onChange={(e) => {
            const status = e.target.value;
            if (status === "mfj") set({ filing_status: status });
            else if (confirmRemoveSpouse(scenario)) set(withoutSpouse(scenario, status));
          }}
        >
          <option value="mfj">Married filing jointly</option>
          <option value="single">Single</option>
          <option value="hoh">Head of household</option>
        </select>
      </Field>
      <Field label="Start year" help="start_year">
        <NumberInput
          min={years.min}
          max={years.max}
          inputMode="numeric"
          data-path="start_year"
          value={scenario.start_year}
          onValue={(n) => set({ start_year: n })}
        />
      </Field>
      {!basic && (
        <Field label="End year (blank: last life expectancy)" help="end_year">
          <NumberInput
            nullable
            inputMode="numeric"
            value={scenario.end_year}
            onValue={(n) => set({ end_year: n })}
          />
        </Field>
      )}
    </fieldset>
  );
}

/** Annual spending, rise with inflation and the one-off items. */
export function SpendingFields({
  scenario,
  set,
  onOpenHealthCosts,
  guided = false,
}: {
  scenario: Scenario;
  set: SetScenario;
  /** Goes to the Health costs area (the Health tab, or the wizard's own copy of it). */
  onOpenHealthCosts?: () => void;
  /** The guided wizard: no working-years floor note and no pointer to a panel it lacks. */
  guided?: boolean;
}) {
  return (
    <fieldset className="spending">
      <legend>Spending</legend>
      <Explainer id="spending" />
      <PhoneFold summary="Before you enter spending: what the plan already counts">
        <p className="spending-note" data-testid="spending-note">
          {SPENDING_NOTE}
        </p>
        {!guided && (
          <p className="spending-note" data-testid="spending-floor-note">
            {SPENDING_FLOOR_NOTE}
          </p>
        )}
      </PhoneFold>
      <MoneyInput
        label="Annual spending (today's $)"
        help="spending.annual"
        per="yr"
        value={scenario.spending.annual}
        onChange={(v) => set({ spending: { ...scenario.spending, annual: v } })}
      />
      <Check
        label="Rise with inflation"
        help="spending.indexed"
        checked={scenario.spending.indexed}
        onChange={(on) => set({ spending: { ...scenario.spending, indexed: on } })}
      />
      {!guided && <p className="muted help">The spending strategy is on the Spending tab.</p>}
      {onOpenHealthCosts && (
        <p className="muted help">
          Health premiums and out-of-pocket medical are not part of this amount:{" "}
          <button type="button" className="link" onClick={onOpenHealthCosts}>
            enter them under Health costs
          </button>
          .
        </p>
      )}
      <OneOffSpendingFields
        scenario={scenario}
        onChange={(one_off) => set({ spending: { ...scenario.spending, one_off } })}
      />
    </fieldset>
  );
}

/** Inflation and the four fixed returns (`realEstate` false: the wizard, which has no property). */
export function AssumptionsFields({
  scenario,
  set,
  realEstate = true,
}: {
  scenario: Scenario;
  set: SetScenario;
  realEstate?: boolean;
}) {
  const returns = scenario.assumptions.returns;
  const setReturn = (cls: string, v: string) =>
    set({ assumptions: { ...scenario.assumptions, returns: { ...returns, [cls]: v } } });
  return (
    <fieldset>
      <legend>Assumptions</legend>
      <Explainer id="assumptions" />
      <PercentInput
        label="Inflation"
        help="assumptions.inflation"
        value={scenario.assumptions.inflation}
        onChange={(v) => set({ assumptions: { ...scenario.assumptions, inflation: v } })}
      />
      <PercentInput
        label="Health inflation"
        help="assumptions.health_inflation"
        nullable
        placeholder="same as Inflation"
        value={scenario.assumptions.health_inflation}
        onChange={(v) =>
          set({ assumptions: { ...scenario.assumptions, health_inflation: v === "" ? null : v } })
        }
      />
      <PercentInput
        label="Stocks return"
        help="assumptions.returns.stocks"
        value={returns.stocks}
        onChange={(v) => setReturn("stocks", v)}
      />
      <PercentInput
        label="Bonds return"
        help="assumptions.returns.bonds"
        value={returns.bonds}
        onChange={(v) => setReturn("bonds", v)}
      />
      <PercentInput
        label="Cash return"
        help="assumptions.returns.cash"
        value={returns.cash}
        onChange={(v) => setReturn("cash", v)}
      />
      {realEstate && (
        <PercentInput
          label="Real estate return"
          help="assumptions.returns.real_estate"
          value={returns.real_estate}
          onChange={(v) => setReturn("real_estate", v)}
        />
      )}
    </fieldset>
  );
}

/** How much of the savings is taxed when withdrawn, tax-free (Roth) or neither (input-screens.md §6.1). */
function TaxTypeTotals({ accounts }: { accounts: readonly AccountPlan[] }) {
  if (accounts.length === 0) return null;
  const sums = { pre: 0, roth: 0, other: 0 };
  for (const p of accounts)
    for (const [b, v] of buckets(p.account)) {
      if (b === "Pre-tax") sums.pre += v;
      else if (b === "Roth") sums.roth += v;
      else sums.other += v;
    }
  return (
    <p className="muted" data-testid="tax-type-totals">
      Taxed when withdrawn {money(sums.pre)} · Tax-free (Roth) {money(sums.roth)} · Other{" "}
      {money(sums.other)}
    </p>
  );
}

/** The accounts list with its Add button and drawer. */
export function AccountsFields({
  scenario,
  set,
  result,
  onOpenMedical,
}: {
  scenario: Scenario;
  set: SetScenario;
  result?: ProjectionResult | null;
  /** Goes to where the household's medical expenses are entered (the Health tab). */
  onOpenMedical?: () => void;
}) {
  const owners: Owner[] = scenario.spouse ? ["taxpayer", "spouse"] : ["taxpayer"];
  return (
    <fieldset className="accounts">
      <legend>Accounts (balances at December 31 before the start year)</legend>
      <Explainer id="accounts" />
      <TaxTypeTotals accounts={scenario.accounts} />
      <RepeatingList<AccountPlan>
        label="Accounts"
        noun="account"
        addLabel="Add an account"
        items={scenario.accounts}
        onChange={(accounts) => set({ accounts })}
        itemName={(p) => p.account.name || p.account.id}
        columns={[
          { header: "Name", cell: (p) => p.account.name || p.account.id },
          { header: "Type", cell: (p) => KIND_LABELS[p.account.kind] ?? p.account.kind },
          {
            header: "Owner",
            cell: (p) => personName(personNames(scenario), p.account.owner),
          },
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
        types={ACCOUNT_CHOICES}
        chooser={{
          question: "What kind of account?",
          note: "Pensions and annuities go under Income.",
        }}
        empty="No accounts yet. Add each cash, brokerage, IRA, 401(k) and HSA balance you hold."
        newItem={(kind) => newAccount(kind ?? "cash", scenario)}
        duplicate={(p) => duplicateAccount(p, scenario)}
        ready={(p) =>
          isAmount(p.account[mainBalance(p.account.kind)]) &&
          (p.account.kind !== "taxable" || isAmount(p.account.cost_basis))
        }
        renderEditor={(plan, update) => (
          <AccountFields
            plan={plan}
            owners={owners}
            names={personNames(scenario)}
            startYear={scenario.start_year}
            onChange={update}
            result={result}
            hsaMedical={{
              medical: workingMedical(scenario),
              others: scenario.accounts
                .filter((p) => p.account.id !== plan.account.id)
                .reduce((n, p) => n + Number(p.contributions?.hsa_medical_while_working ?? 0), 0),
              onOpenMedical,
            }}
          />
        )}
      />
    </fieldset>
  );
}

/** All plan inputs, one tab per area. Every tab stays mounted (inputs are light), so field
 * validity can be counted on tabs that are not shown. */
export default function ScenarioForm({
  scenario,
  onChange,
  result,
  tab: controlledTab,
  onTab,
  onInvalid,
  onIssues,
}: {
  scenario: Scenario;
  onChange: (s: Scenario) => void;
  /** The selected input tab, when the page owns it (so it can open a tab from elsewhere). */
  tab?: string;
  onTab?: (id: string) => void;
  /** Reports the browser-rejected field counts per tab (for the page's navigation badges). */
  onInvalid?: (counts: Record<string, number>) => void;
  /** Reports each browser-rejected field (for the issues fly-out). */
  onIssues?: (items: FieldIssue[]) => void;
  /** The last projection of exactly these inputs: plan cards show the amounts applied. */
  result?: ProjectionResult | null;
}) {
  const set = (patch: Partial<Scenario>) => onChange({ ...scenario, ...patch });
  const owners: Owner[] = scenario.spouse ? ["taxpayer", "spouse"] : ["taxpayer"];
  const own = useTabState("in", INPUT_TAB_IDS, "household");
  const standalone = controlledTab === undefined || !onTab;
  const [tab, setTab] = standalone ? own : [controlledTab, onTab];
  const ref = useRef<HTMLFormElement>(null);
  const [fields, recount] = useInvalidFields(ref);
  // Recounted after every change of the inputs too, not only typing: an added row, an undo or a
  // chat edit can make a field or row invalid (and the plan as loaded is checked at once).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- recount when the inputs change
  useEffect(() => recount(), [scenario]);
  const invalid = countsByTab(fields);
  const counts = canonicalCounts(invalid);
  useEffect(() => {
    onInvalid?.(invalid);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report when the counts change
  }, [counts]);
  const signature = issueSignature(fields);
  useEffect(() => {
    onIssues?.(fields);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report when the list changes
  }, [signature]);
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
                tabs: inputTabDefs(),
                active: tab,
                onSelect: setTab,
              },
            ]}
          />
        )}
        {panel(
          "household",
          <>
            <HouseholdFields scenario={scenario} set={set} />

            <PersonFields
              owner="taxpayer"
              person={scenario.taxpayer}
              startYear={scenario.start_year}
              onChange={(p) => set({ taxpayer: p })}
            />
            {scenario.spouse && (
              <PersonFields
                owner="spouse"
                person={scenario.spouse}
                startYear={scenario.start_year}
                onChange={(p) => set({ spouse: p })}
              />
            )}
          </>,
        )}

        {panel(
          "income",
          <>
            <Explainer id="income" />
            <PersonIncomeFields
              owner="taxpayer"
              person={scenario.taxpayer}
              ssOff={scenario.never_claim_social_security ?? false}
              claimLocked={scenario.ss_claim_early_reinvest ?? false}
              onChange={(p) => set({ taxpayer: p })}
            />
            {scenario.spouse && (
              <PersonIncomeFields
                owner="spouse"
                person={scenario.spouse}
                ssOff={scenario.never_claim_social_security ?? false}
                claimLocked={scenario.ss_claim_early_reinvest ?? false}
                onChange={(p) => set({ spouse: p })}
              />
            )}
            <PensionsCard scenario={scenario} set={set} />
          </>,
        )}

        {panel(
          "health",
          <>
            <HealthFields scenario={scenario} owners={owners} onChange={set} />
            <HealthCostsFields scenario={scenario} set={set} />
            <HealthAdvanced scenario={scenario} onChange={set} />
          </>,
        )}

        {panel("locations", <LocationsSection scenario={scenario} onChange={onChange} />)}

        {panel(
          "mortgage",
          <MortgageSection
            scenario={scenario}
            onChange={onChange}
            onOpenMoves={() => setTab("locations")}
          />,
        )}

        {panel(
          "accounts",
          <AccountsFields
            scenario={scenario}
            set={set}
            result={result}
            onOpenMedical={() => {
              setTab("health");
              // The tab panel is mounted already; scroll after it is shown.
              setTimeout(() => document.getElementById(OOP_MEDICAL_ID)?.scrollIntoView?.(), 0);
            }}
          />,
        )}

        {panel(
          "spending",
          <SpendingTab
            scenario={scenario}
            onChange={onChange}
            onOpenAccounts={() => setTab("accounts")}
            onOpenHealthCosts={() => {
              setTab("health");
              setTimeout(() => document.getElementById(HEALTH_COSTS_ID)?.scrollIntoView?.(), 0);
            }}
          />,
        )}

        {panel("estate", <EstateFields scenario={scenario} onChange={set} />)}
      </RecountContext.Provider>
    </form>
  );
}
