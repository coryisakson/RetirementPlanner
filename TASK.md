# TASK: "Claim at 62 and reinvest" switch + side-by-side comparison (plan tasks G1-G5)

Follow the repo's CLAUDE.md. ONE approved feature (five tasks, one commit each). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete saved plans or versions. Do not touch the live app or database. Invented figures only.**

## Why
Cory wants to model: claim Social Security at 62 (reduced benefit) and invest 100% of the NET after-tax benefit in the taxable brokerage, funding living expenses from the existing portfolio buckets instead, so the reinvested money compounds. And a side-by-side comparison against the baseline (benefit spent directly at the plan's configured claim age).

## Design (decided)
- ONE plan-level flag `Scenario.ss_claim_early_reinvest: bool = False` (schema 16, migration default False). Mutually exclusive with `never_claim_social_security` (validator with a clear message; UI disables one while the other is ticked).
- When on, for every person with `social_security.pia_monthly` set: the projection treats the claim age as 62y 0m (existing early-claim reduction in `projection/social_security.py`) WITHOUT touching the saved `claim_age_*` inputs (copy in the projection, same choke-point style as `never_claim_social_security` at the top of `project_fixed`). People with `current_monthly_benefit` (already receiving) are unchanged: their benefit is already claimed, but it IS reinvested. Survivor benefits follow existing rules using the 62 claim; the reinvestment applies to the benefit actually paid to each person.
- Cash flow: the benefit is still taxable income exactly as today (up to 85% taxable via existing `taxable_social_security`; state/local follow existing logic). But the household cannot spend it: **reinvested amount = gross benefit paid (after the earnings test) minus the tax caused by that benefit**, where "tax caused by the benefit" = (federal + local income tax with the benefit in income) minus (the same taxes if the benefit were excluded from income, same year, same other income and withdrawals). Deposit that amount into the taxable brokerage account (the engine's surplus target; if the plan has no taxable account, create no account silently: add a plan-level validation message "needs a taxable account" and fall back to cash account only if one exists, else fail validation). The spending need is then funded from the existing buckets via the normal withdrawal order, i.e. the benefit is excluded from `base_cash` in `step.py` and the reinvestment is a contribution to the brokerage (not a "surplus" that can be netted against the gap). Make the exclusion/deposit an explicit, traced step `ss_reinvest` with lines: gross benefit, earnings-test withheld, tax caused, net reinvested.
- Earnings test (NEW, needed because claiming at 62 while working): for a person who has wages in a year before their full retirement age: under-NRA years withhold $1 of benefit per $2 of wages above `rules earnings_test_exempt.under_nra_annual`; in the year the person reaches NRA withhold $1 per $3 over `year_reaching_nra_annual`, counted only for wages before the month of NRA (approximate by prorating wages by the fraction of the year before NRA; document). Thresholds are in the rules (`social_security.earnings_test_exempt`, verified 2026-11-29, indexed). No test from NRA on. v1 simplification, MUST be documented and traced: withheld benefits are lost (the SSA recalculation at FRA that credits withheld months is NOT modelled; the result is conservative). Apply the earnings test ONLY while `ss_claim_early_reinvest` is on, so existing plans stay byte-identical. Spouse benefits on the worker's record are not modelled (existing limitation).
- Compounding/tax drag are the engine's own: brokerage growth, dividends/cap-gains drag and basis tracking already exist; do not duplicate them. The reinvested deposit increases basis by the deposit amount.

## Baseline
Branch `cc/ss-early-reinvest` from main (chart 0.0.22, e50c141). Expected green: pytest 801, vitest 140, lint/types clean. Nothing deleted or weakened.

## Scope
**Out of scope:** haircut percentage, spousal/family-maximum benefits, FRA recalculation of withheld benefits, other tabs, `olares/`, version bumps, deploys. NO change to results when the flag is false (prove with a dual-run).

## Grounded facts (verify by reading the code)
- `engine/planner_engine/projection/run.py`: `project_fixed`, the `never_claim_social_security` choke point near the top (~:883), the per-person SS block (~:1034-1095), `ss_start`.
- `engine/planner_engine/step.py`: `base_cash = wages + ss + pension - paid_in + ...` (~:663), the surplus deposit at year end (~:1170-1190, `surplus_account_id`), `paid_in` contributions.
- `engine/planner_engine/projection/social_security.py`: `benefit_for_year`, early-claim reduction, `SS_OFF` style notes.
- `engine/planner_engine/tax/social_security.py` taxability; tax functions for the with/without comparison (look at how `step.py` calls the tax engine and gross-up `run()`; the incremental-tax calc must reuse them, not re-implement tax).
- Existing comparison UI/API to reuse in style: `api/planner_api/strategies.py` (`compare_strategies`, `run_claiming`), `web/src/ComparePage.tsx`, `web/src/StrategyViews.tsx`, `web/src/SocialSecurityChart.tsx`, chart components under `web/src/`. Reuse existing chart components; do not add a charting library.
- Ages 75/85/95 are the PRIMARY person's ages (taxpayer). If the plan ends before an age, show "n/a".
- `api/planner_api/scenario_schema.py` SCHEMA_VERSION 15; follow its docstring for the bump/migration. Pinned tests asserting the version (e.g. `tests/test_domicile_model.py`) may need `>=`-style updates; say so.

## Rules
- One task per commit, EXACT messages below. Red first: write the failing test, run it, see it fail, then implement (never `git stash`). `make check` green before each commit; check its exit code, never pipe it.
- Do NOT push, deploy or restart anything; no `npm install`.

## Steps
### G1 - model + earnings test
`Scenario.ss_claim_early_reinvest: bool = False`, schema 16 + `_v15_to_v16`, mutual-exclusion validator with `never_claim_social_security`. Implement the earnings test as a pure function (e.g. in `projection/social_security.py`) with its own unit tests: under-NRA 1:2, NRA-year 1:3 prorated, nothing at/after NRA, nothing below threshold, benefit cannot go below 0, thresholds read from rules and indexed. Not wired into the projection yet.
Commit: `feat: ss_claim_early_reinvest setting (schema 16) and earnings-test function`

### G2 - engine: claim at 62 and reinvest
Wire it into `project_fixed`/`step.py` as designed. Tests (synthetic couple, zero-growth variants to make arithmetic checkable, then a growth variant):
- flag on: claim age used is 62 for people with a PIA while the saved inputs are unchanged; benefit equals the 62-reduced amount from the existing function.
- retired household, zero growth, zero inflation, no other income: spending funded by withdrawals from non-brokerage buckets in the first years; brokerage balance rises by exactly `gross benefit - tax caused` each year (hand-computed check with the repo's tax functions); the trace step `ss_reinvest` lines add up (gross - withheld - tax = net).
- 85% taxability: a case where combined income makes 85% of the benefit taxable; the tax caused is > 0 and the reinvested amount is reduced accordingly.
- earnings test: working at 62 with wages above the threshold: benefit withheld per the 1:2 rule, reinvested amount reflects it; same household retired: nothing withheld.
- compounding: with a known positive return and zero tax-on-growth config, the brokerage ending balance after N years equals the future value of the deposit stream within $1 (state the formula in the test).
- flag off: dump identical to today's (the dual-run below). Flag on with `never_claim_social_security` on: validation error.
Commit: `feat: claim Social Security at 62 and reinvest the net benefit in brokerage`

### G3 - comparison API
New endpoint `POST /api/strategies/early-claim-compare` (body: `ScenarioBody` like `run_claiming`) returning, for scenario A = baseline (flag false, plan's own claim ages, benefit spent) and B = same scenario with the flag true: per scenario the total portfolio balance (all accounts, nominal and real) at the primary person's age 75, 85 and 95 (n/a if beyond the plan), and a per-year series (age, balance A, balance B, difference); plus `breakeven_age`: the first age at which B's total balance is >= A's (None if never within the plan) and a plain-language `note` including the lifetime federal tax of each and shortfall years. Also a "stored version" variant matching the existing store_claiming pattern if cheap; otherwise only the scenario variant (say which). Uses `project_fixed` twice; never mutates the scenario given. Tests: A equals a plain run; B equals a flag-on run; breakeven logic on a synthetic case (including never-breaks-even and breaks-immediately); n/a handling.
Commit: `feat: early-claim and reinvest comparison endpoint`

### G4 - UI
- Social Security inputs (Income and Social Security tab, near the never-claim checkbox, fieldset "Social Security for the plan"): checkbox with the EXACT label "Claim as early as possible (Age 62) and invest 100% into brokerage/investment account". When ticked: the per-person claim-age fields show 62 and are disabled with a muted note "Locked to 62 while this is on; your saved claim age is kept"; never-claim is disabled while this is ticked and vice versa; help text covers the 62 reduction, taxes on the benefit, the earnings test, and that spending comes from other accounts. Add `ss_claim_early_reinvest?: boolean` to `api.ts`.
- Comparison view: new section in `StrategyViews.tsx` (same style as the claiming comparison): a button "Compare: claim at 62 and reinvest vs spend directly", a line chart (age on x, total portfolio on y, two series, breakeven marked) built with the existing chart components, and a summary table: rows Early claim & reinvest / Baseline (spend directly) / Difference; columns balance at 75, 85, 95, lifetime federal tax, shortfall years, breakeven age; plus the plain-language note. Disabled with a reason when no PIA is entered or never-claim is on.
- Tests: checkbox round-trip, lock + disable behavior, mutual exclusion, comparison renders table rows and breakeven text from a mocked response, n/a rendering, disabled states.
Commit: `feat: early-claim and reinvest switch and comparison view`

### G5 - docs + validation
README/BRIEF: the setting, how net reinvestment is computed, the earnings test and its v1 simplification (no FRA recalculation), the comparison and breakeven definition, remaining limits. Full `make check`.
Commit: `docs: early-claim and reinvest feature`

## Dual-run proof (required)
`git worktree add` the base commit (e50c141) into scratch (never stash). Run the same synthetic couple-with-PIAs scenario (flag absent) on base and branch from separate trees; compare the full result dump hash and length. Report the method and result; remove the worktree.

## Acceptance
1. Flag off: identical dump to base. 2. Flag on: claim 62 reduction applied, saved inputs untouched, benefit net of caused tax and earnings test lands in brokerage, spending from other buckets, traced. 3. Hand-checked tax/compounding tests pass. 4. Mutual exclusion with never-claim. 5. Comparison endpoint and UI show balances at 75/85/95 and breakeven age. 6. `make check` exit 0, counts above baseline. 7. `git diff --name-only e50c141..HEAD` only in engine projection/tax-calls/step/recommend, api, web, tests, README/BRIEF (+TASK.md); no olares/. 8. No live data touched; no push, deploy, restart or stash. 9. Final report: what changed, verified, left, deviations, and any approximation you introduced beyond those listed.
