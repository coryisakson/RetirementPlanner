# TASK: Ring-fence the reinvested Social Security in its own account (plan tasks H1-H4)

Follow the repo's CLAUDE.md. ONE approved fix (four tasks, one commit each). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete saved plans or versions. Do not touch the live app or database. Invented figures only.**

## Why (verified defect in PR #32)
With `ss_claim_early_reinvest` on, the net benefit is deposited into the plan's existing taxable (brokerage) account, but the default withdrawal order draws taxable FIRST. Once the household's own brokerage runs out, every year the engine sells the entire brokerage balance to pay expenses and refills it with that year's benefit, so the reinvested money never compounds (observed: balance start 40,726 -> sold 40,726 -> end 41,981 = the year's deposit). This violates the requirement "fund expenses from the existing buckets first so the reinvested benefit compounds without immediately being withdrawn."

## Design (decided)
- When the flag is on, the projection (not the saved scenario) adds one synthetic taxable account, id `ss-reinvest` (display name "Social Security reinvestment"), balance 0, cost basis 0, owned by the household (follow how a joint/taxpayer taxable account is represented), asset mix = `Scenario.ss_reinvest_asset_mix` if set, else the mix of the plan's first taxable account, else the cash-free default the engine uses for a taxable account (state which). All net reinvested benefit goes ONLY into this account (replace `_reinvest_target`). The dedicated account removes the old need for the "plan needs a taxable/cash account" fallback; delete that validation if it existed and say so.
- Withdrawals: `ss-reinvest` is drawn LAST, after every other account (including Roth and HSA if those are in the order), and only for what the other accounts cannot cover (true shortfall). Implement in the withdrawal ordering/policy code, not by special-casing the year loop; every strategy/policy in `planner_engine/withdrawals` must respect it. It is excluded from bracket-fill/harvest/"fill the bracket" style voluntary sales and from Roth-conversion sources. Selling in the last-resort case realizes gain/loss per normal taxable-account rules (basis tracked: deposits add basis).
- Growth: normal asset-mix growth and tax drag (dividends/cap gains) as any taxable account.
- Estate: included in the gross estate and gets the normal step-up at death like other taxable accounts (reuse existing logic; test it).
- New optional field `Scenario.ss_reinvest_asset_mix: dict[str, Decimal] | None = None` (None = mirror the brokerage). Validate: classes known, weights sum to 1. Schema 17 + `_v16_to_v17` (setdefault None), per the schema module docstring. UI: in the same fieldset as the checkbox, a small "Reinvestment account asset mix" control shown only when the box is ticked (stocks % slider/number with the rest in bonds is acceptable if simplest; blank = same as brokerage). Add the type to `api.ts`.
- Balances: the account appears in year rows' `end_balances` under `ss-reinvest` automatically; make sure the year table / balances charts show it with a readable label (look at how account names are mapped) and that "total portfolio" figures in the comparison include it.
- Comparison endpoint/view (`recommend/early_claim.py`, `strategies.py`, `StrategyViews.tsx`/`EarlyClaimChart.tsx`): include the reinvestment account's balance at ages 75/85/95 as an extra column ("of which reinvested Social Security") and keep breakeven logic as is (it uses totals). Update the comparison's explanatory note if it described the old behavior.
- Out of scope: haircut, spousal/family max, FRA recalculation, olares/, version bumps, deploys. NO change for flag-off plans (dual-run).

## Baseline
Branch `cc/ss-reinvest-account` from main (chart 0.0.23, 96d968b). Expected green: pytest 829, vitest 147, lint/types clean. Nothing deleted or weakened (tests that encode the old target may be CHANGED where they asserted deposits into the existing brokerage; list each).

## Grounded facts (verify by reading)
- `engine/planner_engine/projection/run.py`: `_reinvest_target`, `reinvest_to` (~:1486), `reinvest_social_security`, `reinvest_account_id` passed to `YearInput`; `step.py` consumes them (search `reinvest`).
- Withdrawal policy: `engine/planner_engine/withdrawals/` (default order cash > taxable > pre-tax > Roth, bracket-fill, policies), `step.py` `run()`/ledger.
- Account model: `engine/planner_engine/accounts/models.py` (`TaxableAccount`), how scenario accounts become ledger accounts (`AccountPlan`), how the projection builds `accounts` and applies growth/mix.
- `tests/test_ss_early_reinvest.py` (existing hand-checked tests) and `tests/test_early_claim_compare.py`.

## Rules
- One task per commit, EXACT messages. Red first (write the failing test, run it, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it.
- Do NOT push, deploy or restart anything; no `npm install`.

## Steps
### H1 - schema + model
`Scenario.ss_reinvest_asset_mix`, validation, schema 17 + migration; pinned schema-version tests adjusted to `>=` style if needed.
Commit: `feat: ss_reinvest_asset_mix setting (schema 17)`

### H2 - ring-fenced account and withdrawal order
Implement as designed. Tests (synthetic; make them REALISTIC, i.e. the household's own brokerage is exhausted early and spending continues for decades; the old tests missed this):
- red test first: after the household brokerage is gone, `ss-reinvest` balance is NOT sold while pre-tax/Roth balances cover spending; its balance in year N+1 = (prior balance + growth) + deposit (hand-computed with zero tax drag, known return).
- compounding: FV of the deposit stream within $1 over 15+ years in a draw-down scenario (state the formula).
- last resort: when every other account is empty it IS sold to cover spending, with basis/gain handled.
- every withdrawal policy (default, bracket-fill, any others in the repo) leaves it alone until last; it is not a Roth-conversion source.
- estate: step-up at death applied.
- asset-mix override: mix set to a single class with a known return changes only this account's growth; None mirrors the brokerage mix.
- flag off: no `ss-reinvest` key anywhere, identical dump.
Commit: `fix: reinvested Social Security goes to its own account and is withdrawn last`

### H3 - comparison + UI
Comparison fields/column/note updates; the mix control in the form; account label in the year table/charts. Component and API tests.
Commit: `feat: show the reinvestment account and its asset mix`

### H4 - docs + validation
README/BRIEF: the ring-fence rule, last-resort selling, the mix setting. Full `make check`.
Commit: `docs: ring-fenced Social Security reinvestment account`

## Dual-run proof (required)
`git worktree add` the base commit (96d968b) into scratch (never stash). Same synthetic couple scenario with the flag OFF and no mix field: base vs branch full dump hash and length. Report method; remove the worktree.

## Acceptance
1. Flag off: identical dump. 2. Flag on, realistic draw-down: reinvested balance compounds and is not sold while other accounts have funds. 3. Last-resort selling works. 4. Mix override works. 5. Comparison/UI show the account. 6. `make check` exit 0, counts at or above baseline. 7. `git diff --name-only 96d968b..HEAD` only in engine, api, web, tests, README/BRIEF (+TASK.md); no olares/. 8. No live data touched; no push/deploy/restart/stash. 9. Final report incl. any deviations and every existing test you changed and why.
