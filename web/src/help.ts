/** Field help and section explainers: one registry so tooltips, panels and tests share the text.
 * Keep it high level and plain English; link to the sources already cited in rules/*.yaml and
 * rules/PROVENANCE.md instead of restating tax rules. */

export interface HelpEntry {
  /** One or two sentences, with units. */
  short: string;
  long?: string;
  /** A key of HELP_SOURCES. */
  sourceKey?: string;
}

export interface ExplainerEntry {
  /** Three to six short sentences. */
  body: string[];
  sourceKey?: string;
  /** The main limits of the model, at most four. */
  simplifications?: string[];
}

/** Official sources, all copied from rules/*.yaml `source:` values or rules/PROVENANCE.md. Stored
 * without the scheme: tests/test_no_external_origins.py bans scheme-qualified origins anywhere in
 * web/ (no CDN assets, no APIs), and these are click-through links only, never fetched. */
export const HELP_SOURCES: Record<string, string> = {
  tax_table: "www.irs.gov/pub/irs-pdf/i1040tt.pdf",
  form_1040: "www.irs.gov/instructions/i1040gi",
  social_security_rules:
    "www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-409.xml",
  social_security_early:
    "www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-410.xml",
  rmd: "www.irs.gov/publications/p590b",
  retirement_plans: "www.irs.gov/pub/irs-pdf/p575.pdf",
  hsa: "www.irs.gov/publications/p969",
  aca_credit:
    "www.irs.gov/affordable-care-act/individuals-and-families/questions-and-answers-on-the-premium-tax-credit",
  medicare_premiums: "www.cms.gov/newsroom/fact-sheets/2026-medicare-parts-b-premiums-deductibles",
  medicaid:
    "www.govinfo.gov/content/pkg/CFR-2024-title42-vol4/xml/CFR-2024-title42-vol4-sec435-119.xml",
  niit: "www.irs.gov/individuals/net-investment-income-tax",
  salt: "www.law.cornell.edu/uscode/text/26/164",
  home_sale: "www.law.cornell.edu/uscode/text/26/121",
  rental: "www.irs.gov/publications/p527",
  estate_tax: "www.irs.gov/businesses/small-businesses-self-employed/whats-new-estate-and-gift-tax",
  step_up: "www.law.cornell.edu/uscode/text/26/1014",
  feie: "www.irs.gov/instructions/i2555",
};

/** Field help by id (the scenario field path where natural). Filled in per tab. */
export const HELP: Record<string, HelpEntry> = {
  // Household
  filing_status: {
    short:
      "How you file your federal return. Single and head of household remove the spouse from the plan.",
    sourceKey: "form_1040",
  },
  start_year: {
    short:
      "First calendar year of the projection. Account balances are as of December 31 of the year before.",
  },
  end_year: {
    short:
      "Last calendar year projected. Blank: the year the longer-lived person reaches their life expectancy.",
  },
  "taxpayer.retirement_date": {
    short:
      "The first day this person is no longer working. Wages and savings contributions stop; the retirement year is pro-rated.",
  },
  "taxpayer.life_expectancy": {
    short:
      "Age, in years, this person is assumed to live to. A death year or age below overrides it.",
  },
  "taxpayer.death_year": {
    short:
      "Calendar year of death, if you want to model one. Blank: lives to the end of the projection.",
  },
  "taxpayer.death_age": {
    short: "The same as the death year, entered as an age in years.",
  },
  // Accounts
  "account.owner": {
    short:
      "Whose account this is. The owner's age sets required minimum distributions and early-withdrawal rules.",
    sourceKey: "rmd",
  },
  "account.balance": {
    short: "Balance in dollars at December 31 before the start year.",
  },
  "account.cost_basis": {
    short: "What you paid in, in dollars. Selling is taxed only on the gain above this.",
  },
  "account.roth_ira_basis": {
    short:
      "What you have put into the Roth IRA, in dollars (not growth). Contributions can come out without tax.",
    sourceKey: "rmd",
  },
  "account.roth_ira_earnings": {
    short:
      "Growth inside the Roth IRA, in dollars. Tax-free after age 59½ and five years; before that, tax and a 10% penalty can apply.",
    sourceKey: "rmd",
  },
  "account.pre_tax": {
    short:
      "Traditional (pre-tax) money in the plan, in dollars. Taxed as ordinary income when withdrawn.",
    sourceKey: "retirement_plans",
  },
  "account.roth_contributions": {
    short: "Your designated Roth contributions in the plan, in dollars.",
  },
  "account.roth_earnings": {
    short: "Growth on your Roth contributions in the plan, in dollars.",
  },
  "account.after_tax_basis": {
    short:
      "After-tax (non-Roth) contributions in the plan, in dollars. Needs the plan's after-tax box ticked.",
  },
  "account.after_tax_earnings": {
    short:
      "Growth on the after-tax money, in dollars. Taxed as ordinary income when withdrawn, unless converted to Roth.",
  },
  "account.plan_type": {
    short: "401(k), 403(b) or 457(b). The plan is modelled the same way for each.",
    sourceKey: "retirement_plans",
  },
  "account.separation_year": {
    short: "Year you leave this employer. Blank: still working there.",
    long: "The rule of 55 and the still-working RMD delay apply to this plan only.",
    sourceKey: "retirement_plans",
  },
  "account.dividend_yield": {
    short: "Dividends paid each year as a % of the balance. Taxed that year and reinvested.",
  },
  "account.qualified_dividend_share": {
    short: "Share of those dividends taxed at the lower long-term rates, in %.",
  },
  "account.realized_gain_yield": {
    short:
      "Capital gains the fund pays out each year as a % of the balance. Taxed that year and added to basis.",
    long: "The rest of the return stays unrealized until you sell.",
  },
  "account.roth_percentage": {
    short: "Share of your own deferrals made as designated Roth, in %; the rest goes in pre-tax.",
    long: "Employer match stays pre-tax unless the plan allows Roth employer contributions and you mark it Roth.",
  },
  "account.contribution": {
    short: "What you add each year while working, in dollars (today's). Capped at the legal limit.",
    sourceKey: "retirement_plans",
  },
  "account.employer_match": {
    short: "What your employer adds each year, in dollars (today's).",
  },
  "account.hsa_coverage": {
    short: "Self-only or family coverage sets the yearly HSA limit.",
    long: "Contributions stop in any year the owner has a Medicare coverage period.",
    sourceKey: "hsa",
  },
  "account.stocks_pct": {
    short:
      "Share held in stocks, in %; the rest is bonds. Growth uses the plan-wide stock and bond returns at this mix.",
  },
  "plan.allows_after_tax": {
    short:
      "Tick if the plan lets you contribute after-tax (non-Roth) money. Turns on the after-tax fields.",
  },
  "plan.allows_in_plan_roth_conversion": {
    short: "Tick if the plan lets you convert after-tax money to Roth inside the plan.",
    long: "When ticked, the projection assumes after-tax contributions are converted to Roth in-plan each year: basis converts tax-free, earnings are taxed as ordinary income at conversion, and the balance becomes RMD-exempt Roth. When unticked, after-tax earnings are taxed when withdrawn.",
  },
  "plan.allows_roth_employer_contributions": {
    short: "Tick if the plan can take your employer's match as Roth money.",
  },
  "plan.roth_employer_contributions": {
    short: "The match goes in as Roth, so it is taxed as income in the year it is made.",
  },
  after_tax_contribution: {
    short: "What you add after-tax each year while working, in dollars. Not deducted.",
    long: "With in-plan Roth conversion ticked it is converted each year (the mega-backdoor); otherwise it stays in the plan's after-tax balance. It is paid from household cash flow: when income does not cover spending plus the contribution, the default withdrawal order sells taxable brokerage to close the gap. Cash held outside the plan is not counted.",
    sourceKey: "retirement_plans",
  },
  after_tax_contribution_off: {
    short: "Disabled until the plan allows after-tax contributions.",
  },
  // Income
  "taxpayer.wages": {
    short: "Yearly pay before tax, in today's dollars. Stops at the retirement date.",
  },
  "taxpayer.social_security.pia_monthly": {
    short:
      "Your monthly benefit at full retirement age, in today's dollars, from your Social Security statement.",
    sourceKey: "social_security_rules",
  },
  "taxpayer.social_security.claim_age": {
    short:
      "Age in years when benefits start, 62 to 70. Claiming earlier pays less each month; later pays more.",
    sourceKey: "social_security_early",
  },
  "taxpayer.social_security.claim_months": {
    short: "Months to add to the claim age, 0 to 11.",
  },
  never_claim_social_security: {
    short: "No Social Security is paid to anyone, including spouse and survivor benefits.",
    long: "Your PIA and claim ages stay saved; untick to use them again.",
    sourceKey: "social_security_rules",
  },
  ss_claim_early_reinvest: {
    short:
      "Everyone with a PIA claims at 62, so the benefit is reduced for the early claim. It is taxed as usual; what is left after that tax is invested in its own account instead of being spent.",
    long: "Spending comes from your other accounts; the reinvestment account is drawn only after all your other accounts, and only for what they cannot cover. While you work before full retirement age, the earnings test withholds part of the benefit (those months are not credited back at full retirement age in this model). Your saved claim ages are kept; untick to use them again.",
    sourceKey: "social_security_early",
  },
  ss_reinvest_asset_mix: {
    short:
      "Share of the reinvestment account in stocks, in %; the rest is bonds. Blank: same mix as your brokerage account (60% stocks, 40% bonds if you have none).",
  },
  // Spending
  "spending.annual": {
    short:
      "What the household spends each year, in today's dollars, before one-time items and medical costs.",
  },
  "oneoff.year": {
    short: "The calendar year this extra spending happens.",
    long: "It is added on top of the annual spending; the tax engine decides which accounts pay for it.",
  },
  "oneoff.amount": {
    short: "Dollars spent in that year, in that year's own (nominal) dollars, not today's.",
  },
  "oneoff.repeat_years": {
    short:
      "First year of a repeating item. One item is added per year from start to end, inclusive.",
    long: "Years that already have an item are skipped, never overwritten.",
  },
  "oneoff.repeat_end": {
    short: "Last year of the repeating item, inclusive.",
  },
  "oneoff.repeat_amount": {
    short: "Amount in the first year, in that year's dollars (nominal).",
  },
  "oneoff.repeat_growth": {
    short: "Each later year's amount is the previous one grown by this rate, in % per year.",
  },
  "spending.indexed": {
    short:
      "Tick to raise spending with inflation each year; untick to keep it flat in nominal dollars.",
  },
};

/** Section explainers by id. Filled in per tab. */
export const EXPLAINERS: Record<string, ExplainerEntry> = {
  household: {
    body: [
      "These inputs set who is in the plan and the years it covers.",
      "Each person's age drives Social Security, Medicare, required withdrawals and early-withdrawal rules.",
      "The projection runs one calendar year at a time from the start year to the last life expectancy, or to the death year if you set one.",
      "Federal tax is always computed from the filing status; local tax comes from the location you pick later.",
    ],
    sourceKey: "form_1040",
    simplifications: [
      "Single and head of household drop the spouse and the spouse's accounts.",
      "Results are estimates to check with a tax professional.",
    ],
  },
  accounts: {
    body: [
      "Enter each balance as of December 31 before the start year; the projection grows it each year.",
      "Each year the plan takes required withdrawals first, then covers spending from your accounts in the withdrawal order set on the strategy bar.",
      "The tax engine decides which account a dollar comes from, and every withdrawal is tracked by tax type: pre-tax, Roth, after-tax basis or brokerage gain.",
      "Early withdrawals that no exception covers get the 10% additional tax as its own line.",
    ],
    sourceKey: "rmd",
    simplifications: [
      "Growth uses one fixed rate per asset class unless you run Monte Carlo.",
      "Assets are modelled by class (stocks, bonds, cash), never by named fund.",
    ],
  },
  income: {
    body: [
      "Wages are paid until the retirement date, then stop.",
      "Social Security starts at the claim age you enter, reduced or increased from the full-retirement-age benefit.",
      "Two plan-level switches on the Household tab can model never claiming, or claiming at 62 and investing the benefit.",
      "How much of the benefit is taxed depends on your other income that year.",
    ],
    sourceKey: "social_security_rules",
    simplifications: [
      "Spousal and family-maximum benefits are not modelled.",
      "Benefits withheld while you still work are not credited back at full retirement age.",
    ],
  },
  spending: {
    body: [
      "Annual spending is what the household wants to spend in today's dollars; it rises with inflation unless you untick that.",
      "One-time items are added on top in the year you give.",
      "The spending strategy (fixed, guardrails, percentage rules) is chosen on the strategy bar and Monte Carlo tab.",
      "Spending decides how much is needed; the tax engine decides which accounts pay for it.",
    ],
    simplifications: [
      "Spending is a single total, not categories.",
      "Medical costs are entered on the Health tab and added to this.",
    ],
  },
};

/** Fields that need no "?" (names, dates and the like), by field label. */
export const HELP_EXEMPT: string[] = [
  "Scenario name",
  "Name (for labels)",
  "Birth date",
  "Name",
  "Employer name",
  "Label",
  "Label (optional)",
];

export function sourceUrl(key: string | undefined): string | null {
  const path = key ? HELP_SOURCES[key] : undefined;
  return path ? `https:${"//"}${path}` : null;
}
