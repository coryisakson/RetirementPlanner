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
  collectibles: "www.law.cornell.edu/uscode/text/26/1",
  salt: "www.law.cornell.edu/uscode/text/26/164",
  home_sale: "www.law.cornell.edu/uscode/text/26/121",
  rental: "www.irs.gov/publications/p527",
  estate_tax: "www.irs.gov/businesses/small-businesses-self-employed/whats-new-estate-and-gift-tax",
  step_up: "www.law.cornell.edu/uscode/text/26/1014",
  feie: "www.irs.gov/instructions/i2555",
};

/** Shown beside every annual spending field. The list is what the engine really charges on top of
 * the entered spending: health premiums (ACA less the credit, Medicare Part B, IRMAA, and the
 * premiums entered under Health costs) and out-of-pocket medical; mortgage payments, escrow and
 * payoff; property tax and rental expenses of the properties; a location's local health cost;
 * one-time items (their own field); and the federal, state and local income taxes (paid by the
 * withdrawals). */
/** The one note on what spending leaves out: beside every spending field, at the top of the
 * Health costs area and in the Plan summary. */
export const SPENDING_NOTE =
  "Spending does NOT include health premiums or out-of-pocket medical costs, your mortgage, property tax, or income tax: the plan calculates or takes them from their own fields (Health costs, Housing, Locations) and adds them on top. It calculates the ACA premium (less the premium tax credit), Medicare Part B and IRMAA itself; enter only the premiums it does not calculate, and out-of-pocket medical, under Health costs. Don't include any other cost the plan already calculates either (rental expenses, health care abroad at a location, one-time items entered in their own fields). Enter only everyday living costs.";

/** Planned spending is a floor: stated beside every spending field. */
export const SPENDING_FLOOR_NOTE =
  'Planned spending is the amount for years nobody works, and a floor while someone works. While working, whatever is left after tax, contributions and planned spending is added to spending automatically (shown as "Extra spent (working)", the leftover spent); to invest more, enter a yearly contribution on an account.';

/** Field help by id (the scenario field path where natural). Filled in per tab. */
export const HELP: Record<string, HelpEntry> = {
  "claude.connect": {
    short:
      "Lets Claude Desktop read and change this plan. Plan figures go to whichever model Claude Desktop uses. Nothing else leaves your computer.",
  },
  // Monte Carlo: spending strategy
  "mc.strategy": {
    short:
      "The rule that decides how much to spend each year. The tax engine still decides which accounts the money comes from.",
    long: "Fixed uses the plan's spending as entered. The others react to the portfolio: some cut after bad years, some follow a percentage.",
  },
  "mc.start_year": {
    short: "First year the rule applies. Blank means the first year nobody in the plan is working.",
  },
  "mc.rate": {
    short:
      "Share of the starting portfolio spent in the first year (4 % means $40,000 from $1,000,000). Later years follow the chosen rule.",
  },
  "mc.initial_amount": {
    short:
      "Set a first-year dollar amount instead of a rate, in today's dollars. If both are filled in, the amount is used.",
  },
  "mc.upper_guardrail": {
    short:
      "If the spending rate falls this far below its starting level (the portfolio did well), spending is raised.",
  },
  "mc.lower_guardrail": {
    short:
      "If the spending rate climbs this far above its starting level (the portfolio did badly), spending is cut.",
  },
  "mc.cut": { short: "How much spending is cut, in percent, when the lower guardrail is hit." },
  "mc.raise": {
    short: "How much spending is raised, in percent, when the upper guardrail is hit.",
  },
  "mc.no_cut_final_years": {
    short:
      "In this many final years of the plan no cuts are made, because there is little left to save.",
  },
  "mc.floor": {
    short: "Spending never drops below this amount, in today's dollars, as long as money lasts.",
  },
  "mc.ceiling": { short: "Spending never rises above this amount, in today's dollars." },
  "mc.stock_return": {
    short:
      "Real (after inflation) stock return the variable-percentage rule assumes when it sizes each year's withdrawal.",
  },
  "mc.bond_return": {
    short:
      "Real (after inflation) bond return the variable-percentage rule assumes when it sizes each year's withdrawal.",
  },
  "mc.final_age": {
    short:
      "The age the rule plans to spend the portfolio down to. A later age means smaller yearly withdrawals.",
  },
  "mc.cash_years": {
    short:
      "Years of spending kept in cash. Spending is drawn from here first, so a market drop does not force a sale.",
  },
  "mc.bond_years": {
    short: "Years of spending kept in bonds, the second bucket after cash.",
  },
  "mc.refill": {
    short:
      "When the cash bucket is refilled: only from growth after a year the market went up, or every year.",
  },
  "mc.essentials": {
    short: "Spending you must cover each year (housing, food, health), in today's dollars.",
  },
  "mc.discretionary": {
    short: "Spending you can trim in a bad stretch (travel, gifts), in today's dollars.",
  },
  "mc.threshold": {
    short:
      "When the portfolio falls below this share of its starting value (after inflation), discretionary spending is cut.",
  },
  "mc.discretionary_cut": {
    short:
      "How much of the discretionary spending is cut, in percent, once the threshold is crossed.",
  },
  // Monte Carlo: market model
  "mc.model": {
    short:
      "How returns are generated. Fixed uses one steady rate. The others run many different return paths to show a range of outcomes.",
    long: "Monte Carlo draws random returns; bootstrap re-uses blocks of real history; historical replay runs each past start year; stress tests run a few set bad scenarios.",
  },
  "mc.paths": {
    short:
      "How many return paths to run. More paths give a steadier success rate but take longer. 1,000 is a good start.",
  },
  "mc.seed": {
    short:
      "Starting number for the random draws. The same seed gives the same results every time; change it to see how much the answer depends on luck.",
  },
  "mc.student_t_df": {
    short:
      "Makes extreme years more common than a normal curve would. Lower numbers mean fatter tails (3 is the most extreme). Blank means a normal curve.",
  },
  "mc.shock_probability": {
    short:
      "Chance in any year of an extra bear-market shock on top of the normal draw, in percent. 0 turns it off.",
  },
  "mc.shock_return": {
    short: "Stock return in a shock year, in percent. -25 means stocks fall a quarter.",
  },
  "mc.bootstrap_block": {
    short:
      "Length of the history blocks that are re-used. Longer blocks keep more of the real order of good and bad years.",
  },
  "mc.replay_start_year": {
    short:
      "Run history from this one start year only. Blank runs every start year the data allows.",
  },
  "mc.replay_wrap": {
    short:
      "When history runs out, continue from the first year of the data instead of stopping the path early.",
  },
  "mc.compare": {
    short:
      "Run a second spending rule on exactly the same return paths, so the difference is not luck.",
  },
  "mc.stress": {
    short: "Also run a few fixed bad scenarios, such as a crash in the first years of retirement.",
  },
  "mc.mean": {
    short:
      "The average yearly return assumed for each asset class, taken from the bundled history. An assumption, not a forecast.",
  },
  "mc.plan_averages": {
    short:
      "Random paths use the bundled history's average returns by default. Your plan's averages set each asset class's average yearly return, and inflation, to the plan's fixed assumptions instead.",
    long: "Volatility and correlation still come from the history. Because returns vary from year to year, a path's compound growth comes out a little below its average return. Shuffled history and every historical start year replay the dataset's own returns, so this setting does not apply to them.",
  },
  "mc.volatility": {
    short:
      "Standard deviation: how far a yearly return typically swings from its average. Higher volatility means a wider range of outcomes.",
    long: "Stocks and bonds also move together to some degree (their correlation). The paths use the correlations in the bundled history, so a bad stock year is often, but not always, a bad bond year too.",
  },
  // Monte Carlo: results
  "mc.success_rate": {
    short:
      "Share of paths in which spending was fully funded to the end of the plan. 100 % minus this is the chance of running out (ruin probability).",
  },
  "mc.ending_balance": {
    short:
      "Median is the middle path: half end higher, half lower. The 10th percentile is a bad-luck case: nine in ten paths end higher.",
  },
  "mc.net_to_heirs": {
    short:
      "What is left for heirs after estate and inheritance taxes: the median path, with the 10th percentile in brackets.",
  },
  "mc.cut_paths": {
    short:
      "Share of paths in which the spending rule cut spending at least once, and the deepest single cut.",
  },
  "mc.lowest_spend": {
    short:
      "The lowest funded spending in any year, after inflation. The bracket shows the 10th percentile of paths.",
  },
  "mc.worst_path": {
    short:
      "The single path with the worst outcome: the year it runs short, or the balance it ends with.",
  },
  "mc.balance_fan": {
    short:
      "Portfolio value by year. The bands show percentiles across paths: the line in the middle is the median, the outer bands the bad and good cases.",
  },
  "mc.spending_fan": {
    short:
      "Funded spending by year across paths, after inflation. A narrow band means steady spending; dips show cuts.",
  },
  "mc.stress_table": {
    short:
      "Fixed bad scenarios, each run once. They show whether the plan survives a specific shock, not how likely it is.",
  },
  "mc.trace_path": {
    short:
      "Pick one path to see its year-by-year numbers, so you can check how a bad or middling outcome came about.",
  },
  // Recommendations
  "rec.preset": {
    short: "A ready-made set of weights. Changing any weight by hand switches this back to Custom.",
  },
  "rec.spending": {
    short:
      "How much the ranking values lifetime after-tax spending. Raising it favors plans that let you spend more.",
  },
  "rec.success": {
    short: "How much the ranking values the chance the money lasts. Raising it favors safer plans.",
  },
  "rec.stability": {
    short:
      "How much the ranking values steady spending with few cuts. Raising it favors plans without big swings.",
  },
  "rec.heirs": {
    short:
      "How much the ranking values what is left for heirs. Raising it favors plans that preserve wealth.",
  },
  "rec.worst_case": {
    short:
      "Worst case: how much the ranking values the bad-luck outcome (10th-percentile ending balance). Raising it favors plans that hold up when markets disappoint.",
  },
  "rec.min_success": {
    short:
      "A hard floor, in percent. Candidates below this success rate are ranked after all others, however well they score. Blank means no floor.",
  },
  "rec.paths": {
    short:
      "Return paths used to test each candidate plan (Monte Carlo). More paths are steadier but slower.",
  },
  "rec.score": {
    short:
      "Weighted total of the scaled results for one candidate. Higher is better. Only the gap between candidates means anything.",
  },
  "rec.rank": { short: "Position after sorting candidates by score. 1 is the recommendation." },
  "rec.score_gap": {
    short:
      "How far the runner-up's score is behind the choice. A small gap is a close call: either is reasonable.",
  },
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
  "alt.preset": {
    short:
      "What kind of holding this is. It sets the tax class and fills in the defaults below, which you can change. The defaults are assumptions, not forecasts.",
  },
  "alt.form": {
    short:
      "Physical metal you hold, or shares of a metals fund of the gold/silver trust type. Both are taxed as collectibles; a fund costs less to hold and to sell.",
  },
  "alt.real_return": {
    short:
      "Growth above inflation, in % a year. An assumption you can change: the plan adds it to the inflation assumption. Not a forecast.",
  },
  "alt.holding_cost": {
    short:
      "Insurance, storage or fund fees, in % of the value a year. It lowers the return every year; it is not paid as a separate cash expense.",
  },
  "alt.sale_cost": {
    short:
      "Dealer spread, auction fees or trading cost, in % of the value. A sale brings in the value less this, and your taxable gain is that smaller amount less what you paid.",
  },
  "alt.tax_class": {
    short:
      "Collectible: long-term gain is taxed at your ordinary rate but never above 28%. Property: the normal 0/15/20% capital-gain rates. Both can owe the 3.8% investment income tax.",
    sourceKey: "collectibles",
  },
  "alt.volatility": {
    short:
      "How much the yearly value swings (standard deviation, in %). Used only in Monte Carlo runs; other runs use the assumption return. A single number understates crash risk.",
  },
  "account.cost_basis": {
    short: "What you paid in, in dollars. Selling is taxed only on the gain above this.",
  },
  "account.roth_ira_basis": {
    short:
      "What you have put into the Roth IRA, in dollars (not growth). Contributions can come out without tax.",
    sourceKey: "rmd",
  },
  "account.roth_first_year": {
    short:
      "The first year anything went into any Roth IRA you own. Earnings are tax-free after age 59½ and five years from this year.",
    sourceKey: "rmd",
  },
  "account.roth_ira_earnings": {
    short:
      "Growth inside the Roth IRA, in dollars. Tax-free after age 59½ and five years; before that, tax and a 10% penalty can apply.",
    sourceKey: "rmd",
  },
  "account.pre_tax": {
    short:
      "Your own pre-tax deferrals in the plan, in dollars, not counting the employer match. Taxed as ordinary income when withdrawn.",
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
    short:
      "Added each year while working, in dollars (today's), up to the legal limit. This is the only way money from your pay is invested. Anything not contributed here or to another account is spent.",
    sourceKey: "retirement_plans",
  },
  "account.employer_match_balance": {
    short:
      "Employer match already in the account, in dollars. It is part of the pre-tax balance and is projected with it. The yearly match going forward is entered under contributions.",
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
  "account.hsa_medical_while_working": {
    short:
      "The most this HSA pays toward the household's medical expenses each year while its owner works, in today's dollars. Empty: it pays all of them, as before.",
    long: "The HSA balance stays invested while you work and the rest of the medical expenses are paid from income. The cap is indexed like the medical expenses and cut pro rata in the retirement year. After retirement the HSA pays medical expenses as before.",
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
    short:
      "Added after-tax each year while working, in dollars. Not deducted. Pay is invested only through contributions like this; what is left after tax and planned spending is spent.",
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
      "Everyday living costs per year, in today's dollars. Does not include health premiums, out-of-pocket medical, mortgage, property tax or income tax: the plan adds those from their own fields.",
  },
  // Health
  "coverage.kind": {
    short:
      "Which health coverage this person has in these years. Years without a row: employer plan while working, Medicare from 65, otherwise other/none.",
    sourceKey: "aca_credit",
  },
  "coverage.slcsp": {
    short:
      "The benchmark (second-lowest-cost silver) premium for the household, per year, in today's dollars. Find it on HealthCare.gov.",
    sourceKey: "aca_credit",
  },
  "coverage.premium": {
    short: "What you actually pay for the plan per year, in today's dollars. Blank: the benchmark.",
  },
  "coverage.part_d": {
    short: "Include Medicare drug coverage (Part D) in the premiums.",
    sourceKey: "medicare_premiums",
  },
  "health.household_size": {
    short: "People counted for the poverty-level (FPL) tests. Blank: the people in the plan.",
    sourceKey: "aca_credit",
  },
  "health.irmaa_magi": {
    short:
      "Income from two years back sets Medicare premium surcharges (IRMAA). Enter past years you already know, in dollars; later years are projected.",
    sourceKey: "medicare_premiums",
  },
  "health.near_cliff_margin": {
    short:
      "A year is flagged as near a cliff when its income (MAGI for the ACA, Medicaid and IRMAA tests) is this many dollars or less below a line. It changes the warnings and the safety buffer of the suggested ACA-cap levers, not the projection.",
  },
  "health.medical": {
    short:
      "One yearly out-of-pocket amount for the whole household, used in every year. HSAs pay it first, tax-free; any excess comes from regular spending. It rises with health inflation (general inflation when that is blank).",
    sourceKey: "hsa",
  },
  "health.costs.working.premium": {
    short:
      "Your share of the employer plan's yearly premium while working, in today's dollars. Blank counts as 0.",
  },
  "health.costs.before_65.premium": {
    short:
      "Yearly premium, in today's dollars, for retired-before-65 coverage the planner does not calculate (retiree or COBRA plan, dental). An ACA plan goes under Health coverage. Blank counts as 0.",
  },
  "health.costs.age_65_plus.premium": {
    short:
      "Yearly Medigap, supplement or Part D plan premium, in today's dollars, on top of the calculated Part B and IRMAA. Blank counts as 0.",
  },
  "health.costs.out_of_pocket": {
    short:
      "Yearly deductibles, copays, prescriptions, dental and vision for this person in this phase, in today's dollars, rising with health inflation (general inflation when that is blank). Blank counts as 0.",
    sourceKey: "hsa",
  },
  "health.aca_cliff": {
    short:
      "Test what happens if ACA subsidies stop above 400% of the poverty level. “As in the tax rules” follows the rules file; On and Off override it for what-ifs.",
    sourceKey: "aca_credit",
  },
  // Locations
  domicile_state: {
    short:
      "The state that taxes you as a resident, even while you live abroad. Leave blank if you have established non-residency.",
    long: "Idaho taxes its residents on all income, even while you live abroad. Choose it if you have kept Idaho domicile; leave blank if you have established non-residency. No credit is given for German tax. Social Security is exempt in Idaho.",
  },
  "location.living_cost_multiplier": {
    short:
      "Your spending in this place compared with what you entered: 100% is the same, 80% is 20% cheaper, 120% is 20% dearer.",
  },
  "location.fill_in": {
    short:
      "A value this place's source left empty. What you type is saved with the plan as provided by you, with today's date, and the runs that needed it then run.",
  },
  "location.add_profile": {
    short: "Copy a place from the library into this plan so the timeline can use it.",
  },
  "location.childless": {
    short: "Tick if you have no children: this profile's care-insurance rate differs for them.",
  },
  "location.grundsteuer": {
    short:
      "Yearly German property-tax base in EUR, from your Grundsteuermessbescheid. It is not a percentage of the home's value.",
  },
  "move.home_keep": {
    short:
      "You still own the home after the move. Its own property tax is charged each year you live elsewhere, until a sale year set here or on the Housing tab.",
  },
  "move.home_sell": {
    short:
      "Sets the home's sale year to the move year: no property tax from that year on. The money from the sale is spent that year unless you put it into an account.",
    sourceKey: "home_sale",
  },
  "timeline.start_year": {
    short:
      "First calendar year you live in this place. A segment lasts until the next one starts; the last has no end. Two segments cannot start in the same year.",
  },
  "timeline.location": {
    short: "The profile that applies from that year: it sets local tax, health and living costs.",
  },
  "timeline.sofa": {
    short: "German SOFA status: no local health premiums or German income tax for these years.",
  },
  "assumptions.fx": {
    short: "US dollars per one unit of the foreign currency, held fixed for every year.",
  },
  "feie.claim": {
    short:
      "Exclude foreign earned wages from US income tax (Form 2555). Wages only, and you must pass a residence or presence test.",
    sourceKey: "feie",
  },
  "feie.housing": {
    short: "Also exclude part of foreign housing costs, up to the IRS limit.",
    sourceKey: "feie",
  },
  "feie.housing_expenses": {
    short: "Yearly housing costs abroad, in the foreign currency and today's amounts.",
  },
  "feie.test": {
    short:
      "How you qualify: bona fide residence or physical presence abroad. Auto picks whichever fits the dates.",
    sourceKey: "feie",
  },
  "feie.arrival": {
    short: "Date you arrived abroad. Blank: January 1 of the segment's first year.",
  },
  "feie.departure": {
    short: "Date you left. Blank: the end of the stay.",
  },
  "feie.full_days": {
    short:
      "Full days outside the US in the 12 months, for the presence test. Blank: every day of the stay.",
  },
  // Housing
  "mortgage.balance": { short: "Amount still owed, in dollars." },
  "mortgage.annual_rate": {
    short: "Yearly interest rate, in % (for example 6.5).",
  },
  "mortgage.monthly_payment": {
    short: "Principal and interest per month, in dollars, without escrow.",
  },
  "mortgage.escrow_annual": {
    short: "Property tax and insurance paid through the lender, per year in dollars.",
  },
  "mortgage.escrow_property_tax": {
    short:
      "Your yearly property-tax bill, if your lender pays it from the escrow. It is part of the escrow total, not added to it. 0: the planner works out the tax from the home's location.",
    long: "What you enter replaces the planner's own calculation, so the tax is counted once. Pay the tax yourself, not through the lender? Leave 0. It cannot be more than the escrow total.",
  },
  "mortgage.remaining_months": { short: "Months of payments left on the loan." },
  "mortgage.policy": {
    short: "Keep paying as scheduled, pay extra principal each month, or pay it off in one sum.",
    long: "Payments, escrow and any payoff are added to spending, so keep them out of the spending plan. After the last payment the escrow's property tax and insurance are still paid, as ownership costs. Interest goes on Schedule A when itemizing beats the standard deduction.",
  },
  "mortgage.extra_monthly": { short: "Extra principal paid each month, in dollars." },
  "mortgage.payoff_year": { short: "Calendar year the loan is paid off in one sum." },
  "mortgage.payoff_account": {
    short: "The account the payoff comes out of.",
  },
  "home.value": { short: "What the home is worth today, in dollars. It grows with inflation." },
  "home.assessed_ratio": {
    short:
      "Counties tax assessed value. If your assessor values the home below market, enter the ratio, in %.",
    long: "The estate always uses market value.",
  },
  "home.location": { short: "The place the home is in; its profile sets the property-tax rate." },
  "properties.location": {
    short: "The place the property is in; its profile sets the property-tax rate.",
  },
  "properties.value": {
    short: "What the property is worth today, in dollars.",
  },
  "properties.growth": {
    short: "Yearly value growth, in % (for example 3). Blank: inflation.",
  },
  "properties.assessed_ratio": {
    short:
      "Counties tax assessed value. If your assessor values the property below market, enter the ratio, in % (for example 80).",
    long: "The estate always uses market value.",
  },
  "properties.sold_year": {
    short: "Calendar year the property is sold. Blank: never; it then passes to your heirs.",
    sourceKey: "step_up",
  },
  "properties.rented": {
    short: "Tick if the property is rented out. Rental income needs a rent above 0 below.",
    sourceKey: "rental",
  },
  "properties.property_tax": {
    short:
      "Each property is taxed at its own place's property-tax rate every year you own it, wherever you live.",
    long: "No homeowner exemption. Add the place to this plan first. At death an unsold property passes to the heirs at market value with a step-up in basis.",
    sourceKey: "step_up",
  },
  "properties.sale": {
    short:
      "With a “sold in” year the property is sold at its value then; the gain is taxed as a long-term capital gain with your other income.",
    long: "No property tax, rent or estate value after the sale. Not modelled: 1031 exchanges, foreign tax on the gain, and where you live after selling the home.",
    sourceKey: "home_sale",
  },
  "properties.rental": {
    short:
      "Net rental income is rent less vacancy, expenses, property tax and depreciation, taxed as ordinary income and counted for the net investment income tax.",
    long: "A loss is allowed up to $25,000 (less half of income over $100,000); the rest carries forward until the last rental is sold. Depreciation taken is taxed as ordinary income at the sale. Needs “Rented out” on and rent above 0; foreign tax is not modelled.",
    sourceKey: "rental",
  },
  "sale.basis": {
    short:
      "What you paid plus improvements, in today's dollars (not inflated). Blank: today's value, so only growth from now on is a gain.",
    long: "A loss is not taxed and not carried over.",
    sourceKey: "home_sale",
  },
  "sale.costs": {
    short: "Agent and closing costs, as a share of the sale price (0 to 20%).",
  },
  "sale.proceeds": {
    short:
      "Brokerage or cash account that gets the net proceeds at the end of the sale year. Default: none, so the proceeds are spent in the sale year and shown as extra spending.",
  },
  "sale.reinvest_pct": {
    short:
      "Share of the net proceeds put into the account above, in %. The rest is spent in the sale year. 100% reinvests everything.",
  },
  reinvest_surplus: {
    short:
      "Years when nobody works: cash left after spending and tax (pension, RMDs, bracket fill) goes to the account you choose. Off: it is spent and shown as extra spending.",
    long: "While someone works, nothing is invested except through yearly contributions on an account; this setting does not change working years.",
  },
  reinvest_surplus_to: {
    short: "The brokerage (taxable) or cash account that receives the reinvested surplus.",
  },
  "conversion.tax_paid_from": {
    short:
      "Leftover (default): while someone works, the spending leftover pays the conversion tax first (less is spent). Withdrawals: extra withdrawals pay it, for years with no leftover. Years nobody works use withdrawals.",
  },
  "strategy.terminal_tax_rate": {
    short:
      "Terminal tax rate: a tax assumed on the pre-tax (401(k), IRA) money left at the end of the plan, for comparing strategies by their score. 0 counts only the tax paid inside the plan's years.",
    long: 'It changes the strategy score and "Left at the end, after tax" only; the year-by-year results and the heirs\' tax on the Inheritance page do not use it.',
  },
  "sale.sold_year": {
    short: "Calendar year the home is sold. Blank: never.",
    sourceKey: "home_sale",
  },
  "sale.primary": {
    short:
      "The home-sale exclusion ($250,000, or $500,000 for a joint return) is taken on the gain when this is your primary residence. The 2-of-5-year test is not checked.",
    sourceKey: "home_sale",
  },
  "rental.rent": {
    short: "Monthly rent in today's dollars. 0 means no rental income and no property tax.",
    sourceKey: "rental",
  },
  "rental.growth": {
    short: "Yearly rent growth, in % (for example 3). Blank: inflation.",
  },
  "rental.vacancy": {
    short: "Share of the year the property is empty, 0 to 100%.",
  },
  "rental.expenses": {
    short:
      "Maintenance, insurance and management per year in today's dollars, rising with inflation. Property tax is added automatically and is deductible.",
  },
  "rental.depreciate": {
    short: "Straight line over 27.5 years, a full year every year of rental (no proration).",
    sourceKey: "rental",
  },
  "rental.basis": {
    short:
      "The building's share of the cost, to depreciate. Blank: 80% of the cost basis (or the value).",
  },
  // Assumptions
  "assumptions.inflation": {
    short: "Yearly price growth, in %. Raises spending, tax-rule thresholds and property values.",
  },
  "assumptions.health_inflation": {
    short:
      "Separate yearly growth, in %, for the health premiums and out-of-pocket amounts you enter on the Health tab (start-year dollars). Blank: they grow with general inflation.",
  },
  "assumptions.returns.stocks": {
    short:
      "Fixed yearly growth of stocks, in %, before taxes. Monte Carlo uses its own market model.",
  },
  "assumptions.returns.bonds": {
    short: "Fixed yearly growth of bonds, in %, before taxes.",
  },
  "assumptions.returns.cash": {
    short: "Fixed yearly growth of cash, in %, before taxes.",
  },
  "assumptions.returns.real_estate": {
    short: "Fixed yearly growth of real estate, in %.",
  },
  // Estate
  "heir.relationship": {
    short:
      "How the heir is related to you; it sets how inherited retirement accounts must be emptied.",
  },
  "heir.age": {
    short:
      "The heir's age at the start of the plan. A rough guess is fine; it sets how long they can wait to empty inherited retirement accounts. The exact birth date is under More.",
  },
  "heir.income": {
    short:
      "The heir's other yearly income in today's dollars. It sets the tax they pay on inherited accounts.",
  },
  "heir.filing_status": {
    short: "The heir's filing status, for the tax on what they draw from inherited accounts.",
  },
  "heir.disabled": {
    short: "Tick if the heir is disabled or chronically ill, which allows a longer payout period.",
  },
  "estate.heir_policy": {
    short:
      "How heirs empty inherited pre-tax accounts over the 10-year rule: the engine picks the lowest-tax schedule, or evenly, or all at the end.",
  },
  "estate.spouse_election": {
    short:
      "How the surviving spouse treats inherited IRAs and plans: as their own (rollover), or as an inherited IRA (no 10% tax before 59½).",
    sourceKey: "rmd",
  },
  "estate.survivor_dependent_child": {
    short:
      "Tick if the survivor keeps a home for a dependent child (qualifying surviving spouse filing status).",
    sourceKey: "form_1040",
  },
  "estate.survivor_spending": {
    short: "The survivor's yearly spending as a % of the couple's.",
  },
  "estate.pension_survivor": {
    short: "Share of a pension that continues to the survivor, in %.",
  },
  "estate.portability": {
    short: "Elect to carry the first spouse's unused estate-tax exclusion over to the survivor.",
    sourceKey: "estate_tax",
  },
  "estate.beneficiary": {
    short: "Who inherits this account. The default is the spouse first, then the heirs equally.",
  },
  "oneoff.year": {
    short: "The calendar year this extra spending happens.",
    long: "It is added on top of the annual spending; the tax engine decides which accounts pay for it.",
  },
  "oneoff.amount": {
    short:
      "Dollars spent in that year. With the box ticked it is in today's dollars and raised with inflation; unticked it is that year's own (nominal) dollars.",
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
  montecarlo: {
    body: [
      "A single projection assumes one steady return, but real markets vary.",
      "This runs the whole plan many times, each with a different series of yearly returns, and counts how often the money lasts.",
      "The spending strategy decides how much to spend each year, and the tax engine decides which accounts it comes from.",
      "The result is a range: the median path, bad-luck cases (10th percentile) and the share of paths that never run short.",
      "Average returns, volatility and correlations come from the bundled history and are assumptions, not forecasts.",
    ],
    simplifications: [
      "Past returns are only a guide; the future can be worse.",
      "Inflation is fixed by your assumption in each path, not random.",
      "Asset classes only; no individual securities.",
      "A high success rate is not a guarantee, and a low one is not a prediction.",
    ],
  },
  recommendations: {
    body: [
      "The planner tries many settings, such as withdrawal order and conversion size, and runs the full projection for each on the same return paths.",
      "Each candidate is scored by your weights on spending, success, stability, heirs and the worst case, after each result is scaled to a common size.",
      "The highest score is recommended, and the runner-up and the score gap are shown so you can see how close the call was.",
      "Only candidates that actually ran can be recommended, and you can apply one as a new saved version.",
    ],
    simplifications: [
      "Weights are your judgment; different weights can pick a different winner.",
      "The search tries a limited grid of settings, not every possible one.",
      "Results depend on the assumptions and the return paths used.",
      "Planning estimates, to check with a tax professional.",
    ],
  },
  household: {
    body: [
      "These inputs set who is in the plan and the years it covers.",
      "Each person's age drives Social Security, Medicare, required withdrawals and early-withdrawal rules.",
      "The projection runs one calendar year at a time from the start year to the last life expectancy, or to the death year if you set one.",
      "Federal tax is always computed from the filing status; local tax comes from where you live (Where you live).",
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
  health: {
    body: [
      "Each year gets a health coverage: employer plan while working, ACA marketplace, Medicare, or none.",
      "On an ACA plan the plan works out the premium tax credit from that year's income, so income just over the 400% poverty-level line can cost the whole subsidy (the ACA cliff).",
      "Medicare premiums can rise by tiers (IRMAA), set by your income two years earlier.",
      "The projection flags years that land near a cliff so you can see them before choosing withdrawals or conversions.",
      "The ACA premium (less the credit), Medicare Part B and IRMAA are charged to each year's cash need together with the tax: withdrawals change income, income changes the credit, so the two are solved together.",
      "Out-of-pocket medical is one yearly amount for the household, in today's dollars; if you choose, you can enter it by person and phase instead (working, retired before 65, 65 and over), and in a year with a by-person amount the household figure is not used. Premiums for coverage the planner does not calculate are entered for each person and phase. A blank box counts as 0.",
    ],
    sourceKey: "aca_credit",
    simplifications: [
      "Out-of-pocket medical is a yearly figure, not claims.",
      "The cliff follows the rules file unless you override it in the law scenario.",
      "The Part D plan premium has no rule value: enter it with the 65 and over premium. An HSA does not pay premiums in the projection.",
      "A location with its own health cost replaces the calculated ACA and Medicare charges for those years.",
    ],
  },
  locations: {
    body: [
      "The timeline says where you live each year (your tax home); US federal tax is always computed. Each entry lasts until the next one starts; the last has no end.",
      "With no entry, or before the first one, the plan's location counts as where you live, from the start year.",
      "The place you live adds its local tax, any special regime, health and living costs from its profile.",
      "Choose a state of domicile if a state keeps taxing you as a resident while you live abroad. In years you live in that state it is taxed once, as where you live.",
      "Each place is copied into the plan. A value you fill in or change on its card stays in this plan; the Places library is not changed. When the library has newer values, the card offers them for review: nothing changes until you apply them.",
    ],
    simplifications: [
      "Foreign currency amounts use one fixed exchange rate for every year.",
      "Unverified profile values are flagged and block only the runs that need them.",
    ],
  },
  housing: {
    body: [
      "A mortgage adds its payments, escrow and any payoff to spending, and its interest can be itemized. After payoff the escrow's property tax and insurance continue as ownership costs.",
      "The home and each other property are taxed at their own place's property-tax rate every year you own them, wherever you live, on the assessed value (market value times the assessed ratio). The homeowner exemption applies only in years you live at the home.",
      "Property tax is counted once: an escrow property tax you enter is the home's bill and replaces the calculated one.",
      "A “sold in” year sells the property at its then value; the gain is taxed with your other income, and the net proceeds go into an account.",
      "A rented property adds net rental income, taxed as ordinary income.",
      "At death an unsold property passes to the heirs at market value.",
    ],
    sourceKey: "salt",
    simplifications: [
      "No 1031 exchanges, no replacement housing and no foreign tax on a sale gain.",
      "Short-term rentals and depreciation on the home are not modelled.",
    ],
  },
  assumptions: {
    body: [
      "Inflation and the four fixed returns drive the main projection: every year each balance grows by its asset mix of these rates.",
      "Spending, tax-rule thresholds and property values rise with inflation. Health costs you enter rise with the health inflation rate when you set one.",
      "Rule tables for future years are indexed from the last verified year and marked as projected.",
      "The Market risk tab (Monte Carlo) replaces the fixed returns with a market model and a seed.",
    ],
    simplifications: [
      "One rate per asset class, the same every year.",
      "These are assumptions, not forecasts.",
    ],
  },
  estate: {
    body: [
      "The plan estimates what your heirs receive after tax at the end of the projection or at a death year you set.",
      "Heirs' income and filing status set the tax they pay when they draw inherited IRAs and plans over the 10-year rule.",
      "A surviving spouse can treat inherited accounts as their own; later years are taxed as single.",
      "Unsold properties and taxable accounts pass at market value with a step-up in basis.",
    ],
    sourceKey: "step_up",
    simplifications: [
      "Heir tax is estimated and discounted; it is not a will or trust plan.",
      "State inheritance tax comes only from location profiles that carry it.",
    ],
  },
  spending: {
    body: [
      "Annual spending is what the household wants to spend in today's dollars; it rises with inflation unless you untick that.",
      "One-time items are added on top in the year you give.",
      "The spending strategy (fixed, guardrails, percentage rules) is chosen on the Spending tab of the plan page, under More options.",
      "Spending decides how much is needed; the tax engine decides which accounts pay for it.",
      SPENDING_NOTE,
    ],
    simplifications: [
      "Spending is a single total, not categories.",
      "Medical costs are entered on the Health tab and added to this.",
    ],
  },
};

/** "Why this number?" text for the Overview KPIs: two to four plain sentences each, shown next to
 * the plan's own trace lines for the most relevant year (see why.ts). */
export interface WhyEntry {
  body: string[];
  /** A key of HELP_SOURCES. */
  sourceKey?: string;
}

export const WHY: Record<string, WhyEntry> = {
  net_to_heirs: {
    body: [
      "This is what is left for your heirs after the last year of the projection.",
      "It takes the balance of every account, subtracts estate tax and any inheritance tax, and then the income tax your heirs would pay when they withdraw pre-tax money.",
      "Other assets usually pass with a stepped-up value, so most of the tax falls on pre-tax balances.",
    ],
    sourceKey: "step_up",
  },
  ending_balance: {
    body: [
      "This is the total of all your accounts at the end of the last projected year, before anything is taken out for heirs.",
      "Each year it grows by the assumed return and by contributions, and shrinks by withdrawals for spending and tax.",
      "A balance near zero long before the last year means the plan runs short.",
    ],
  },
  lifetime_tax: {
    body: [
      "This adds up the income tax the plan pays in every projected year, in the dollars of each year: federal tax (with the net investment income tax and the 10% additional tax), plus state and local income tax, less the foreign tax credit. The federal part is shown beneath.",
      "Each year's tax comes from the income the plan creates: wages, Social Security, required withdrawals, and what is taken out of pre-tax and taxable accounts.",
      "Strategies such as Roth conversions move tax from later years to earlier ones, so compare this number across strategies rather than reading it alone.",
    ],
    sourceKey: "tax_table",
  },
  cliff_costs: {
    body: [
      "The income-cliff effect is how much of your health care cost was caused by income crossing a line, rather than rising a little at a time.",
      "It is the ACA premium credit lost when income passes the limit, plus the Medicare premium surcharge (IRMAA), which is set by income two years earlier.",
      "Both are already inside Health care (the ACA premium after credit and the Medicare premiums), so this figure is never added to a total.",
      "Keeping income just under a line in those years can lower it.",
    ],
    sourceKey: "aca_credit",
  },
  social_security: {
    body: [
      "The start year for each person is the claiming year you chose, and the total adds every year of benefits in the projection.",
      "Each benefit is reduced for claiming before full retirement age and raised for claiming later.",
      "Part of the benefit can be taxable, depending on your other income that year.",
    ],
    sourceKey: "social_security_rules",
  },
  first_rmd: {
    body: [
      "Required minimum distributions are withdrawals you must take from pre-tax accounts once the owner reaches a set age.",
      "The first RMD year is the calendar year that happens for the first account owner, and the age depends on the year of birth.",
      "Each RMD counts as taxable income, so large pre-tax balances can push income up in that year.",
    ],
    sourceKey: "rmd",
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
  "Person",
  "From year",
  "To year (blank: end)",
  "Heir name",
];

export function sourceUrl(key: string | undefined): string | null {
  const path = key ? HELP_SOURCES[key] : undefined;
  return path ? `https:${"//"}${path}` : null;
}
