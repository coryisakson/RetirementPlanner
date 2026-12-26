# Settings placement audit

Report only: nothing here was moved beyond the three moves already made (state of domicile to the
Locations tab, the Social Security and surplus switches to the Active strategy bar, the ACA cliff law
scenario to the Active strategy bar). Walked from the source, not a running browser; line numbers are
at the commit that adds this file. Confidence is how sure I am that the control is misplaced and that
the suggested home is better: **high** = clearly off-focus, **medium** = defensible either way,
**low** = noted for completeness.

Each tab's focus, as the UI states it: Household = who and when; Income = wages and Social Security
per person; Health = coverage and cliffs; Locations = where and when you live; Housing = mortgage,
home, other properties; Accounts = balances, contributions, plan features; Estate = heirs and
beneficiaries; Budget and Market bar = spending and return assumptions; Active strategy bar = the
policies that decide how the plan is run.

## Findings

| # | Control (what it does) | Where it is (file:line) | Where it fits better | Confidence |
|---|---|---|---|---|
| 1 | Withdrawal policy and Roth conversion policy are editable in three places: the Active strategy bar, the Strategy output panel (`Withdrawal policy`, `Roth conversions` with amount, ceiling, threshold, ACA target, years), and the optimizer's schedule that overwrites the conversion policy | `StrategyBar.tsx:~215-240`; `StrategyPanel.tsx:218, 255-370`; `OptimizerPanel.tsx:51` (constraints), applied via `onApplied` in `ProjectionPage.tsx:~990` | Keep the one-line pickers in the bar; the detail fields (amounts, ceilings, years, tax source) belong with them in the bar's expanded view, or the Strategy panel should say it edits the same fields. Today both write `scenario.strategy`, so a user can change it from two screens and not know which is "the" place | high |
| 2 | Spending strategy and market model are editable in the bar and again in the Monte Carlo panel (`StrategyFields`, `MarketFields`), including strategy B for comparison | `StrategyBar.tsx:~168, ~260`; `MonteCarloPanel.tsx:783-790` (spending), `:791` (market), `:162` and `:349` (the field groups) | The bar already owns the kind pickers. The Monte Carlo panel should keep run-only settings (paths, seed, stress toggle, compare-with-B) and link to the bar for the shared kind and its parameters. Both write the same fields, so no data is duplicated, but the guardrail/bucket parameters are only reachable in the Monte Carlo panel | high |
| 3 | Household out-of-pocket medical: one of two ways to enter out-of-pocket on the Health tab (the other is by person and phase; the section shows one at a time and entries replace this figure in years where anyone has one), inflated with spending | `HealthCosts.tsx` `OutOfPocketSection` (stored as `spending.medical_annual`) | Beside Annual spending in the Budget and Market bar (`BudgetMarketBar.tsx:~215`) because it feeds `spending`; Health keeps coverage, premiums and cliffs. The Accounts tab links back to Health for the HSA medical spend (`onOpenMedical`), so Health is also where HSA ties in: argue for keeping it there with a note in the Budget bar | medium |
| 4 | Survivor spending share and pension continued to the survivor: how the plan spends after the first death | `EstateFields.tsx:201, 210` | Budget and Market bar (spending) or Household (spouse). Estate is about heirs and account beneficiaries; these two change projected spending and income in the survivor years, not what the heirs receive | medium |
| 5 | Survivor keeps a home for a dependent child and portability election: tax-filing facts for the survivor | `EstateFields.tsx:195, 219` | Fine on Estate (they are estate/filing elections); listed because they sit between the spending fields in finding 4, which makes the block look like one topic | low |
| 6 | Charitable giving inside spending, QCDs from IRAs, harvest 0% gains, and the terminal tax rate on pre-tax money left at the end: tax and estate-valuation assumptions inside the "Strategy" fieldset | `StrategyPanel.tsx:383-418` | Giving belongs with spending (Budget bar); QCD and gain harvesting are withdrawal/tax tactics and fit the bar's expanded view; terminal tax rate is an estate-valuation assumption (Estate tab or Tax law assumptions group) | medium |
| 7 | Inflation and the four fixed returns live in the Budget and Market bar, and the market model picker in the Active strategy bar controls whether those returns are used at all | `BudgetMarketBar.tsx:237-255`; `StrategyBar.tsx:~260` | Acceptable split (values vs model). Worth a hint under the picker: "Fixed uses the returns in the Budget and Market bar" (the glossary already says so) | low |
| 8 | Spending and Assumptions fields exist twice, as `SpendingFields` / `AssumptionsFields` (wizard) and as the Budget and Market bar copies with different labels ("Annual spending" vs "Yearly spending", "Inflation" vs "Inflation rate") | `ScenarioForm.tsx:1186, 1219`; `BudgetMarketBar.tsx:206-255` | One shared component; not a placement problem, but the duplicate labels mean tests and help text can drift | low |
| 9 | One-off spending items, entered in the Budget bar and in the wizard's Spending step (same component, two homes) | `OneOffSpending.tsx:125`; `BudgetMarketBar.tsx:230`; `ScenarioForm.tsx:1210` | Fine: wizard vs editor. Listed so nobody adds a third copy | low |
| 10 | Roth share of my contributions (per-account), and "Employer match goes in as Roth": conversion-like tax-treatment choices edited per account card but stored in the plan's account list | `ScenarioForm.tsx:636, 472` | Accounts tab is right (they are account properties). Not a misplacement; noted because the Roth conversion settings in finding 1 are elsewhere, so "Roth" settings are in three tabs | low |
| 11 | HSA medical spend while working: per-account card control whose value is capped by the plan-level medical expense on Health | `ScenarioForm.tsx:841` (account card), `:976` (Health) | Keep on the account card, but show the plan-level medical amount next to it (it already shows what is left). Per-account control storing a plan-coupled number | medium |
| 12 | Location timeline per person FEIE claim and SOFA exemption: tax-regime elections edited inside the timeline segment on Locations | `LocationPanel.tsx:288, 295` (`FeieSegmentFields` in `FeiePanel.tsx:49`) | Fine on Locations (they are per-segment, per-location facts). Noted: FEIE is a US-tax election, so a Tax law assumptions group is the alternative, but it is time-ranged, which the bar cannot express | low |
| 13 | Exchange rates (`assumptions.fx`) are plan assumptions edited under Locations > Advanced | `LocationPanel.tsx:305` | Fine while only location profiles use them; if FX is used elsewhere it should move to Budget and Market assumptions | low |
| 14 | "Mortgage" payoff year and "paid from account" and the home/property tax block share the Locations file but the Housing tab; the "Home (property taxes)" block is located by location id | `LocationPanel.tsx:347-437, 459` | Fine. The Locations tab and Housing tab are separate panels over one component file; no UI misplacement | low |
| 15 | Roth optimizer constraints (IRMAA tier, bracket, max per year, ACA cliff, Medicaid) are separate from the conversion policy's own limits; both express "convert up to a limit" | `OptimizerPanel.tsx:51-110`; `StrategyPanel.tsx:284-330` | Same constraint vocabulary in two places; if the optimizer ran from the saved policy limits the Roth tab would only need a Run button | medium |
| 16 | Recommendation weights, success-rate floor and paths per candidate are run settings on the Recommendations panel (not saved with the plan inputs) | `RecommendationsPanel.tsx:75-140` | Correct page. The success-rate floor is a plan goal, so a candidate for a plan-level "Goals" setting if more goals appear | low |
| 17 | Filing status is on Household and also asked per heir on Estate (different people) | `ScenarioForm.tsx:1146`; `EstateFields.tsx:147` | Fine | low |

## Per page summary

- **Household** (`ScenarioForm.tsx:1130`): name, filing status, start/end year, then per-person birth date,
  retirement date, life expectancy, death year. All on focus after M1/M2.
- **Income**: wages, PIA, claim age. On focus; the switches that lock the claim age now live in the
  Active strategy bar, and the "Locked to 62" notes stay on this tab next to the fields they lock.
- **Health**: coverage periods, premiums, household size, IRMAA history are on focus; medical expenses
  (#3) and HSA medical spend (#11) are the soft spots.
- **Locations / Housing**: on focus after M1 (domicile now first on Locations). #12-#14 are notes only.
- **Accounts**: on focus; #10, #11 noted.
- **Estate**: #4 and #5.
- **Budget and Market bar**: spending, inflation and returns are on focus; one-off spending is fine.
- **Monte Carlo, Strategy (Roth) and Recommendations panels**: #1, #2, #6, #15 are the main duplicated or
  off-focus settings.

## Top findings

1. The same strategy fields (withdrawal, Roth conversion, spending kind, market model) can be edited in
   up to three places; only some parameters are reachable from the bar (#1, #2).
2. Strategy-panel tactics (charitable giving, QCDs, 0% harvest, terminal tax rate) are mixed into one
   "Strategy" fieldset though they belong to spending, tax tactics and estate valuation (#6).
3. Plan-level medical expense and survivor spending/pension shares are spending inputs stored on
   Health and Estate (#3, #4).
