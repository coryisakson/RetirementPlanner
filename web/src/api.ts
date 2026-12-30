export interface Health {
  status: string;
  engine_version: string;
}

export async function fetchHealth(): Promise<Health> {
  const res = await fetch("/api/health");
  if (!res.ok) throw new Error(`health check failed: ${res.status}`);
  return (await res.json()) as Health;
}

export interface UpdateAvailable {
  current: string;
  latest: string | null;
  newer: boolean;
  notes_markdown: string | null;
  asset_name: string | null;
  asset_url: string | null;
  sha256_url: string | null;
  published_at: string | null;
  release_url: string | null;
  environment?: "desktop" | "docker" | "other";
  image_tag?: string;
}

/** The check never fails at the HTTP level: a failure is `{error}`, an off switch `{disabled}`. */
export type UpdateCheck =
  UpdateAvailable | { error: string } | { disabled: true; current?: string };

export interface UpdateSettings {
  enabled: boolean;
  default_enabled: boolean;
  locked_by_env: boolean;
  environment: string;
}

export async function fetchUpdateCheck(): Promise<UpdateCheck> {
  const res = await fetch("/api/update/check");
  if (!res.ok) throw new Error(`update check failed: ${res.status}`);
  return (await res.json()) as UpdateCheck;
}

export async function fetchUpdateSettings(): Promise<UpdateSettings> {
  const res = await fetch("/api/update/settings");
  if (!res.ok) throw new Error(`update settings failed: ${res.status}`);
  return (await res.json()) as UpdateSettings;
}

export async function saveUpdateSettings(enabled: boolean): Promise<UpdateSettings> {
  const res = await fetch("/api/update/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) throw new Error(`saving update settings failed: ${res.status}`);
  return (await res.json()) as UpdateSettings;
}

/** Chat autosave: when on, an applied chat edit also saves a version (off by default). */
export async function fetchChatAutosave(): Promise<{ enabled: boolean }> {
  const res = await fetch("/api/settings/chat-autosave");
  if (!res.ok) throw new Error(`chat autosave setting failed: ${res.status}`);
  return (await res.json()) as { enabled: boolean };
}

export async function saveChatAutosave(enabled: boolean): Promise<{ enabled: boolean }> {
  const res = await fetch("/api/settings/chat-autosave", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) throw new Error(`saving the chat autosave setting failed: ${res.status}`);
  return (await res.json()) as { enabled: boolean };
}

export interface ClaudeDesktopStatus {
  supported: boolean;
  config_path: string | null;
  connected: boolean;
  claude_found: boolean;
}

/** One-click Claude Desktop connect (desktop app only; `supported` is false elsewhere). */
export async function fetchClaudeDesktop(): Promise<ClaudeDesktopStatus> {
  const res = await fetch("/api/assistant/claude-desktop");
  if (!res.ok) throw new Error(`Claude Desktop status failed: ${res.status}`);
  return (await res.json()) as ClaudeDesktopStatus;
}

export async function changeClaudeDesktop(method: "POST" | "DELETE"): Promise<ClaudeDesktopStatus> {
  const res = await fetch("/api/assistant/claude-desktop", { method });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { detail?: string };
    throw new Error(body.detail ?? `Claude Desktop request failed: ${res.status}`);
  }
  return (await res.json()) as ClaudeDesktopStatus;
}

export interface UpdateStatus {
  stage: "idle" | "downloading" | "verifying" | "backing_up" | "launching" | "error";
  bytes_done?: number;
  bytes_total?: number;
  error?: string | null;
  supported?: boolean;
}

export async function applyUpdate(): Promise<UpdateStatus> {
  const res = await fetch("/api/update/apply", { method: "POST" });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { detail?: string };
    throw new Error(body.detail ?? `update failed: ${res.status}`);
  }
  return (await res.json()) as UpdateStatus;
}

export async function fetchUpdateStatus(): Promise<UpdateStatus> {
  const res = await fetch("/api/update/status");
  if (!res.ok) throw new Error(`update status failed: ${res.status}`);
  return (await res.json()) as UpdateStatus;
}

// Money and rates travel as decimal strings (exact); the UI converts them for display only.
export type Dec = string;

export interface SocialSecurityPlan {
  pia_monthly: Dec | null;
  claim_age_years: number;
  claim_age_months: number;
  current_monthly_benefit?: Dec | null;
}

/** A pension or annuity: yearly dollars from `start_year`; start-year dollars when `indexed`. */
export interface PensionPlan {
  annual: Dec;
  start_year: number;
  indexed: boolean;
}

export interface PersonPlan {
  name?: string;
  birth_date: string;
  retirement_date?: string | null;
  wages: Dec;
  wage_growth?: Dec | null;
  life_expectancy: number;
  social_security?: SocialSecurityPlan | null;
  pension?: PensionPlan | null;
  /** Step 11: the year this person dies (end of the year); null = lives to the end. */
  death_year?: number | null;
}

/** A dated addition to an account's usual contributions (both years included; set by chat). */
export interface ExtraContribution {
  start_year: number;
  end_year: number;
  employee_deferral?: Dec;
  employer?: Dec;
  after_tax?: Dec;
  amount?: Dec;
  indexed?: boolean;
}

export interface ContributionPlan {
  extra?: ExtraContribution[];
  employee_deferral?: Dec;
  employer?: Dec;
  after_tax?: Dec;
  amount?: Dec;
  hsa_coverage?: "self_only" | "family";
  /** HSA only: most this HSA pays toward medical expenses a year while its owner works (start-year
   * dollars). null/absent = it pays all medical expenses. */
  hsa_medical_while_working?: Dec | null;
  [key: string]: unknown;
}

// Employer plan feature checkboxes (engine PlanFeatures). Older saved plans may omit them: false.
export interface PlanFeatures {
  allows_after_tax?: boolean;
  allows_in_plan_roth_conversion?: boolean;
  allows_roth_employer_contributions?: boolean;
}

export interface AccountPlan {
  // The engine account model; fields depend on `kind`.
  account: {
    kind: string;
    id: string;
    name?: string;
    owner: string;
    // employer_plan only (absent on older saved plans: features off, balances "0")
    features?: PlanFeatures;
    after_tax_basis?: Dec;
    after_tax_earnings?: Dec;
    roth_employer_contributions?: boolean;
    [key: string]: unknown;
  };
  asset_mix?: Record<string, Dec> | null;
  contributions?: ContributionPlan | null;
  current_employer?: boolean;
  /** A fixed yearly return for this account in place of its asset mix (set by chat). */
  return_override?: Dec | null;
}

/** One preset of an alternative holding (GET /api/alt-presets: the engine's table). */
export interface AltPreset {
  label: string;
  tax_class: "collectible" | "property";
  real_return: Dec;
  volatility: Dec;
  /** Costs by form ("physical", "etf") for metals, or the single key "any". */
  costs: Record<string, { holding_cost: Dec; sale_cost: Dec }>;
  note: string;
}

export interface AltPresets {
  presets: Record<string, AltPreset>;
  tax_classes: Record<string, string>;
  disclaimer: string;
}

export async function fetchAltPresets(): Promise<AltPresets> {
  return parse<AltPresets>(await fetch("/api/alt-presets"));
}

/** Alternative holdings in one projected year (only on plans that have any). */
export interface AlternativeYear {
  balance_start: Dec;
  balance_end: Dec;
  sale_proceeds: Dec;
  sale_cost: Dec;
  gain_collectible: Dec;
  gain_property: Dec;
  tax_attributable: Dec;
}

export type CoverageKind = "employer" | "aca" | "medicare" | "other";

export interface CoveragePeriod {
  person: string;
  kind: CoverageKind;
  start_year: number;
  end_year?: number | null;
  slcsp_annual?: Dec | null;
  premium_annual?: Dec | null;
  indexed?: boolean;
  part_d?: boolean;
}

export type HealthPhase = "working" | "before_65" | "age_65_plus";

/** One person's yearly health costs in one phase (today's dollars, indexed). Null/absent: not entered. */
export interface PhaseHealthCosts {
  premium_annual?: Dec | null;
  out_of_pocket_annual?: Dec | null;
}

export interface PersonHealthCosts {
  person: string;
  working?: PhaseHealthCosts;
  before_65?: PhaseHealthCosts;
  age_65_plus?: PhaseHealthCosts;
}

/** A sourced estimate a location profile offers for one phase (never applied silently). */
export interface HealthEstimate {
  phase: HealthPhase;
  premium?: Dec | null;
  out_of_pocket?: Dec | null;
  currency: string;
  source: string;
  as_of: string;
  note?: string | null;
}

export interface HealthPlan {
  coverage: CoveragePeriod[];
  /** Premiums and out-of-pocket by phase and person (schema 26). */
  costs?: PersonHealthCosts[];
  household_size?: number | null;
  prior_magi: Record<string, Dec>;
  near_cliff_margin: Dec;
}

export interface SourcedValue<T> {
  value: T | null;
  /** An https URL, or "Provided by …" for a value the user supplied. */
  source?: string | null;
  verified?: string | null;
  todo?: string | null;
  note?: string | null;
  /** Location profiles: an editable default estimate, and the check against an official page. */
  estimate?: boolean;
  cross_check?: string | null;
  cross_check_url?: string | null;
}

/** A location profile: user-editable data (step 9b). Nested tax settings are kept as JSON. */
export interface LocationProfile {
  id: string;
  name: string;
  country: string;
  region?: string | null;
  currency?: string;
  us_resident: boolean;
  fpl_area: string;
  medicaid_expansion: SourcedValue<boolean>;
  local_tax?: Record<string, unknown> | null;
  special_regime?: {
    name: string;
    rate: SourcedValue<Dec>;
    duration_years: SourcedValue<number>;
    start_year?: number | null;
    checklist: { key: string; label: string; ticked: boolean; source?: string | null }[];
    exempts_asset_taxes?: boolean;
    note?: string | null;
  } | null;
  asset_taxes?: Record<string, unknown>;
  health?: {
    kind: string;
    note?: string | null;
    estimates?: HealthEstimate[];
  } & Record<string, unknown>;
  living_cost?: { multiplier: Dec; extra_annual: Dec; note?: string | null };
  inheritance?: Record<string, unknown> | null;
  /** Form 2555 housing: the row of the IRS notice's limits table for this place. */
  feie_housing_location?: string | null;
  notes?: string | null;
}

export type FeieTest = "auto" | "bona_fide_residence" | "physical_presence";

/** One person's Form 2555 election for a timeline segment abroad (schema 10). */
export interface FeieClaim {
  claim_feie: boolean;
  test?: FeieTest;
  claim_housing_exclusion?: boolean;
  arrival_date?: string | null;
  departure_date?: string | null;
  physical_presence_full_days?: number | null;
  /** Local currency a year, start-year amount, indexed. */
  housing_expenses?: Dec;
}

export interface LocationSegment {
  location_id: string;
  start_year: number;
  feie?: Partial<Record<"taxpayer" | "spouse", FeieClaim>>;
  /** SOFA status: no German local health premiums or local income tax for the segment's years. */
  sofa_exemption?: boolean;
}

export interface FeieLine {
  owner: string;
  test: string;
  eligible: boolean;
  qualifying_days: number;
  days_in_year: number;
  foreign_earned_income: Dec;
  limit: Dec;
  exclusion: Dec;
  housing_exclusion: Dec;
  housing_deduction: Dec;
  total_exclusion: Dec;
  ira_compensation_excluded: Dec;
  warning: string | null;
  lines: Record<string, Dec>;
}

export interface FeieYear {
  people: FeieLine[];
  excluded: Dec;
  housing_deduction: Dec;
  stacking_effect: Dec;
  federal_tax: Dec;
  federal_tax_without: Dec;
  foreign_tax_credit: Dec;
  foreign_tax_credit_without: Dec;
  tax_saved: Dec;
  notes: string[];
}

export type MortgagePolicy = "keep" | "accelerate" | "payoff";

export interface MortgagePlan {
  balance: Dec;
  annual_rate: Dec;
  monthly_payment: Dec;
  remaining_months: number;
  escrow_annual?: Dec;
  escrow_property_tax?: Dec;
  escrow_indexed?: boolean;
  deductible?: boolean;
  policy: MortgagePolicy;
  extra_monthly?: Dec;
  payoff_year?: number | null;
  payoff_account_id?: string | null;
}

export interface HomePlan {
  value: Dec;
  location_id: string;
  growth?: Dec | null;
  sold_year?: number | null;
  /** Assessed / market value (schema 18): the home's tax base is value x ratio. Default 1. */
  assessed_ratio?: Dec;
  /** Sale in `sold_year` (schema 19). Cost basis in today's $ (null: the start value). */
  purchase_basis?: Dec | null;
  /** Agent and closing costs as a share of the price (0 to 0.2). Default 0.06. */
  selling_cost_pct?: Dec;
  /** Taxable or cash account that receives the net proceeds (null: the proceeds are spent). */
  sale_proceeds_to?: string | null;
  /** Share of the net proceeds reinvested when an account is chosen (0 to 1, default 1). */
  sale_reinvest_pct?: Dec;
  /** IRC 121 exclusion applies when this is the primary residence. Default true. */
  primary_residence?: boolean;
}

/** A property besides the home, taxed at its own location's property-tax rate (schema 13). */
export interface PropertyPlan {
  id: string;
  label: string;
  location_id: string;
  value: Dec;
  growth?: Dec | null;
  sold_year?: number | null;
  rented?: boolean;
  /** Assessed / market value (schema 18). Default 1. The estate always uses market value. */
  assessed_ratio?: Dec;
  /** Sale in `sold_year` (schema 19), as on the home (no IRC 121 exclusion on a property). */
  purchase_basis?: Dec | null;
  selling_cost_pct?: Dec;
  sale_proceeds_to?: string | null;
  sale_reinvest_pct?: Dec;
  /** Rental while `rented` and not sold (schema 19). Rent 0: no rental income, as before. */
  monthly_rent?: Dec;
  /** Rent growth a year (null: inflation). */
  rent_growth?: Dec | null;
  vacancy_pct?: Dec;
  rental_expenses_annual?: Dec;
  depreciate?: boolean;
  /** Building share to depreciate over 27.5 years (null: 80% of the purchase basis or value). */
  depreciable_basis?: Dec | null;
}

/** The box an empty value needs: a yes/no, a share (entered as a percent), an amount in the
 * place's currency, a plain or whole number; "other" is a table (edited in the library). */
export type ValueKind = "yes_no" | "rate" | "amount" | "number" | "whole" | "other";

export interface LocationEntry {
  profile: LocationProfile;
  builtin: boolean;
  /** `path` is for the JSON editor; the screen shows `label`. */
  unverified: { path: string; label: string; todo: string; kind?: ValueKind }[];
  assumptions: string[];
  updated_at: string | null;
  /** Values that run but an official source disagrees with (TODO(verify) on a set value). */
  disputed?: { path: string; label: string; todo: string; kind?: ValueKind }[];
}

/** A one-time spending item (engine OneOffSpending): nominal dollars of `year`, or start-year
 * dollars when `todays_dollars` (absent on items saved earlier: nominal); label may be "". */
export interface OneOffSpending {
  year: number;
  amount: Dec;
  label: string;
  todays_dollars?: boolean;
}

export interface Scenario {
  name: string;
  start_year: number;
  end_year: number | null;
  filing_status: string;
  taxpayer: PersonPlan;
  spouse: PersonPlan | null;
  accounts: AccountPlan[];
  spending: {
    annual: Dec;
    indexed: boolean;
    /** Absent on some older saved plans: treated as no items. */
    one_off?: OneOffSpending[];
    /** Household medical expenses in start-year dollars; HSAs pay first. Absent on older plans: 0. */
    medical_annual?: Dec;
    strategy?: Partial<SpendingStrategy>;
  };
  assumptions: {
    inflation: Dec;
    /** Yearly growth of entered health costs (absent or null: general inflation, as on older saved plans). */
    health_inflation?: Dec | null;
    returns: Record<string, Dec>;
    fx?: Record<string, Dec>;
  };
  health?: HealthPlan;
  location?: LocationProfile | null;
  law?: { aca_subsidy_cliff?: boolean | null; aca_cost_sharing?: boolean | null };
  strategy?: StrategyPlan;
  locations?: LocationProfile[];
  location_timeline?: LocationSegment[];
  mortgage?: MortgagePlan | null;
  home?: HomePlan | null;
  properties?: PropertyPlan[];
  /** Schema 14: US state whose income tax runs while living abroad (a `us_resident` profile). */
  domicile_state_id?: string | null;
  /** Schema 15: no Social Security of any kind is paid; the entered PIAs and claim ages are kept. */
  never_claim_social_security?: boolean;
  /** Schema 16: claim at 62 (saved claim ages kept) and invest the net benefit in its own account. */
  ss_claim_early_reinvest?: boolean;
  /** Schema 17: asset mix of that account (null: the mix of the plan's first brokerage account). */
  ss_reinvest_asset_mix?: Record<string, Dec> | null;
  /** Schema 22: deposit a non-working year's surplus in `reinvest_surplus_to` (off: it is spent). */
  reinvest_surplus?: boolean;
  /** A taxable or cash account of the plan. */
  reinvest_surplus_to?: string | null;
  comparison?: ComparisonWeights;
  estate?: EstatePlan;
  market?: Partial<MarketSettings>;
  /** Step 12b: household allocation (glide path, asset location) and recommendation settings. */
  allocation?: {
    stock_share: Dec;
    retirement_stock_share?: Dec | null;
    placement?: "uniform" | "tax_efficient";
    retirement_year?: number | null;
  } | null;
  recommendation?: RecommendationSettings;
}

// --- Step 11: heirs and inheritance ---------------------------------------------------------------

export type Relationship = "child" | "grandchild" | "parent" | "sibling" | "niece_nephew" | "other";
export const RELATIONSHIPS: Relationship[] = [
  "child",
  "grandchild",
  "parent",
  "sibling",
  "niece_nephew",
  "other",
];
export type HeirPolicy = "even" | "back_loaded" | "tax_minimizing";

export interface Heir {
  id: string;
  name: string;
  relationship: Relationship;
  birth_date: string;
  income: Dec; // other taxable income, today's dollars
  filing_status: "single" | "mfj" | "hoh";
  disabled_or_chronically_ill?: boolean;
}

export interface BeneficiaryShare {
  beneficiary: string; // "spouse" or an heir id
  share: Dec;
}

export interface Designation {
  account_id: string;
  primary: BeneficiaryShare[];
  contingent?: BeneficiaryShare[];
}

export interface EstatePlan {
  heirs: Heir[];
  designations: Designation[];
  heir_policy: HeirPolicy;
  spouse_election: "treat_as_own" | "inherited_ira";
  survivor_dependent_child?: boolean;
  survivor_spending_share?: Dec;
  pension_survivor_share?: Dec;
  portability?: boolean;
  adjusted_taxable_gifts?: Dec;
}

export const DEFAULT_ESTATE: EstatePlan = {
  heirs: [],
  designations: [],
  heir_policy: "tax_minimizing",
  spouse_election: "treat_as_own",
  survivor_dependent_child: false,
  survivor_spending_share: "1",
  pension_survivor_share: "0",
  portability: true,
  adjusted_taxable_gifts: "0",
};

export interface InheritedScheduleYear {
  year: number;
  heir_age: number;
  start_balance: Dec;
  required: Dec;
  distribution: Dec;
  taxable: Dec;
  heir_tax: Dec;
  after_tax: Dec;
  marginal_rate: Dec;
  divisor: Dec | null;
}

export interface InheritedAccount {
  account_id: string;
  account_name: string;
  kind: string;
  heir_id: string;
  share: Dec;
  value: Dec;
  rule: string;
  rule_text: string;
  policy: string;
  growth_rate: Dec;
  income_tax: Dec;
  income_tax_nominal: Dec;
  after_tax: Dec;
  basis_step_up: Dec;
  schedule: InheritedScheduleYear[];
  candidates: Record<string, Dec>;
}

export interface HeirResult {
  heir_id: string;
  name: string;
  relationship: string;
  received: Dec;
  debts: Dec;
  estate_tax: Dec;
  inheritance_tax: Dec;
  income_tax: Dec;
  net: Dec;
  accounts: InheritedAccount[];
}

export interface DeathEvent {
  year: number;
  decedents: string[];
  survivor: string | null;
  location_id: string | null;
  location_name: string;
  gross_estate: Dec;
  debts: Dec;
  to_spouse: Dec;
  to_heirs: Dec;
  estate_taxes: Record<
    string,
    { taxable_estate: Dec; tax: Dec; unused_exclusion: Dec; trace: TraceEntry }
  >;
  estate_tax: Dec;
  inheritance_tax: Dec;
  inheritance_tax_to_spouse: Dec;
  local_lines: {
    heir_id: string;
    relationship: string;
    tax_class: string | null;
    received_local: Dec;
    exemption_local: Dec;
    taxable_local: Dec;
    rate: Dec | null;
    tax_local: Dec;
    tax: Dec;
  }[];
  heirs: HeirResult[];
  blocked: string[];
  notes: string[];
  trace: TraceEntry[];
}

export interface InheritanceResult {
  events: DeathEvent[];
  gross_estate: Dec;
  debts: Dec;
  estate_tax: Dec;
  inheritance_tax: Dec;
  heirs_income_tax: Dec;
  tax_on_heirs: Dec;
  net_to_heirs: Dec;
  net_to_heirs_real: Dec;
  by_heir: Record<string, Dec>;
  policy: HeirPolicy;
  method: string;
  blocked: string[];
  notes: string[];
}

export type WithdrawalKind =
  "baseline" | "proportional" | "pretax_first" | "bracket_fill" | "tax_minimizing" | "cap_fill";
export type BracketCeiling =
  | "deduction"
  | "bracket_10"
  | "bracket_12"
  | "bracket_22"
  | "bracket_24"
  | "bracket_32"
  | "bracket_35";
export type ConversionKind =
  "none" | "fixed" | "fill_to_bracket" | "fill_to_threshold" | "schedule";
export type FillLevel = BracketCeiling | "max";
export type Threshold = "irmaa_tier_1" | "irmaa_tier_2" | "aca_cliff" | "aca_target" | "medicaid";

/** A withdrawal policy and its settings (`cap_fill` keeps ACA MAGI under `magi_cap_fpl_pct`). */
export interface WithdrawalPlan {
  kind: WithdrawalKind;
  ceiling?: BracketCeiling;
  fill_beyond_need?: boolean;
  magi_cap_fpl_pct?: number | null; // % of the poverty line, 100-800
  magi_buffer_usd?: number; // safety margin under the cap
}

export interface StrategyPlan {
  withdrawal: WithdrawalPlan;
  roth_conversion: {
    kind: ConversionKind;
    amount?: Dec;
    ceiling?: BracketCeiling;
    threshold?: Threshold;
    aca_target_fpl_pct?: number;
    /** Who pays the conversion's tax in a working year (default withdrawals). */
    tax_paid_from?: "withdrawals" | "leftover";
    fallback_ceiling?: BracketCeiling | null;
    start_year?: number | null;
    end_year?: number | null;
    schedule?: Record<string, Dec>; // year -> nominal dollars (kind "schedule")
    fill?: Record<string, FillLevel>;
    limits?: ConversionLimits;
  };
  ltcg_harvest: boolean;
  charitable_giving: Dec;
  use_qcd: boolean;
  terminal_tax_rate: Dec;
  /** Step 12b: a withdrawal policy per location profile id (its years only). */
  withdrawal_by_location?: Record<string, WithdrawalPlan>;
}

/** Constraints every year's Roth conversion must meet (step 10). */
export interface ConversionLimits {
  bracket?: BracketCeiling | null;
  irmaa_tier?: number | null;
  aca_cliff?: boolean;
  aca_fpl_pct?: number | null; // wins over aca_cliff
  aca_buffer_usd?: number;
  medicaid?: boolean;
  max_per_year?: Dec | null; // today's dollars, indexed
  tax_from_taxable?: boolean;
}

export interface ComparisonWeights {
  tax: Dec;
  cliff_costs: Dec;
  after_tax_value: Dec;
  ending_net_worth: Dec;
  shortfall_years: Dec;
  net_to_heirs?: Dec;
}

export const DEFAULT_WEIGHTS: ComparisonWeights = {
  tax: "1",
  cliff_costs: "1",
  after_tax_value: "1",
  ending_net_worth: "0",
  shortfall_years: "1",
  net_to_heirs: "0",
};

export const DEFAULT_STRATEGY: StrategyPlan = {
  withdrawal: { kind: "baseline", ceiling: "bracket_12", fill_beyond_need: false },
  roth_conversion: { kind: "none" },
  ltcg_harvest: false,
  charitable_giving: "0.00",
  use_qcd: false,
  terminal_tax_rate: "0.00",
};

export interface NearbyThreshold {
  key: string;
  label: string;
  measure: string;
  value: Dec;
  threshold: Dec;
  distance: Dec;
  rule: string;
}

export interface IncomeWaterfall {
  rmd: Dec;
  taxable_social_security: Dec;
  social_security: Dec;
  conversions: Dec;
  other_ordinary: Dec;
  preferential: Dec;
  total_income: Dec;
  adjustments: Dec;
  agi: Dec;
  standard_deduction: Dec;
  senior_deduction: Dec;
  tax_free_zone: Dec;
  zone_left: Dec;
  taxable_income: Dec;
  income_tax: Dec;
  rmd_alone_over_zone: Dec;
  explanation: string;
  thresholds: NearbyThreshold[];
  nearest: string | null;
}

export interface RmdOutlook {
  first_rmd_year: number | null;
  first_rmd_age: number | null;
  divisor_at_start: Dec | null;
  tax_free_zone_at_start: Dec | null;
  threshold_balance: Dec | null;
  threshold_balance_real: Dec | null;
  pretax_balance_now: Dec;
  pretax_at_first_rmd: Dec | null;
  threshold_year: number | null;
  years: {
    year: number;
    rmd: Dec;
    rmd_base: Dec;
    divisor: Dec | null;
    tax_free_zone: Dec;
    threshold_balance: Dec | null;
    over: boolean;
  }[];
  explanation: string;
  rules: Record<string, string>;
}

export interface TaxOutlook {
  first_retired_year: number | null;
  first_taxed_retired_year: number | null;
  permanent_tax_year: number | null;
  taxed_until: number | null;
  tax_free_years: number[];
  explanation: string;
}

export interface CandidateRun {
  label: string;
  strategy: StrategyPlan;
  score: Dec;
  lifetime_federal_tax: Dec;
  lifetime_cliff_costs: Dec;
  lifetime_aca_credit: Dec;
  ending_balance: Dec;
  after_tax_ending_balance: Dec;
  shortfall_years: number;
  trade_off: boolean;
}

export interface StrategySearch {
  objective: string;
  candidates: CandidateRun[];
  chosen: string;
  runner_up: string | null;
  score_gap: Dec | null;
  reason: string;
  search_space: string;
}

export interface AccountInfo {
  name: string;
  owner: string;
  kind: string;
  employer: string;
}

export interface Headroom {
  cliff: "aca" | "aca_silver" | "aca_target" | "medicaid" | "irmaa";
  label: string;
  magi: Dec;
  threshold: Dec | null;
  headroom: Dec | null;
  over_by: Dec | null;
  near: boolean;
  applies_to_year: number;
  target_fpl_pct?: number | null;
}

export interface CliffYear {
  magi: Record<string, Dec>;
  coverage: Record<string, string>;
  aca: {
    status: string;
    fpl_percent: number;
    applicable_figure: Dec;
    annual_contribution: Dec;
    benchmark: Dec;
    credit: Dec;
    cliff_loss: Dec;
    cliff_on: boolean;
  } | null;
  medicaid: {
    income_limit: Dec;
    people: { owner: string; status: string }[];
  } | null;
  irmaa: {
    lookback_year: number;
    lookback_magi: Dec | null;
    magi_source: "projection" | "prior_input" | "missing";
    tier: number;
    total_surcharge: Dec;
  } | null;
  aca_credit: Dec;
  aca_cliff_loss: Dec;
  irmaa_surcharge: Dec;
  cliff_cost: Dec;
  medicaid_eligible: string[];
  headroom: Headroom[];
  near: string[];
  trace: TraceEntry[];
}

export interface ThresholdLine {
  key: string;
  label: string;
  basis: "taxable_income" | "magi";
  amount: Dec;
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

export interface HealthPremiums {
  aca_gross: Dec;
  aca_credit: Dec;
  aca_net: Dec;
  medicare_part_b: Dec;
  irmaa: Dec;
  employer: Dec;
  extra: Dec;
  computed: Dec;
  total: Dec;
}

/** The year's costs (the engine's budget) from the row's own numbers (nominal dollars). */
export interface BudgetYear {
  living: Dec;
  one_off: Dec;
  inheritance_tax: Dec;
  health_premiums: Dec;
  out_of_pocket: Dec;
  housing: Dec;
  local_costs: Dec;
  spending_lines: Dec;
  income_taxes: Dec;
  total: Dec;
  /** Splits (major-costs S9): property + wealth tax + health care abroad = local_costs; escrow and
   * its property-tax part are inside housing. Null or absent: a result stored before S9. */
  property_tax?: Dec | null;
  wealth_tax?: Dec | null;
  health_abroad?: Dec | null;
  escrow?: Dec | null;
  escrow_property_tax?: Dec | null;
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
    rental_income: Dec;
    depreciation_recapture: Dec;
  };
  withdrawals: WithdrawalLine[];
  withdrawals_total: Dec;
  withdrawals_by_treatment: Record<string, Dec>;
  rmd_required: Dec;
  rmds: Record<string, Dec>;
  contributions: Dec;
  contributions_from_household: Dec;
  spending: Dec;
  /** Planned spending plus the leftover and surplus spent (older results: absent). */
  total_spending?: Dec;
  /** Working year: income left after tax, contributions and planned spending, spent. */
  leftover_spent?: Dec;
  /** Non-working year: surplus not reinvested, spent. */
  surplus_spent?: Dec;
  sale_proceeds_spent?: Dec;
  /** Deposits because of an explicit reinvest option, by source. */
  reinvested?: Dec;
  reinvested_by_source?: Record<string, Dec>;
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
  alternatives?: AlternativeYear | null;
  cliffs: CliffYear;
  thresholds: ThresholdLine[];
  conversions: Dec;
  conversion_ceiling: { metric: string; limit: Dec; label: string; rule: string } | null;
  harvested_gains: Dec;
  qcds: Dec;
  pretax_room: Dec | null;
  rmd_base: Dec;
  waterfall: IncomeWaterfall;
  location_id?: string | null;
  location_name?: string;
  currency?: string;
  usd_per_unit?: Dec;
  regime?: string | null;
  local_tax?: Dec;
  local_tax_local?: Dec;
  foreign_tax_credit?: Dec;
  us_tax?: Dec;
  asset_tax?: Dec;
  /** Costs left out because an input is blank (e.g. no Grundsteuermessbetrag): not zero. */
  unknown_costs?: string[];
  local_health_cost?: Dec;
  mortgage?: {
    interest: Dec;
    principal: Dec;
    payoff: Dec;
    end_balance: Dec;
  } | null;
  housing_cost?: Dec;
  itemized_deductions?: Dec | null;
  deduction_kind?: string;
  filing_status?: string | null;
  deceased?: string[];
  survivor_benefit?: Dec;
  inheritance_tax_paid?: Dec;
  base_spending?: Dec;
  spending_rule?: string;
  /** Health premiums by kind (computed ones are charged with the tax; entered ones are in spending). */
  health_premiums?: HealthPremiums;
  out_of_pocket?: Dec;
  /** Entries left blank for each person's phase this year, e.g. "taxpayer before_65 premium". */
  health_not_entered?: string[];
  one_off_spending?: Dec;
  living_spending?: Dec;
  budget?: BudgetYear | null;
  feie?: FeieYear | null;
  trace: TraceEntry[];
}

export type ProjectionSummary = ProjectionResult["summary"];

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
    lifetime_leftover_spent?: Dec;
    lifetime_surplus_spent?: Dec;
    lifetime_reinvested?: Dec;
    shortfall_years: number[];
    first_rmd_year: number | null;
    social_security_start: Record<string, number | null>;
    ending_balance: Dec;
    ending_balance_real: Dec;
    lifetime_aca_credit: Dec;
    lifetime_aca_cliff_loss: Dec;
    lifetime_irmaa_surcharge: Dec;
    lifetime_cliff_costs: Dec;
    near_cliff_years: number[];
    over_aca_cliff_years: number[];
    over_aca_target_years?: number[]; // over the strategy's own cap (empty: none, or no cap set)
    medicaid_years: number[];
    irmaa_years: number[];
    irmaa_missing_lookback_years: number[];
    strategy: string;
    lifetime_conversions: Dec;
    lifetime_harvested_gains: Dec;
    lifetime_qcds: Dec;
    lifetime_tax_and_cliff_cost: Dec;
    ending_pretax_balance: Dec;
    after_tax_ending_balance: Dec;
    score: Dec;
    lifetime_local_tax?: Dec;
    lifetime_foreign_tax_credit?: Dec;
    lifetime_us_tax?: Dec;
    lifetime_us_and_local_tax?: Dec;
    lifetime_asset_tax?: Dec;
    lifetime_local_health_cost?: Dec;
    lifetime_mortgage_interest?: Dec;
    lifetime_housing_cost?: Dec;
    lifetime_health_premiums?: Dec;
    lifetime_premiums_by_kind?: Record<string, Dec>;
    lifetime_out_of_pocket?: Dec;
    lifetime_budget?: BudgetYear | null;
    lifetime_budget_real?: BudgetYear | null;
    mortgage_paid_off_year?: number | null;
    mortgage_end_balance?: Dec;
    locations_used?: string[];
    deaths?: Record<string, number>;
    gross_estate?: Dec | null;
    net_to_heirs?: Dec | null;
    net_to_heirs_real?: Dec | null;
    tax_on_heirs?: Dec | null;
    lifetime_feie_exclusion?: Dec;
    feie_years?: number[];
  };
  account_info: Record<string, AccountInfo>;
  rmd_outlook: RmdOutlook;
  tax_outlook: TaxOutlook;
  strategy_search?: StrategySearch | null;
  inheritance?: InheritanceResult | null;
}

export interface LeverRow {
  lever: string;
  label: string;
  description: string;
  ran: boolean;
  not_applicable: string | null;
  score: Dec | null;
  savings: Dec | null;
  tax_change: Dec | null;
  cliff_change: Dec | null;
  lifetime_federal_tax: Dec | null;
  lifetime_cliff_costs: Dec | null;
  ending_balance: Dec | null;
  after_tax_ending_balance: Dec | null;
  shortfall_years: number | null;
  feasible: boolean;
  trade_off: boolean;
  mortgage_interest_change?: Dec | null;
  net_worth_change?: Dec | null;
  local_tax_change?: Dec | null;
  net_to_heirs?: Dec | null;
  net_to_heirs_change?: Dec | null;
  tax_on_heirs_change?: Dec | null;
  /** Lifetime budget lines, nominal (S9). */
  lifetime_budget?: BudgetYear | null;
  lifetime_us_and_local_tax?: Dec | null;
}

export interface TimelineRow {
  label: string;
  timeline: LocationSegment[];
  ran: boolean;
  blocked: string | null;
  blocked_paths: string[];
  lifetime_us_tax: Dec | null;
  lifetime_local_tax: Dec | null;
  lifetime_foreign_tax_credit: Dec | null;
  lifetime_us_and_local_tax: Dec | null;
  lifetime_local_health_cost: Dec | null;
  lifetime_asset_tax: Dec | null;
  lifetime_spending: Dec | null;
  lifetime_aca_credit: Dec | null;
  lifetime_irmaa_surcharge: Dec | null;
  ending_balance: Dec | null;
  ending_balance_real: Dec | null;
  after_tax_ending_balance: Dec | null;
  shortfall_years: number | null;
  score: Dec | null;
  /** Lifetime budget lines, nominal (S9). */
  lifetime_budget?: BudgetYear | null;
}

export interface TimelineComparison {
  rows: TimelineRow[];
  best: string | null;
  reason: string;
}

export interface LeverAnalysis {
  objective: string;
  baseline_label: string;
  baseline_score: Dec;
  baseline_federal_tax: Dec;
  baseline_cliff_costs: Dec;
  rows: LeverRow[];
  recommendation: {
    label: string;
    reason: string;
    runner_up: string | null;
    score_gap: Dec | null;
  } | null;
  reason: string;
  input_hash: string;
  /** The plan's lifetime budget lines, nominal (S9). */
  baseline_budget?: BudgetYear | null;
}

export interface ClaimingComparison {
  ranked_by: string;
  rows: {
    claim_ages: Record<string, number>;
    score: Dec;
    lifetime_federal_tax: Dec;
    lifetime_cliff_costs: Dec;
    lifetime_social_security: Dec;
    ending_balance: Dec;
    after_tax_ending_balance: Dec;
    after_tax_ending_real: Dec;
    shortfall_years: number;
  }[];
  best: Record<string, number> | null;
  current: Record<string, number>;
  reason: string;
}

/** The ACA numbers for one compared strategy (Decimals as strings). */
export interface AcaMetrics {
  lifetime_aca_credit: Dec;
  lifetime_aca_cliff_loss: Dec;
  over_aca_cliff_years: number[];
  over_aca_target_years: number[];
  lifetime_tax: Dec;
  ending_balance: Dec;
  total_conversions: Dec;
  working_year_conversions: Dec;
  retired_year_conversions: Dec;
}

export interface CompareSide {
  strategy: StrategyPlan;
  summary: ProjectionSummary;
  chosen: string | null;
  aca?: AcaMetrics | null;
}

export interface StrategyComparison {
  a: CompareSide;
  b: CompareSide;
  score_difference: Dec;
  better: "a" | "b" | "same";
}

/** An API error with a readable message (validation paths or the blocked rule values). */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    /** The response's `detail` as sent (validation items, blocked rules), for `errors.ts`. */
    public detail?: unknown,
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
  if (typeof detail === "string") return detail;
  return `Request failed (${status})`;
}

async function parse<T>(res: Response): Promise<T> {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = (body as { detail?: unknown } | null)?.detail;
    throw new ApiError(describeError(res.status, body), res.status, detail);
  }
  return body as T;
}

// Run results the server answered from its cache (`X-Cache: hit`). Keyed by the parsed result
// object, so the result type and every caller stay as they were.
const cacheHits = new WeakSet<object>();

/** True when the server returned this run result from its cache without running the engine. */
export function wasCached(result: ProjectionResult | null | undefined): boolean {
  return result != null && cacheHits.has(result);
}

async function parseRun(res: Response): Promise<ProjectionResult> {
  const result = await parse<ProjectionResult>(res);
  if (res.headers.get("X-Cache") === "hit" && result !== null && typeof result === "object") {
    cacheHits.add(result);
  }
  return result;
}

export async function fetchSample(): Promise<Scenario> {
  return parse<Scenario>(await fetch("/api/projection/sample"));
}

export async function runProjection(scenario: Scenario): Promise<ProjectionResult> {
  return parseRun(
    await fetch("/api/projection/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scenario),
    }),
  );
}

// --- Plans and versions (persistence) -------------------------------------------------------------

export interface VersionInfo {
  number: number;
  label: string;
  note: string;
  schema_version: number;
  created_at: string;
}

export interface VersionDetail extends VersionInfo {
  plan_id: number;
  scenario: Scenario;
}

export interface Draft {
  scenario: Scenario;
  base_version: number | null;
  updated_at: string;
  /** Draft revision; send it back as `If-Match` with the next save. */
  rev?: number;
}

export interface PlanSummary {
  id: number;
  name: string;
  notes: string;
  archived: boolean;
  created_at: string;
  updated_at: string;
  version_count: number;
  latest_version: number | null;
  has_draft: boolean;
  /** Set on a duplicated plan; `name` is the source's current name (null once it is deleted). */
  copied_from?: CopiedFrom | null;
}

export interface CopiedFrom {
  plan_id: number;
  version: number;
  name?: string | null;
}

export interface PlanDetail extends PlanSummary {
  /** Revision of the draft (bumped by every draft write, including chat edits and undo). */
  draft_rev?: number;
  versions: VersionInfo[];
  draft: Draft | null;
}

export interface FieldChange {
  path: string;
  kind: "added" | "removed" | "changed";
  a: unknown;
  b: unknown;
}

export interface Headline {
  lifetime_federal_tax: Dec;
  lifetime_additional_tax: Dec;
  lifetime_leftover_spent?: Dec;
  lifetime_surplus_spent?: Dec;
  lifetime_reinvested?: Dec;
  lifetime_cliff_costs: Dec;
  lifetime_aca_cliff_loss: Dec;
  lifetime_irmaa_surcharge: Dec;
  lifetime_aca_credit: Dec;
  near_cliff_years: number;
  ending_balance: Dec;
  ending_balance_real: Dec;
  end_year: number;
  first_shortfall_year: number | null;
  shortfall_years: number;
  net_to_heirs?: Dec | null;
  tax_on_heirs?: Dec | null;
}

export interface HeadlineOrError {
  headline: Headline | null;
  error: string | null;
}

export interface VersionDiff {
  a: VersionInfo;
  b: VersionInfo;
  changes: FieldChange[];
  results: { a: HeadlineOrError; b: HeadlineOrError } | null;
}

function send(method: string, body?: unknown): RequestInit {
  if (body === undefined) return { method };
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function listPlans(includeArchived = false): Promise<PlanSummary[]> {
  const q = includeArchived ? "?include_archived=true" : "";
  return parse<PlanSummary[]>(await fetch(`/api/plans${q}`));
}

export async function createPlan(
  name: string,
  scenario: Scenario,
  extra: { note?: string; copied_from?: { plan_id: number; version: number } } = {},
): Promise<PlanDetail> {
  return parse<PlanDetail>(await fetch("/api/plans", send("POST", { name, scenario, ...extra })));
}

export async function getPlan(id: number): Promise<PlanDetail> {
  return parse<PlanDetail>(await fetch(`/api/plans/${id}`));
}

export async function updatePlan(
  id: number,
  changes: { name?: string; notes?: string; archived?: boolean },
): Promise<PlanDetail> {
  return parse<PlanDetail>(await fetch(`/api/plans/${id}`, send("PATCH", changes)));
}

export async function deletePlan(id: number): Promise<void> {
  const res = await fetch(`/api/plans/${id}`, send("DELETE"));
  if (!res.ok) throw new ApiError(`Delete failed (${res.status})`, res.status);
}

export async function getVersion(id: number, n: number): Promise<VersionDetail> {
  return parse<VersionDetail>(await fetch(`/api/plans/${id}/versions/${n}`));
}

export async function saveVersion(
  id: number,
  scenario: Scenario,
  note: string,
): Promise<VersionDetail> {
  return parse<VersionDetail>(
    await fetch(`/api/plans/${id}/versions`, send("POST", { scenario, note })),
  );
}

/** Change a saved version's note or label (the inputs of a version never change). */
export async function updateVersion(
  id: number,
  n: number,
  changes: { note?: string; label?: string },
): Promise<VersionDetail> {
  return parse<VersionDetail>(
    await fetch(`/api/plans/${id}/versions/${n}`, send("PATCH", changes)),
  );
}

export async function restoreVersion(id: number, n: number): Promise<VersionDetail> {
  return parse<VersionDetail>(await fetch(`/api/plans/${id}/versions/${n}/restore`, send("POST")));
}

export async function runVersion(id: number, n: number): Promise<ProjectionResult> {
  return parseRun(await fetch(`/api/plans/${id}/versions/${n}/run`, send("POST")));
}

export async function diffVersions(id: number, a: number, b: number): Promise<VersionDiff> {
  return parse<VersionDiff>(await fetch(`/api/plans/${id}/diff?a=${a}&b=${b}&results=true`));
}

/** The draft moved on (a chat edit, undo or another tab) since this editor last read it. */
export class DraftConflict extends ApiError {
  constructor(public plan: PlanDetail) {
    super("The draft changed on the server", 409);
  }
}

export async function saveDraft(
  id: number,
  scenario: Scenario,
  baseVersion: number | null,
  rev?: number,
): Promise<PlanDetail> {
  const body = { scenario, base_version: baseVersion };
  const init = send("PUT", body);
  if (rev !== undefined) init.headers = { ...init.headers, "If-Match": String(rev) };
  const res = await fetch(`/api/plans/${id}/draft`, init);
  if (res.status === 409) {
    const detail = (
      (await res
        .clone()
        .json()
        .catch(() => null)) as { detail?: unknown } | null
    )?.detail;
    if (detail && typeof detail === "object" && "plan" in detail) {
      throw new DraftConflict((detail as { plan: PlanDetail }).plan);
    }
  }
  return parse<PlanDetail>(res);
}

export interface UndoResult {
  change: { rev: number; source: "ui" | "chat"; summary: string };
  plan: PlanDetail;
}

/** Undo the newest draft change (a chat edit, an autosave or an earlier undo). */
export async function undoPlan(id: number): Promise<UndoResult> {
  return parse<UndoResult>(await fetch(`/api/plans/${id}/undo`, send("POST")));
}

/** The unfinished guided new plan, kept on the server (UX I-S6, owner decision D2). */
export interface WizardDraft {
  scenario: Scenario;
  step: number;
  created_at: string;
  updated_at: string;
}

export async function getWizardDraft(): Promise<WizardDraft | null> {
  return parse<WizardDraft | null>(await fetch("/api/wizard-draft"));
}

/** `basedOn` is the `updated_at` of the copy this write continues (null: none seen). The server
 * answers 409 when its copy is a different one, so a stale tab cannot replace newer progress. */
export async function putWizardDraft(
  scenario: Scenario,
  step: number,
  basedOn: string | null,
): Promise<WizardDraft> {
  return parse<WizardDraft>(
    await fetch("/api/wizard-draft", send("PUT", { scenario, step, based_on: basedOn })),
  );
}

export async function deleteWizardDraft(): Promise<void> {
  const res = await fetch("/api/wizard-draft", send("DELETE"));
  if (!res.ok) throw new ApiError(`Delete failed (${res.status})`, res.status);
}

export async function discardDraft(id: number): Promise<PlanDetail> {
  return parse<PlanDetail>(await fetch(`/api/plans/${id}/draft`, send("DELETE")));
}

export async function importPlan(fileText: string): Promise<PlanDetail> {
  let data: unknown;
  try {
    data = JSON.parse(fileText);
  } catch {
    throw new ApiError("That file is not valid JSON.", 400);
  }
  return parse<PlanDetail>(await fetch("/api/plans/import", send("POST", data)));
}

export const planExportUrl = (id: number) => `/api/plans/${id}/export`;
export const versionExportUrl = (id: number, n: number) => `/api/plans/${id}/versions/${n}/export`;

// --- Strategies, lever analysis, Social Security claiming ----------------------------------------

/** A one-click strategy from the catalog; `law` holds scenario law flags it needs turned on. */
export interface StrategyPreset {
  key: string;
  label: string;
  description: string;
  strategy: StrategyPlan;
  law: Record<string, boolean>;
}

export interface StrategyCatalog {
  presets: StrategyPreset[];
}

export async function getStrategyCatalog(): Promise<StrategyCatalog> {
  return parse<StrategyCatalog>(await fetch("/api/strategies"));
}

/** The scenario with a preset applied: its strategy, and its law flags merged into `law`. */
export function applyPreset(s: Scenario, p: StrategyPreset): Scenario {
  return {
    ...s,
    strategy: p.strategy,
    law: Object.keys(p.law).length > 0 ? { ...s.law, ...p.law } : s.law,
  };
}

export async function compareStrategies(
  scenario: Scenario,
  a: StrategyPlan,
  b: StrategyPlan,
  lawA?: Scenario["law"],
  lawB?: Scenario["law"],
): Promise<StrategyComparison> {
  const body = {
    scenario,
    a,
    b,
    ...(lawA ? { law_a: lawA } : {}),
    ...(lawB ? { law_b: lawB } : {}),
  };
  return parse<StrategyComparison>(await fetch("/api/strategies/compare", send("POST", body)));
}

/** Lever analysis of unsaved inputs (nothing stored). */
export async function runLevers(scenario: Scenario): Promise<LeverAnalysis> {
  return parse<LeverAnalysis>(await fetch("/api/strategies/levers", send("POST", { scenario })));
}

/** Lever analysis of a saved version, stored on the server with its input snapshot. */
export async function storeLevers(id: number, n: number): Promise<LeverAnalysis> {
  return parse<LeverAnalysis>(await fetch(`/api/plans/${id}/versions/${n}/levers`, send("POST")));
}

export async function runClaiming(scenario: Scenario): Promise<ClaimingComparison> {
  return parse<ClaimingComparison>(
    await fetch("/api/strategies/social-security", send("POST", { scenario })),
  );
}

export interface BalanceAt {
  age: number;
  nominal: Dec | null; // null: the plan ends before this age
  real: Dec | null;
  /** Of which the reinvested Social Security account (0 on the baseline side). */
  reinvested?: Dec | null;
  reinvested_real?: Dec | null;
}

export interface EarlyClaimSide {
  label: string;
  balances: BalanceAt[]; // at 75, 85 and 95
  lifetime_federal_tax: Dec;
  shortfall_years: number[];
  ending_balance: Dec;
}

export interface EarlyClaimYear {
  year: number;
  age: number;
  baseline: Dec;
  early: Dec;
  difference: Dec;
  baseline_real: Dec;
  early_real: Dec;
  difference_real: Dec;
  early_reinvested?: Dec;
  early_reinvested_real?: Dec;
}

export interface EarlyClaimComparison {
  baseline: EarlyClaimSide;
  early: EarlyClaimSide;
  years: EarlyClaimYear[];
  breakeven_age: number | null;
  overtaken_age: number | null;
  note: string;
}

export async function runEarlyClaimCompare(scenario: Scenario): Promise<EarlyClaimComparison> {
  return parse<EarlyClaimComparison>(
    await fetch("/api/strategies/early-claim-compare", send("POST", { scenario })),
  );
}

/** The early-claim comparison of a saved version, stored on the server with its input snapshot. */
export async function storeEarlyClaim(id: number, n: number): Promise<EarlyClaimComparison> {
  return parse<EarlyClaimComparison>(
    await fetch(`/api/plans/${id}/versions/${n}/early-claim`, send("POST")),
  );
}

export async function storeClaiming(id: number, n: number): Promise<ClaimingComparison> {
  return parse<ClaimingComparison>(
    await fetch(`/api/plans/${id}/versions/${n}/social-security`, send("POST")),
  );
}

// --- Locations (step 9b) -------------------------------------------------------------------------

export async function listLocations(): Promise<LocationEntry[]> {
  return parse<LocationEntry[]>(await fetch("/api/locations"));
}

export async function createLocation(profile: LocationProfile): Promise<LocationEntry> {
  return parse<LocationEntry>(await fetch("/api/locations", send("POST", profile)));
}

export async function updateLocation(profile: LocationProfile): Promise<LocationEntry> {
  return parse<LocationEntry>(
    await fetch(`/api/locations/${encodeURIComponent(profile.id)}`, send("PUT", profile)),
  );
}

/** Check a plan's copy of a place (its empty and disputed values, labelled); nothing is saved. */
export async function inspectLocation(profile: LocationProfile): Promise<LocationEntry> {
  return parse<LocationEntry>(await fetch("/api/locations/inspect", send("POST", profile)));
}

export async function deleteLocation(id: string): Promise<void> {
  const r = await fetch(`/api/locations/${encodeURIComponent(id)}`, send("DELETE"));
  if (!r.ok) await parse<unknown>(r);
}

export type PlaceLevel = "country" | "state" | "city";

export interface PlaceRequest {
  place: string;
  country: string;
  region?: string;
  currency?: string;
  level: PlaceLevel;
}

export interface AiKit {
  schema: Record<string, unknown>;
  example: Record<string, unknown>;
  prompt: string;
}

export interface CheckReport {
  ok: boolean;
  profile: LocationProfile | null;
  /** `message` starts with `label`; `path` is for the JSON editor only. */
  repairs: { path: string; label: string; message: string }[];
  unresolved: { path: string; label: string; affects: string; kind: string }[];
  errors: { path: string; label: string; message: string }[];
}

/** The schema, a worked example and the prompt to paste into an AI chat for a new place. */
export async function fetchAiKit(req: PlaceRequest): Promise<AiKit> {
  const q = new URLSearchParams({ place: req.place, country: req.country, level: req.level });
  if (req.region) q.set("region", req.region);
  if (req.currency) q.set("currency", req.currency);
  return parse<AiKit>(await fetch(`/api/locations/ai-kit?${q.toString()}`));
}

/** Check and repair a pasted AI reply; nothing is saved. */
export async function checkLocationReply(text: string): Promise<CheckReport> {
  return parse<CheckReport>(await fetch("/api/locations/check", send("POST", { text })));
}

export interface TimelineCandidate {
  label: string;
  timeline: LocationSegment[];
}

/** Compare location timelines on unsaved inputs (null: the plan's own and each profile alone). */
export async function compareTimelines(
  scenario: Scenario,
  candidates: TimelineCandidate[] | null = null,
): Promise<TimelineComparison> {
  return parse<TimelineComparison>(
    await fetch("/api/strategies/timelines", send("POST", { scenario, candidates })),
  );
}

// --- Optimizer, scenario comparison, Social Security cumulative (step 10) ------------------------

export interface OptimizerRequest {
  limits: ConversionLimits;
  start_year?: number | null;
  end_year?: number | null;
  ending_value_weight: Dec;
  /** Step 11: what the weight values: the after-tax ending balance or net to heirs. */
  value_measure?: "after_tax_ending_balance" | "net_to_heirs";
  levels?: FillLevel[];
  optimize_claiming: boolean;
  claim_ages?: number[];
  optimize_withdrawal: boolean;
  max_evaluations: number;
  max_passes: number;
}

export interface OptimizerBreach {
  year: number;
  constraint: string;
  label: string;
  value: Dec;
  limit: Dec;
  conversion: Dec;
  unavoidable: boolean;
}

export interface OptimizerCandidate {
  label: string;
  source: string;
  objective: Dec;
  score: Dec;
  lifetime_federal_tax: Dec;
  lifetime_cliff_costs: Dec;
  lifetime_conversions: Dec;
  after_tax_ending_balance: Dec;
  shortfall_years: number;
  feasible: boolean;
  infeasible_reason: string | null;
  claim_ages: Record<string, number> | null;
}

export interface ScheduleYear {
  year: number;
  action: string;
  conversion: Dec;
  conversion_real: Dec;
  deflator: Dec;
  before: Dec;
  ordinary_taxable_income: Dec;
  taxable_income: Dec;
  irmaa_magi: Dec;
  aca_magi: Dec;
  federal_tax: Dec;
  marginal_rate: Dec;
  limits: Record<string, Dec>;
  trace: TraceEntry[];
}

export interface OptimizerResult {
  objective: string;
  algorithm: string;
  search_space: string;
  limits_text: string;
  years: number[];
  schedule: ScheduleYear[];
  strategy: StrategyPlan;
  claim_ages: Record<string, number> | null;
  before: ProjectionSummary;
  after: ProjectionSummary;
  before_objective: Dec;
  after_objective: Dec;
  no_conversions: OptimizerCandidate;
  best_lever: OptimizerCandidate | null;
  candidates: OptimizerCandidate[];
  evaluations: number;
  truncated: boolean;
  truncated_reason: string | null;
  breaches: OptimizerBreach[];
  verified: boolean;
  trade_off: boolean;
  reason: string;
  runner_up: string | null;
  score_gap: Dec | null;
  input_hash: string;
}

export interface OptimizerJob {
  id: number;
  plan_id: number;
  version: number;
  status: "queued" | "running" | "done" | "failed";
  evaluations: number;
  max_evaluations: number;
  best_objective: Dec | null;
  created_at: string;
  finished_at: string | null;
  error: string | null;
  applied_version: number | null;
  request: OptimizerRequest;
  result: OptimizerResult | null;
}

export async function startOptimizer(
  id: number,
  n: number,
  request: OptimizerRequest,
): Promise<OptimizerJob> {
  return parse<OptimizerJob>(
    await fetch(`/api/plans/${id}/versions/${n}/optimize`, send("POST", request)),
  );
}

export async function getOptimizerJob(jobId: number): Promise<OptimizerJob> {
  return parse<OptimizerJob>(await fetch(`/api/optimizer/jobs/${jobId}`));
}

/** Save the optimized schedule as a new version of the plan (the old one is untouched). */
export async function applyOptimizerJob(jobId: number, label = ""): Promise<VersionDetail> {
  return parse<VersionDetail>(
    await fetch(`/api/optimizer/jobs/${jobId}/apply`, send("POST", { label })),
  );
}

export interface CompareItem {
  plan_id: number;
  version: number;
  /** Re-run the version with every FEIE box unchecked. */
  without_feie?: boolean;
}

export interface FeieCompareYear {
  year: number;
  excluded: (Dec | null)[];
  federal_tax: (Dec | null)[];
  foreign_tax_credit: (Dec | null)[];
  local_tax: (Dec | null)[];
  us_and_local_tax: (Dec | null)[];
}

export interface MetricRow {
  key: string;
  label: string;
  unit: "usd" | "count" | "year" | "share";
  better: "lower" | "higher" | null;
  values: (Dec | null)[];
  winners: number[];
  weight_key: keyof ComparisonWeights | null;
}

export interface VersionComparison {
  items: {
    plan_id: number;
    version: number;
    plan_name: string;
    label: string;
    strategy: string;
    without_feie?: boolean;
    has_feie?: boolean;
  }[];
  comparison: {
    columns: string[];
    metrics: MetricRow[];
    weights: ComparisonWeights;
    overall: Dec[];
    overall_winner: number | null;
    reason: string;
    method: string;
    feie_years?: FeieCompareYear[];
  };
}

export async function compareVersions(
  items: CompareItem[],
  weights: ComparisonWeights | null,
): Promise<VersionComparison> {
  return parse<VersionComparison>(await fetch("/api/compare", send("POST", { items, weights })));
}

export async function exportComparison(
  items: CompareItem[],
  weights: ComparisonWeights | null,
  format: "csv" | "json",
): Promise<Blob> {
  const res = await fetch(`/api/compare/export?format=${format}`, send("POST", { items, weights }));
  if (!res.ok) await parse<unknown>(res);
  return res.blob();
}

export interface CumulativeSeries {
  owner: string;
  name: string;
  claim_age: number;
  current: boolean;
  years: number[];
  cumulative: Dec[];
  cumulative_real: Dec[];
  breakeven_vs_62: number | null;
}

export interface CumulativeBenefits {
  series: CumulativeSeries[];
  note: string;
}

export async function fetchCumulativeSocialSecurity(
  scenario: Scenario,
): Promise<CumulativeBenefits> {
  return parse<CumulativeBenefits>(
    await fetch("/api/strategies/social-security/cumulative", send("POST", { scenario })),
  );
}

// --- Step 12: Monte Carlo, historical replay, stress tests, spending strategies --------------------

export type SpendingKind =
  | "fixed"
  | "fixed_real"
  | "constant_percent"
  | "buckets"
  | "guardrails"
  | "floor_ceiling"
  | "vpw"
  | "rmd"
  | "essentials";

export interface SpendingStrategy {
  kind: SpendingKind;
  start_year: number | null;
  rate: Dec;
  initial_amount: Dec | null;
  upper_guardrail: Dec;
  lower_guardrail: Dec;
  cut: Dec;
  raise_by: Dec;
  skip_inflation_after_loss: boolean;
  no_cut_final_years: number;
  floor: Dec | null;
  ceiling: Dec | null;
  stock_return: Dec;
  bond_return: Dec;
  final_age: number;
  stock_share: Dec | null;
  cash_years: Dec;
  bond_years: Dec;
  refill: "after_up_years" | "annual";
  essentials: Dec;
  discretionary: Dec;
  threshold: Dec;
  discretionary_cut: Dec;
}

export type MarketModel = "fixed" | "lognormal" | "bootstrap" | "historical" | "stress";

export interface MonteCarloParameters {
  mean: Record<string, Dec>;
  vol: Record<string, Dec>;
  correlation: Dec[][];
  source: string;
}

export interface MarketSettings {
  model: MarketModel;
  paths: number;
  seed: number;
  parameters: MonteCarloParameters | null;
  student_t_df: number | null;
  shock_probability: Dec;
  shock_return: Dec;
  bootstrap_block: number;
  history_first_year: number | null;
  history_last_year: number | null;
  replay_start_year: number | null;
  replay_wrap: boolean;
  stress: string[];
}

export interface SimulationRequest {
  market?: Partial<MarketSettings> | null;
  strategy?: Partial<SpendingStrategy> | null;
  compare_strategy?: Partial<SpendingStrategy> | null;
  paths?: number | null;
  seed?: number | null;
  stress?: boolean;
}

export interface Percentiles {
  p10: Dec;
  p25: Dec;
  p50: Dec;
  p75: Dec;
  p90: Dec;
}

export interface Band extends Percentiles {
  year: number;
}

export interface PathSummary {
  index: number;
  label: string;
  origin_year: number | null;
  success: boolean;
  first_shortfall_year: number | null;
  ending_balance_real: Dec;
  lowest_spending_real: Dec;
  net_to_heirs_real: Dec | null;
}

export interface StrategyRun {
  strategy: SpendingStrategy;
  description: string;
  paths: number;
  success_rate: Dec;
  balance_bands: Band[];
  spending_bands: Band[];
  short_by_year: { year: number; share: Dec }[];
  ending_balance: Percentiles;
  ending_histogram: { low: Dec; high: Dec; count: number }[];
  net_to_heirs: Percentiles | null;
  lifetime_federal_tax: Percentiles;
  stability: {
    share_of_paths_with_a_cut: Dec;
    mean_cut_years: Dec;
    deepest_cut: Dec;
    deepest_cut_p90: Dec;
    lowest_spending_real: Dec;
    lowest_spending_real_p10: Dec;
    yearly_change: Percentiles;
    explanation: string;
  };
  worst: PathSummary;
  path_summaries: PathSummary[];
  traced: { name: string; index: number; result: ProjectionResult }[];
}

export interface StressRow {
  name: string;
  label: string;
  description: string;
  success: boolean;
  first_shortfall_year: number | null;
  shortfall_years: number;
  ending_balance_real: Dec;
  lowest_spending_real: Dec;
  net_to_heirs_real: Dec | null;
}

export interface SimulationResult {
  model: MarketModel;
  market: MarketSettings;
  seed: number;
  paths_requested: number;
  paths_completed: number;
  truncated: boolean;
  dataset: string | null;
  parameters: MonteCarloParameters | null;
  start_year: number;
  end_year: number;
  main: StrategyRun;
  comparison: StrategyRun | null;
  paired: {
    a: string;
    b: string;
    both_succeed: number;
    only_a: number;
    only_b: number;
    neither: number;
    ending_balance_difference: Percentiles;
    lowest_spending_difference: Percentiles;
    explanation: string;
  } | null;
  stress: StressRow[];
  method: string;
  runtime_seconds: Dec | null;
}

export interface SimulationJob {
  id: number;
  plan_id: number;
  version: number;
  status: "queued" | "running" | "done" | "failed";
  model: string;
  seed: number;
  paths_done: number;
  paths_total: number;
  success_rate: Dec | null;
  created_at: string;
  finished_at: string | null;
  error: string | null;
  request: SimulationRequest;
  result: SimulationResult | null;
}

export interface SimulationDefaults {
  dataset: { name: string; source: string; first_year: number; last_year: number };
  parameters: MonteCarloParameters;
  stress: { name: string; label: string; description: string }[];
  spending_kinds: SpendingKind[];
  max_paths: number;
  max_seconds: number;
  workers: number;
}

export async function fetchSimulationDefaults(): Promise<SimulationDefaults> {
  return parse<SimulationDefaults>(await fetch("/api/simulation/defaults"));
}

export async function startSimulation(
  id: number,
  n: number,
  request: SimulationRequest,
): Promise<SimulationJob> {
  return parse<SimulationJob>(
    await fetch(`/api/plans/${id}/versions/${n}/simulate`, send("POST", request)),
  );
}

export async function getSimulationJob(jobId: number): Promise<SimulationJob> {
  return parse<SimulationJob>(await fetch(`/api/simulation/jobs/${jobId}`));
}

// --- Recommendations (step 12b) -------------------------------------------------------------------

export type WeightKey = "spending" | "success" | "stability" | "heirs" | "worst_case";
export type RecommendationWeights = Record<WeightKey, Dec>;

export interface RecommendationSettings {
  weights: RecommendationWeights;
  preset?: string | null;
  min_success_rate?: Dec | null;
  paths?: number;
}

export interface RecommendRequest {
  weights?: RecommendationWeights | null;
  min_success_rate?: Dec | null;
  paths?: number | null;
  seed?: number | null;
  passes?: number;
  max_candidates?: number;
}

export interface RecMetrics {
  spending: Dec;
  success: Dec;
  stability: Dec;
  heirs: Dec;
  worst_case: Dec;
  heirs_measure: string;
  paths: number;
  median_lifetime_federal_tax: Dec;
  median_ending_balance: Dec;
}

export interface RecCandidate {
  key: string;
  decision: string;
  label: string;
  value: unknown;
  order: number;
  as_entered: boolean;
  scenario_hash: string;
  paths_hash: string;
  metrics: RecMetrics;
  normalised: Record<WeightKey, Dec>;
  contributions: Record<WeightKey, Dec>;
  score: Dec;
  feasible: boolean;
  rank: number;
}

export interface RecDecision {
  key: string;
  section: "working" | "retirement";
  location_id: string | null;
  title: string;
  status: "searched" | "not_applicable" | "not_searched";
  not_applicable: string | null;
  as_entered: string;
  chosen: string | null;
  chosen_label: string | null;
  chosen_value: unknown;
  changed: boolean;
  runner_up: string | null;
  runner_up_label: string | null;
  score_gap: Dec | null;
  relative_gap: Dec | null;
  close_call: boolean;
  reason: string;
  candidates: RecCandidate[];
  grid: string;
}

export interface TargetLine {
  key: string;
  label: string;
  value: Dec | null;
  note: string;
}

export interface BridgeTarget {
  needed: boolean;
  first_retired_year: number | null;
  access_year: number | null;
  years: number[];
  need_real: Dec;
  available_real: Dec;
  shortfall_real: Dec;
  penalty_years: number[];
  explanation: string;
  trace: TargetLine[];
}

export interface CliffTarget {
  key: string;
  label: string;
  years: number[];
  limit_note: string;
  min_headroom: Dec | null;
  over_years: number[];
  amount: Dec | null;
}

export interface LocationRecommendation {
  location_id: string | null;
  name: string;
  currency: string;
  first_year: number;
  last_year: number;
  us_resident: boolean;
  decisions: RecDecision[];
  spending_settings: TargetLine[];
  cliff_targets: CliffTarget[];
  notes: string[];
}

export interface RecommendationResult {
  method: string;
  algorithm: string;
  snapshot: {
    scenario_hash: string;
    rules_years: string[];
    seed: number;
    market_model: string;
    paths: number;
    paths_hash: string;
    weights: RecommendationWeights;
    min_success_rate: Dec | null;
    passes: number;
  };
  scale: Dec;
  reference: RecMetrics;
  recommended: RecMetrics;
  reference_score: Dec;
  recommended_score: Dec;
  working: { decisions: RecDecision[]; bridge: BridgeTarget; notes: string[] };
  retirement: LocationRecommendation[];
  recommended_hash: string;
  changes: string[];
  evaluations: number;
  projections: number;
  truncated: boolean;
  truncated_reason: string | null;
  disclaimer: string;
  runtime_seconds: Dec | null;
}

export interface RecommendationRun {
  id: number;
  plan_id: number;
  version: number;
  status: "queued" | "running" | "done" | "failed";
  seed: number;
  weights: RecommendationWeights;
  evaluations: number;
  max_evaluations: number;
  score: Dec | null;
  truncated: boolean;
  created_at: string;
  finished_at: string | null;
  error: string | null;
  applied_version: number | null;
  input_hash: string;
  rules_hash: string;
  engine_version: string;
  request: RecommendRequest;
  changes: string[];
  result: RecommendationResult | null;
}

export interface RecommendationDiff {
  older: string;
  newer: string;
  inputs_changed: boolean;
  weights_changed: boolean;
  seed_changed: boolean;
  decisions: {
    key: string;
    title: string;
    old: string | null;
    new: string | null;
    old_score: Dec | null;
    new_score: Dec | null;
    changed: boolean;
  }[];
  score_change: Dec;
  summary: string;
}

export interface RecommendationPresets {
  presets: Record<string, RecommendationWeights>;
  max_seconds: number;
  workers: number;
}

export async function fetchRecommendationPresets(): Promise<RecommendationPresets> {
  return parse<RecommendationPresets>(await fetch("/api/recommend/presets"));
}

export async function startRecommendation(
  id: number,
  n: number,
  request: RecommendRequest,
): Promise<RecommendationRun> {
  return parse<RecommendationRun>(
    await fetch(`/api/plans/${id}/versions/${n}/recommend`, send("POST", request)),
  );
}

export async function getRecommendation(runId: number): Promise<RecommendationRun> {
  return parse<RecommendationRun>(await fetch(`/api/recommend/jobs/${runId}`));
}

export async function listRecommendations(planId: number): Promise<RecommendationRun[]> {
  return parse<RecommendationRun[]>(await fetch(`/api/plans/${planId}/recommendations`));
}

export async function diffRecommendation(
  runId: number,
  against?: number,
): Promise<RecommendationDiff> {
  const q = against === undefined ? "" : `?against=${against}`;
  return parse<RecommendationDiff>(await fetch(`/api/recommend/jobs/${runId}/diff${q}`));
}

export async function applyRecommendation(runId: number, label = ""): Promise<VersionDetail> {
  return parse<VersionDetail>(
    await fetch(`/api/recommend/jobs/${runId}/apply`, send("POST", { label })),
  );
}
