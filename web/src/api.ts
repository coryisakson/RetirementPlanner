export interface Health {
  status: string;
  engine_version: string;
}

export async function fetchHealth(): Promise<Health> {
  const res = await fetch("/api/health");
  if (!res.ok) throw new Error(`health check failed: ${res.status}`);
  return (await res.json()) as Health;
}

// Money and rates travel as decimal strings (exact); the UI converts them for display only.
export type Dec = string;

export interface SocialSecurityPlan {
  pia_monthly: Dec | null;
  claim_age_years: number;
  claim_age_months: number;
  current_monthly_benefit?: Dec | null;
}

export interface PersonPlan {
  birth_date: string;
  retirement_date?: string | null;
  wages: Dec;
  wage_growth?: Dec | null;
  life_expectancy: number;
  social_security?: SocialSecurityPlan | null;
  pension?: unknown;
}

export interface ContributionPlan {
  employee_deferral?: Dec;
  employer?: Dec;
  after_tax?: Dec;
  amount?: Dec;
  [key: string]: unknown;
}

export interface AccountPlan {
  // The engine account model; fields depend on `kind`.
  account: { kind: string; id: string; name?: string; owner: string; [key: string]: unknown };
  asset_mix?: Record<string, Dec> | null;
  contributions?: ContributionPlan | null;
  current_employer?: boolean;
}

export interface Scenario {
  name: string;
  start_year: number;
  end_year: number | null;
  filing_status: string;
  taxpayer: PersonPlan;
  spouse: PersonPlan | null;
  accounts: AccountPlan[];
  spending: { annual: Dec; indexed: boolean; one_off: unknown[] };
  assumptions: { inflation: Dec; returns: Record<string, Dec> };
}

export interface TraceEntry {
  step: string;
  description: string;
  rules: Record<string, string>;
  lines: Record<string, Dec>;
}

export interface WithdrawalLine {
  account_id: string;
  purpose: string;
  treatment: string;
  amount: Dec;
  taxable: Dec;
}

export interface PenaltyLine {
  account_id: string;
  kind: string;
  base: Dec;
  tax: Dec;
  rule: string;
}

export interface YearRow {
  year: number;
  ages: Record<string, number>;
  rules_status: "verified" | "projected";
  rules_projected_from: number | null;
  deflator: Dec;
  working: Record<string, boolean>;
  income: {
    wages: Dec;
    taxable_wages: Dec;
    social_security: Dec;
    taxable_social_security: Dec;
    pension: Dec;
    interest: Dec;
    ordinary_dividends: Dec;
    qualified_dividends: Dec;
    capital_gains: Dec;
    taxable_distributions: Dec;
  };
  withdrawals: WithdrawalLine[];
  withdrawals_total: Dec;
  withdrawals_by_treatment: Record<string, Dec>;
  rmd_required: Dec;
  rmds: Record<string, Dec>;
  contributions: Dec;
  contributions_from_household: Dec;
  spending: Dec;
  agi: Dec;
  taxable_income: Dec;
  income_tax: Dec;
  niit: Dec;
  additional_tax: Dec;
  federal_tax: Dec;
  effective_rate: Dec;
  marginal_rate: Dec;
  marginal_preferential_rate: Dec | null;
  penalties: PenaltyLine[];
  growth: Dec;
  surplus: Dec;
  surplus_deposited: Dec;
  shortfall: Dec;
  shortfall_flag: boolean;
  start_balances: Record<string, Dec>;
  end_balances: Record<string, Dec>;
  end_total: Dec;
  trace: TraceEntry[];
}

export interface ProjectionResult {
  scenario_name: string;
  start_year: number;
  end_year: number;
  return_path: string;
  inflation: Dec;
  rows: YearRow[];
  summary: {
    years: number;
    lifetime_federal_tax: Dec;
    lifetime_additional_tax: Dec;
    shortfall_years: number[];
    first_rmd_year: number | null;
    social_security_start: Record<string, number | null>;
    ending_balance: Dec;
    ending_balance_real: Dec;
  };
}

/** An API error with a readable message (validation paths or the blocked rule values). */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

interface ValidationItem {
  loc: (string | number)[];
  msg: string;
}

export function describeError(status: number, body: unknown): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (status === 409 && detail && typeof detail === "object" && "blocked" in detail) {
    const blocked = (detail as { blocked: { path: string; needed_by: string }[] }).blocked;
    return (
      "Run blocked by unverified tax rules: " +
      blocked.map((b) => `${b.path} (needed by ${b.needed_by})`).join("; ")
    );
  }
  if (Array.isArray(detail)) {
    return (detail as ValidationItem[])
      .map((d) => `${d.loc.filter((p) => p !== "body").join(".") || "input"}: ${d.msg}`)
      .join("; ");
  }
  return `Request failed (${status})`;
}

async function parse<T>(res: Response): Promise<T> {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(describeError(res.status, body), res.status);
  return body as T;
}

export async function fetchSample(): Promise<Scenario> {
  return parse<Scenario>(await fetch("/api/projection/sample"));
}

export async function runProjection(scenario: Scenario): Promise<ProjectionResult> {
  return parse<ProjectionResult>(
    await fetch("/api/projection/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scenario),
    }),
  );
}
