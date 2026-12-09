# Build brief: Retirement & Tax Planner (self-hosted)

## 1. Purpose
A private planning tool that answers one question well: **across the rest of our lives, which mix of
account withdrawals, Roth conversions, Social Security timing and mortgage payoff leaves the most after-tax
money, for us and for our heirs, without tripping an income cliff?** It projects year by year, compares
scenarios side by side, and shows the math behind every number.

## 2. User and setting
- One user (Cory), planning for a married couple. Single-user app, no sharing.
- Runs in one Docker container on a home server (Docker Compose; OlaresOS is the expected host). Reached over the LAN or a private tunnel.
- All figures are typed in by hand. No bank links, no market feeds, no outbound network calls.

## 3. Version 1 features

### 3.1 Inputs (all persisted, all editable later)
- **Household:** both people's birth dates, filing status, life expectancy assumption per person, a location timeline (which retirement location applies in each year range).
- **Accounts:** any number, each with type (pre-tax 401k/403b/457, Roth 401k, after-tax 401k sub-account, traditional IRA, Roth IRA, HSA, taxable brokerage, cash), owner, balance, cost basis (taxable), contribution plan, asset mix, expected return and volatility.
- **Income:** wages by year range, foreign earned income (with FEIE and housing-exclusion eligibility by year), pensions, rental, other.
- **Social Security:** each person's PIA (from their SSA statement), candidate claiming ages, spousal and survivor logic.
- **Never claim Social Security** (plan-level checkbox, `never_claim_social_security`, schema 15): the plan runs as if no Social Security is ever paid to anyone, including spousal and survivor benefits. The entered PIAs and claim ages stay saved and are only ignored, so unticking restores them. Claiming-age options (recommendation decision, lever, comparison, optimizer `optimize_claiming`) report not applicable while it is on. A benefit haircut percentage (a partial cut instead of none) is a possible follow-up and is not built.
- **Claim at 62 and reinvest** (plan-level checkbox, `ss_claim_early_reinvest`, schema 16; exclusive with never-claim): everyone with a PIA is projected as claiming at 62y0m (a copy in `project_fixed`; the saved claim ages stay). The household cannot spend the benefit: each year the benefit paid, minus the federal and local income tax it causes (tax with the benefit in income minus the same year's tax without it, same other income and withdrawals), is deposited at year end in a ring-fenced taxable account the projection adds (`ss-reinvest`, "Social Security reinvestment"; owner taxpayer, balance 0 at the start) with basis equal to the deposit. Every withdrawal policy (`withdrawal_order.py`, "reserve" tier) draws it only after all other accounts, including penalized pre-tax and Roth money, and only for the true shortfall; it is excluded from bracket-fill/cap-fill rooms, the gain harvest, Roth-conversion sources and the surplus target; a last-resort sale realizes gain on average-cost basis; it is in the gross estate with the normal step-up. Its asset mix is `ss_reinvest_asset_mix` (schema 17; None mirrors the first taxable account's mix and yields, else 60/40). The old requirement of a brokerage or cash account is gone. Spending is funded from the other accounts. Trace step `ss_reinvest` shows gross, earnings-test withheld, tax caused, net. Earnings test (`earnings_test`, only while the setting is on): $1 per $2 over `social_security.earnings_test_exempt.under_nra_annual` before the FRA year; $1 per $3 over `year_reaching_nra_annual` in the FRA year, on wages prorated to the months before the FRA month; none after. v1: withheld benefits are lost (no FRA recalculation), so results are conservative. Comparison: `POST /api/strategies/early-claim-compare` and the "Compare: claim at 62 and reinvest vs spend directly" section (balances at the primary person's 75/85/95 nominal and real, plus "of which reinvested Social Security", per-year series, lifetime federal tax, shortfall years, breakeven age = first age B >= A from the first year they differ, plus the age the baseline overtakes). Claim-age tools while the setting is on (`SS_EARLY_LOCKED`, "claim age is locked to 62 by the early-claim setting", next to `SS_OFF`): lever `delay_social_security` rows, `compare_claiming` and `cumulative_social_security` (empty), recommender `social_security:*` decision specs and the optimizer's claim-age outers (`optimize_claiming` ignored, reason surfaced) are not applicable and run no claim-age projections. The comparison chart draws the totals plus a dashed "of which reinvested Social Security" series from per-year `early_reinvested(_real)`. Not built: haircut, spousal/family-maximum benefits, FRA recalculation, stored-version comparison.
- **Field help in the UI:** a "?" on every input (short plain-English text with units and a source link taken from the URLs already cited in `rules/`), a collapsible "How this works" note per input tab, plan-level switches in the Active strategy bar (state of domicile on the Locations tab), and rarely edited fields folded into remembered "Advanced" sections. All text lives in `web/src/help.ts`; it is a high-level aid for an estimator, not a statement of tax law.
- **Repeating items in the UI** (accounts, other properties, one-time spending, heirs, location timeline): a compact summary table with Edit / Duplicate / Delete (+ Undo), and a side drawer that edits the item live. The mortgage is a single item and stays a form.
- **Mortgage:** balance, rate, payment, remaining term, extra-payment or lump-sum payoff options, and which account a payoff would draw from.
- **Spending:** baseline annual spending, one-off goals (e.g. a house purchase), inflation assumption.
- **Health coverage by year:** employer, ACA marketplace, Medicare, other. Household size for FPL tests.
- **Estate:** heirs, their assumed marginal tax rate, and whether the goal weight is "maximize our spending" vs "maximize what heirs get after tax".
- **Assumptions:** inflation, return scenarios (deterministic and Monte Carlo), tax-law scenario (current law vs a user-edited future).

### 3.2 Engine
- Year-by-year projection from today to the last survivor's assumed death.
- Federal income tax: ordinary brackets, standard/itemized deduction (mortgage interest, SALT), qualified dividends and long-term gains stacked on top, 3.8% NIIT, taxation of Social Security benefits (provisional income), age-based deductions where current law has them.
- **FEIE:** exclusion and housing exclusion with the stacking rule (remaining income taxed at the rate it would bear with the excluded income included). Flags that excluded income can't fund IRA/Roth contributions. Foreign tax credit as a simple input in v1.
- Early-withdrawal penalties and exceptions (59½, rule of 55, 72(t)); Roth five-year rules; RMDs by birth year.
- **Cliffs and thresholds**, each computed on its own MAGI definition:
  - ACA premium tax credit (MAGI adds back excluded foreign income, tax-exempt interest and untaxed SS), with the subsidy cliff modelled from the rules table so it follows whatever Congress does.
  - Medicaid eligibility by FPL percentage (expansion vs non-expansion state).
  - Medicare IRMAA tiers with the two-year lookback (income at 63 sets premiums at 65).
  - Bracket edges, the 0% gains bracket, NIIT threshold, SS taxability thresholds.
- State tax: pluggable module; v1 ships "no state tax" plus one flat-rate-with-brackets state. Foreign residence tax as a flat-rate input.

### 3.2-bis Leftover income (explicit, never implied)
- While someone works, the year's income after tax, contributions and planned spending is **spent** and reported as extra spending ("Leftover spent"). The entered budget is a floor; withdrawals cover any gap. Investing more is a yearly contribution on an account.
- When nobody works, a surplus is spent ("Surplus spent") unless the plan's **Reinvest surplus** setting names a brokerage or cash account.
- Sale proceeds (home, properties) are spendable in the sale year unless the sale names a brokerage or cash account (and optionally a share) to reinvest in.
- Roth-conversion tax is paid from withdrawals unless the option says this year's working leftover pays it first.
- Every deposit made because of one of these options is reported by source (surplus, sale proceeds, Social Security) in the rows, the trace and the summary. README "Implicit money movements" lists every place the engine can move money into an account and its control.

### 3.2a 401k Roth split and withdrawal mapping
- Each 401k (and 403b/457) takes a **Roth percentage** of employee contributions, set per year range (e.g. 40% Roth, 60% pre-tax), plus separate settings for the employer match (pre-tax by default, Roth if the plan allows) and after-tax contributions. Plan features are checkboxes set when the account is created: allows after-tax contributions, allows in-plan Roth conversion (or in-service rollover), and allows Roth employer match. The mega-backdoor strategy is offered only on accounts with the first two ticked.
- The engine tracks each account as sub-balances by tax source: pre-tax, designated Roth (contributions and earnings, with its own five-year clock), and after-tax (basis and earnings). Each grows at the account's return.
- A withdrawal names the sources it draws from, or follows a policy (e.g. pre-tax first up to a bracket edge, then Roth). Where a plan forces pro-rata distributions, the engine applies the pro-rata rule.
- Tax on each withdrawal comes from its source: pre-tax is ordinary income; qualified Roth (after 59½ and five years) is tax-free and stays out of MAGI; non-qualified Roth earnings are taxable and may be penalized; after-tax basis comes out tax-free.
- Rollovers keep the mapping: pre-tax to traditional IRA, Roth to Roth IRA (noting the Roth IRA's own five-year clock), after-tax basis to Roth IRA.
- The year table shows withdrawals split by source, with the tax and MAGI effect of each.

### 3.2b Early retirement before 59½
- Retirement date per person is an input and can be any age; the projection handles the gap years to 59½, to Medicare at 65 and to Social Security.
- Access paths modelled, each with its own rule and a warning when a withdrawal would be penalized:
  - Taxable brokerage (gains taxed, no penalty).
  - Roth IRA contribution basis (tax- and penalty-free any time), and converted amounts after their own five-year seasoning (the Roth conversion ladder).
  - Rule of 55: penalty-free withdrawals from the 401k of the employer left in or after the year turning 55 (50 for qualifying public-safety workers); that plan only, not IRAs.
  - 72(t) substantially equal periodic payments, with the IRS calculation methods and the lock-in period.
  - HSA for qualified medical costs, and cash reserves. While its owner still works, an HSA can be capped to pay only part (even none) of the household's medical expenses (`hsa_medical_while_working`, today's dollars, indexed like the medical expenses, at most the medical expenses in total); the rest is paid from income and the HSA stays invested. In the retirement year the cap is cut pro rata (medical - (medical - cap) x share of the year worked); after retirement the HSA pays as before. "While working" follows the owner's work years. Empty means no cap.
- The 10% additional tax applies to any early withdrawal no exception covers, shown as its own line.
- A **bridge** strategy builds the gap-year plan: which sources fund each year until 59½, sized to keep MAGI inside the ACA-subsidy and Medicaid-safe band, with conversions that start the ladder.
- Scenario comparison adds retirement age as a variable (e.g. 52 vs 55 vs 60), penalties paid, and years the bridge runs short.

### 3.2c Retirement locations
Locations are data you edit, not code. A scenario has a **location timeline** (e.g. Stuttgart to 2030, Sulmona 2031–2040, McCall after), so moves can be compared as well as single places.

Each location profile holds:
- **Identity:** name, country, region, currency, and whether US-resident rules (ACA, Medicaid, state tax) apply.
- **Local income tax by income type:** wages, pre-tax 401k/IRA distributions, Roth distributions, Social Security, pensions, interest and dividends, capital gains, Roth conversions. Each type takes a bracket table, a flat rate, or exempt.
- **Special regime:** optional flat rate on foreign-source income, duration in years, start year, post-regime settings, and eligibility checks shown as a checklist you tick (e.g. years non-resident before moving, town population limit).
- **Treaty settings:** for each income type, which country taxes it first and whether local tax can be credited against US tax (full, partial, none). US tax is always computed, since US citizens are taxed on worldwide income.
- **Asset and property taxes:** yearly percentage on foreign financial assets, foreign property tax, local property tax on the home.
- **Other owned properties** (a plan-level list, not a profile field): each property names the location profile it sits in and is taxed at that profile's `home_property_rate` x its indexed value every year it is owned, wherever the household lives (a McCall lot while resident in Stuttgart). Rules: the property's own location rate (not the residence's), no homeowner exemption (it is not the primary residence), not waived by a special regime (a US-state tax, not a foreign-asset tax), USD (a rate times a US-dollar value, no FX). A rented property with no rent entered is not taxed here and says so in its trace (with `monthly_rent` set it is taxed, see below); a sold property stops being taxed from `sold_year`. The per-property amount is the `property_tax:<id>` step in each year's "show the math" trace and the total is in the year's asset taxes. A property in the same place as the `home` gets a trace note each year ("if it is the same property, remove it so it is not taxed twice"); amounts are unchanged, so a true duplicate is still charged twice until you remove it. Property tax on properties in US profiles counts toward next year's SALT deduction (the cap applies); foreign property tax does not (IRC 164(b)(6)). With no location timeline (or before it starts) no other local tax runs, but owned properties and the domicile state still owe theirs. **Estate:** a property owned at a death (not sold on or before that year; rented ones count) is part of the estate at its indexed market value, passed on by the home's rule (half to the surviving spouse at a first death, all to the heirs at the last), with a step-up in basis (no income tax on the gain) and a note line in the death event; USD as entered. **Assessed value:** `assessed_ratio` (default 1, schema 18) on each property and on the home sets the tax base = market value x ratio; for the home the ratio is applied before the homeowner exemption and cap and before the foreign-property rate; the estate always uses market value. **Sale and rental (schema 19):** a property or the home with a `sold_year` is sold at its indexed value: gain = price - selling costs (default 6%) - cost basis (today's dollars, not indexed; blank = start value); the home's gain is reduced by the IRC 121 exclusion (250k / 500k joint, primary residence only, 2-of-5-year test not checked); the taxable gain is long-term gain in the ordinary federal computation (same path as brokerage gains: stacking, NIIT, state, MAGI cliffs), a loss is not taxed or carried, and the net proceeds (after the tax the sale causes) go into the chosen taxable or cash account with basis equal to the amount; no replacement housing, no 1031, no foreign tax on the gain. A rented property with `monthly_rent` pays property tax and has net rental income = rent x 12 x (1 - vacancy) - expenses - property tax - straight-line depreciation (27.5 years, full-year convention, building share 80% by default): ordinary Schedule E income, not earned income, net investment income for NIIT; the cash lowers withdrawals; a loss is limited by the IRC 469(i) allowance ($25,000 phasing out between prior-year MAGI of $100k and $150k), the rest carried and released when the last rental is sold; at sale, depreciation taken is taxed as ordinary income (no 25% slice). Not built: the German Spekulationssteuer and Idaho-source treaty coordination on the gain, foreign tax on rent, short-term rentals, home depreciation, and the `foreign_property_rate` naming (it taxes the `home` at the residence's rate while living abroad; it does not apply to these properties).
- **State of domicile** (plan-level, `domicile_state_id`, a `us_resident` profile in the plan; blank = none): a US state taxes its domiciliaries on all income wherever earned, so while the household lives in another profile (Stuttgart) the domicile state's income tax still runs. The engine calls the same local-tax computation with the domicile profile (USD, no regime, assets, home or health) on the year's income and adds only its income tax, as the `domicile_income_tax:<id>` step in the "show the math" trace. No credit is given for German tax: Idaho Code 63-3029 credits only income tax paid to another STATE (Rule 700 excludes city and county taxes), so the German-tax credit against Idaho is zero; the US foreign tax credit against federal tax is unchanged. Social Security is exempt in Idaho. The tax counts toward next year's SALT deduction. A domicile profile with no tax table is flagged unknown, never zero. Leave it blank if non-residency has been established.
- **Health:** coverage type and cost (ACA premium and subsidy, Medicare and IRMAA, statutory insurance as a percentage of income, or private premium by age).
- **Living costs:** spending multiplier or line-item overrides against the baseline, plus housing (rent, or a purchase entered as a one-off goal).
- **Inheritance tax** in that country for heirs, with exemptions by relationship.
- **FX:** EUR/USD assumption and a volatility setting for Monte Carlo.

Example profiles to seed. Every value gets verified against an official source before use; these are starting points, not facts the app relies on.
1. **McCall, Idaho:** US-resident rules on (ACA, Medicaid, Medicare). Idaho flat income tax (5.3% after the 2025 cut), Social Security exempt, 401k and IRA withdrawals taxed. Valley County property tax.
2. **Sulmona, Abruzzo (7% regime):** Italian flat 7% on foreign-source income for ten years in place of normal Italian income tax, with the foreign-asset and foreign-property taxes waived under the regime. Personal conditions to track: not Italian-resident for the prior five years, foreign pension income, and residence in the town. Sulmona is in the 7% zone. After ten years the profile switches to normal Italian progressive tax. Italian inheritance tax for heirs.
3. **Stuttgart, Germany:** German progressive income tax on worldwide income, flat tax on capital income (Abgeltungsteuer), and treaty treatment of US 401k, IRA, Roth and Social Security set per income type (German treatment of Roth flagged to verify). Statutory or private health insurance cost. German inheritance tax, which can reach worldwide assets when the decedent or heir is resident.

Outputs: the same plan side by side in each location or timeline, with lifetime US tax, lifetime local tax, foreign tax credits used, health costs, living costs, after-tax value to heirs (including local inheritance tax), and how location changes the best Roth conversion and Social Security choices.

### 3.2d Market modelling and withdrawal strategies (in v1)
Return models, chosen per scenario:
- **Fixed:** one return and inflation rate per asset class, for quick, readable runs.
- **Monte Carlo:** correlated annual returns for each asset class (stocks, bonds, cash, real estate as entered), with inflation and EUR/USD as random series too. Options for fat tails (Student-t) and bear-market shocks. Seeded, so any run can be reproduced.
- **Historical:** replays real annual sequences from a bundled dataset (each starting year in turn, e.g. a 1966 or 2000 retiree), plus a block-bootstrap mode that resamples historical years. The dataset ships in the image with its source; no live feeds.
- **Stress tests:** a bad sequence in the first years of retirement (sequence-of-returns risk), a high-inflation decade, and a weak-dollar decade for euro spending.

Withdrawal strategies. Each sets how much to spend; the tax engine then decides which accounts it comes from.
- **4% rule:** 4% of the starting portfolio, then the same inflation-adjusted amount each year; rate editable.
- **Constant percentage:** a fixed percentage of each year's balance.
- **Bucket strategy:** cash bucket (e.g. 2 years), bond bucket (e.g. 5–8 years) and growth bucket, with editable sizes and refill rules (refill from growth only after up years, or on a schedule).
- **Guardrails (Guyton-Klinger):** raise or cut spending when the withdrawal rate drifts outside upper and lower bands.
- **Floor and ceiling:** a percentage of the balance, bounded by a minimum and maximum real spend.
- **VPW (variable percentage withdrawal):** rate set by age and asset mix.
- **RMD-based:** spend by the IRS life-expectancy divisor.
- **Essentials vs discretionary:** guaranteed income (Social Security, pensions) covers essentials, and the portfolio funds discretionary spending, which flexes.

Results for each strategy and return model:
- Success rate (never runs out), median and 10th-percentile ending balance, and after-tax value to heirs by percentile.
- Spending stability: how often and how deep spending cuts go, and the lowest real spend in any year.
- Fan charts of balance and spending over time, and a worst-10% table.
- Strategy combinations side by side, e.g. buckets with Roth conversions in Sulmona vs the 4% rule in McCall.

### 3.2e Recommendations for each scenario
Every scenario ends with two recommendations. Each is ranked from candidates the engine actually ran on the same return paths, and shows the reason, the runner-up and how close it was.

**While working (accumulation):**
- Contribution split for each 401k: pre-tax vs Roth percentage, whether to use after-tax with conversion (only where the account's checkboxes allow it), and how much to send to IRA, HSA or brokerage instead.
- Where each asset class should sit (asset location): e.g. bonds in pre-tax, growth in Roth, tax-efficient funds in taxable.
- Overall stock/bond mix and a glide path toward the retirement date, at the asset-class level.
- The brokerage balance needed by the retirement date to fund an early-retirement bridge to 59½.
- Mortgage: keep, prepay or plan a payoff date.

**While not working (decumulation), for each location in the timeline:**
- Withdrawal strategy (4%, buckets, guardrails and the rest) and its settings, e.g. bucket sizes for that location's spending in its currency.
- Account withdrawal order each year and the Roth conversion schedule under that location's tax, e.g. converting heavily during Sulmona's 7% years vs holding off in Stuttgart.
- Social Security claiming age for each person.
- Cliff targets for that location: ACA and IRMAA limits in McCall, health-insurance contribution effects in Stuttgart.

How it ranks: you set weights on what matters (lifetime after-tax spending, success rate, spending stability, value to heirs, worst-case outcome). The engine searches the candidate grid, re-ranks whenever inputs change, and stores each recommendation with its inputs snapshot, so you can see how the advice shifted over time. Recommendations are planning estimates, not personalised financial advice.

### 3.2f Required minimum distributions
- **Start age by birth year**, from the rules table (currently 73, or 75 for those born 1960 or later). Option to delay the first RMD to April 1 of the next year, with the double-RMD year that causes shown.
- **Divisors:** Uniform Lifetime Table by default; Joint Life and Last Survivor table when the spouse is sole beneficiary and more than 10 years younger.
- **Which accounts:** pre-tax 401k/403b/457 and traditional IRA. Roth 401k and Roth IRA have no lifetime RMDs. The after-tax 401k sub-balance is included, with basis coming out tax-free pro rata.
- **Still-working exception:** no RMD from the current employer's plan while working (checkbox on the account; not for 5% owners or IRAs).
- **Aggregation:** IRA RMDs may be taken from any IRA; each 401k's RMD comes from that plan.
- **Ordering:** the year's RMD is taken before any Roth conversion, and the RMD itself can't be converted.
- **Missed RMD:** excise tax from the rules table, with the reduced rate if corrected in time.
- **QCDs:** from IRAs only, from age 70½, up to the indexed annual limit. They count toward the RMD and stay out of AGI and MAGI. Input: yearly giving amount.
- **Survivor years:** the surviving spouse can treat the account as their own; RMDs continue while taxed at single-filer rates after the year of death.
- **Heirs:** spouse rollover vs inherited IRA; non-spouse heirs follow the 10-year rule, with annual RMDs in years 1–9 when the owner died after their RMD start date; eligible-designated-beneficiary exceptions as an input per heir.
- **Abroad:** the RMD amount follows US rules wherever you live; the location profile decides local tax on it.

Outputs and planning:
- Projected RMD per account per year, and the share of spending it covers.
- Flags for years when RMDs push income past a bracket edge or IRMAA tier, or make more Social Security taxable.
- The Roth conversion optimizer counts future RMD tax, so it can recommend conversions before RMD age to shrink later RMDs, including converting more during low-tax location years (e.g. Sulmona's 7% years).
- Recommendations may include a QCD amount where giving is entered.

### 3.3 Strategies to compare (each a scenario the user can save, clone and edit)
1. **Max 401k + live off brokerage:** max pre-tax (or Roth, or after-tax/mega-backdoor) 401k while working or bridging, spend from taxable, realizing gains with basis tracked. Compare against contributing less and investing in taxable.
2. **Roth conversions:** fixed amount, fill-to-bracket, or fill-to-threshold (stay under the next IRMAA tier, the ACA cliff or Medicaid line, or a chosen bracket). Optimizer picks the per-year amount that minimizes lifetime tax plus cliff costs.
3. **Mortgage payoff:** keep, accelerate, or pay off from a chosen account. Shows the effect on required withdrawals, AGI, ACA/IRMAA, lost interest deduction and opportunity cost.
4. **Social Security timing:** each claiming age 62–70 per person, including "claim early and invest the benefit" vs "delay", with survivor benefit effects and break-even under each return scenario.
5. **Inheritance:** after-tax value to heirs, counting step-up in basis on taxable, the 10-year rule on inherited IRAs at the heirs' rate, and tax-free inherited Roth.

### 3.4 Outputs
- Scenario comparison table: lifetime federal tax, lifetime cliff costs (lost subsidy, IRMAA surcharges), ending net worth, after-tax value to heirs, years of shortfall, success rate (Monte Carlo).
- Year-by-year table per scenario with expandable "show the math" trace for each figure.
- Charts: balances by account type, taxable income vs bracket and cliff lines per year, conversion amounts, SS cumulative benefits.
- "Near a cliff" warnings: any year within a chosen dollar margin of a threshold.
- Export: full plan as JSON (re-importable), results as CSV.
- Issues fly-out: the header issues button opens a right-side, non-modal panel listing every validation error and projection warning in plain words ("Fix these first" / "Heads up"), each error with a Go to field link; the button's count equals the rows; input tabs carry no error badges.
- Budget and Market panel on every plan page: spending and the inflation/return assumptions can be nudged in place (it replaces the Spending and Assumptions input tabs and also holds the one-off spending items and the explainers; it opens itself when a field is invalid), with the net-to-heirs change against the saved version and a reset to it.

## 4. Out of scope for v1
- Live prices, account aggregation, any external API.
- Multi-user, sharing, mobile app.
- Complete German or Italian tax codes; locations are parameter-driven models (see 3.2c), not full foreign tax engines.
- Estate tax beyond a simple federal exemption check; trusts.
- Picking individual securities or funds; recommendations stay at the level of account type, contribution split, asset mix and withdrawal plan.

## 5. Platform and stack
- **Backend:** Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2 + Alembic, SQLite on a mounted volume.
- **Engine:** pure Python package with no I/O, fully unit-tested; can later run from a CLI or notebook.
- **Frontend:** React + TypeScript + Vite, TanStack Query, Recharts. Built in the image and served by FastAPI.
- **Deploy:** single image, multi-stage Dockerfile, `compose.yaml` with one volume (`/data`), one port, a healthcheck, runs as non-root.
- **Access:** single-user password login (argon2 hash supplied by env var), session cookie. No other auth.

## 6. Data and persistence
- Tables: `household`, `person`, `account`, `income_stream`, `mortgage`, `spending_item`, `coverage_period`, `assumption_set`, `scenario`, `plan_snapshot`, `result_cache`.
- Every save of inputs writes a **snapshot** (timestamp + note), so a plan can be rolled back or compared to how it looked last quarter.
- Results are recomputed from inputs + rules; cached by a hash of both.
- Backup = copy one SQLite file, plus JSON export/import in the UI.

## 7. Tax rules as data
- `rules/<year>.yaml` per tax year: brackets, standard deduction, LTCG brackets, NIIT thresholds, SS taxability thresholds, FEIE and housing limits, FPL tables, ACA applicable-percentage table and cliff setting, IRMAA tiers, RMD uniform table and start ages, contribution limits, SS bend points.
- Each value carries a source URL and verified date; unknown values stay null and block the run with a clear message.
- Future years are indexed from the last verified year and labelled "projected".
- A "law scenario" lets the user override any value (e.g. enhanced ACA subsidies return, brackets change).

## 8. Constraints
- No outbound network at runtime (enforced: CSP blocks external origins; tests fail on any socket open from the engine).
- Data at rest stays on the host volume; no logging of financial values at info level.
- A full deterministic projection of 5 scenarios over 40 years runs in under 2 seconds; 1,000-path Monte Carlo under 30 seconds.
- Every page usable at 1280 px wide; mobile is nice-to-have.

## 9. Acceptance criteria for v1
1. `docker compose up` on a clean host gives a working app at the configured port with login.
2. Entering the same household twice through the UI and through JSON import gives identical results.
3. Federal tax for at least 10 golden test households matches hand-worked or IRS-example results to the dollar.
4. Cliff boundary tests pass at threshold −1, =, +1 for ACA, Medicaid, IRMAA, NIIT and SS taxability.
5. The Roth-conversion optimizer, given a "stay under IRMAA tier 1" constraint, never produces a year that breaches it in the projection.
6. FEIE stacking matches the IRS Foreign Earned Income Tax Worksheet for a worked example.
7. All five strategies in 3.3 can be built, saved, cloned, edited and compared side by side.
8. Editing any input, closing the browser and returning shows the edit; the previous snapshot is still listed.
9. Every number in the year table expands to its formula and the rule values used.
10. A 401k with a 40% Roth split produces sub-balances that sum to the account, and a post-59½ withdrawal from the Roth source adds nothing to AGI or MAGI while the pre-tax source adds its full amount.
11. A plan retiring at 52 funds every year to 59½ without penalty when the bridge covers it, and shows the 10% additional tax as its own line when it doesn't; rule-of-55 withdrawals are allowed only from the qualifying plan.
12. Conversion-ladder amounts become penalty-free exactly five tax years after conversion.
13. You can add a new location profile from scratch in the UI, with no code change, and use it in a scenario. *(Also by AI chat: the UI gives a self-contained prompt and the JSON schema; a pasted reply is checked and repaired with safe defaults, AI values are stored as unverified, and the profile is created from the editor. See README "Adding a place".)*
14. The same plan compared across McCall, Sulmona and Stuttgart shows US tax, local tax, credits, health and living costs as separate lines for each year.
15. When a special regime's duration ends, the profile switches to its post-regime tax settings in the right year.
16. The 4% rule on fixed returns matches a hand calculation, and the same Monte Carlo seed gives identical results twice.
17. Each withdrawal strategy can be picked, edited and compared against the others on the same return paths.
18. A historical replay from a chosen start year uses that year's actual returns and inflation from the bundled dataset, with the dataset's source shown.
19. Unticking "allows after-tax contributions" on a 401k removes the mega-backdoor option from that account's candidates and recommendations.
20. Each scenario shows a working-years recommendation and a retirement recommendation for each location, each with its reason, the runner-up and the score gap.
21. Changing the weights or any input and re-running updates the recommendations, and the earlier recommendation stays listed with its snapshot.
22. RMDs start in the right year for each birth year in the rules table, and a delayed first RMD produces two RMDs in the following year.
23. Roth 401k and Roth IRA balances never generate a lifetime RMD; a pre-tax 401k with the still-working box ticked doesn't either until the retirement year.
24. A QCD reduces the IRA's taxable RMD dollar for dollar up to the limit, and AGI drops by the same amount.
25. In a year with both an RMD and a Roth conversion, the RMD is satisfied first, and the conversion is never taken from the RMD amount.
26. An inherited IRA left by an owner past their RMD start date has annual RMDs in years 1–9 and is empty by the end of year 10.

## 10. Defaults I chose (change any of them)
- Married filing jointly, two people.
- Retirement location: a timeline of editable location profiles, seeded with McCall, Sulmona and Stuttgart. ACA and Medicaid apply only in years at a US location.
- "Maxing 401k after tax" read as both: maxing the pre-tax/Roth 401k and the after-tax (mega-backdoor) option, compared against investing in taxable instead.
- Python + React, SQLite, one container, password login.
- App shell: a fixed overview header (live headline figures, status, saved state) on every plan page, and a left sidebar with INPUTS and RESULTS groups instead of tab strips; one group's panel shows at a time, and the sidebar is a drawer under 900 px.
- Guided new plan: a skippable six-step wizard (`#/new`: household, accounts, income and Social Security, spending, assumptions, review) built from the editor's field components; the draft lives in `sessionStorage` and nothing is saved until "Create plan"; "New plan from sample" stays.
- Overview (default results page: funded banner, KPI cards, one chart, top issues, deltas versus the saved version while unsaved) and a printable Plan summary of all inputs with a list of the changes since the saved version.

## 11. Open questions to settle before or during the build
1. Settled: Sulmona is in the 7% zone.
2. Settled: after-tax contributions and in-plan Roth conversion are checkboxes on each 401k account.
3. Settled: Monte Carlo, historical replays and the withdrawal-strategy library are in v1.

## 12. First build steps (in order)
1. **Scaffold:** repo layout from CLAUDE.md, Makefile, ruff/mypy/pytest, Dockerfile + compose with a hello-world FastAPI and built React shell. Prove `docker compose up` works.
2. **Rules schema:** YAML schema + loader + validation for one verified tax year, with sources. Fail loudly on nulls.
3. **Federal tax core:** ordinary + LTCG/QD stacking + NIIT + SS taxability, with golden tests.
4. **FEIE module** with stacking and housing exclusion, golden test against the IRS worksheet.
5. **Accounts and one-year step:** account types, 401k pre-tax/Roth/after-tax sub-balances with the Roth split, growth, basis tracking, withdrawals mapped to their tax source, RMDs (start age, divisor tables, still-working exception, aggregation, QCDs), penalties and early-access exceptions (rule of 55, 72(t), Roth basis and ladder).
6. **Multi-year projection** for one scenario with a baseline withdrawal order; year table in the UI. Build it on a return-path interface so the same projection later runs on fixed, historical or Monte Carlo paths.
7. **Persistence:** DB models, Alembic migrations, input forms, snapshots, JSON export/import.
8. **Cliffs:** ACA, Medicaid, IRMAA with lookback; boundary tests; near-cliff warnings.
9. **Strategies:** SS claiming, mortgage payoff, 401k vs brokerage, Roth conversion policies; then location profiles (local tax by income type, special regimes, treaty credits, health, living costs, FX) and location-timeline comparison.
10. **Optimizer** for Roth conversions under constraints; scenario comparison view and charts.
11. **Inheritance** after-tax value to heirs, including inherited IRA RMDs under the 10-year rule.
12. **Monte Carlo** engine (correlated returns, inflation, FX), historical replay and bootstrap from the bundled dataset, stress tests, the withdrawal-strategy library (4%, constant %, buckets, guardrails, floor and ceiling, VPW, RMD-based, essentials vs discretionary), and success, percentile and spending-stability outputs. Then the recommendation engine: a working-years plan and a retirement plan for each location, for every scenario.

Each step ends with tests green and the app still running in Docker.

*Results are estimates for planning; check decisions with a tax professional.*
