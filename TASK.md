# Task: surface after-tax / mega-backdoor-Roth inputs in the UI + per-year contributions breakdown

Read CLAUDE.md first. Scope: `web/` frontend plus minimal API-response additions. **Do not change engine math, contribution limits, rule values, or any saved plan data.** Reporting-only additions to the projection API response are allowed when a needed field is missing.

## Background (shapes verified against the live DB, GET /api/plans/4/versions/1)

The backend scenario schema and engine already fully support after-tax (non-Roth) employee contributions and in-plan Roth conversions for employer plans, but the UI never shows or edits them. Note the frontend types in `web/src/api.ts` do NOT currently include these fields — extend the TS types to match the backend schema exactly (Pydantic uses `extra="forbid"`, so field names must be exact).

`scenario.accounts[]` entries are wrappers, NOT flat accounts:
`{ account: {...}, asset_mix: {...}, contributions: {...}, current_employer: bool }`

Fields per employer-plan entry (`entry.account.kind === "employer_plan"`):
- `entry.account.features.allows_after_tax` (bool) — plan accepts after-tax (non-Roth) employee contributions.
- `entry.account.features.allows_in_plan_roth_conversion` (bool) — after-tax money converts to Roth inside the plan.
- `entry.account.features.allows_roth_employer_contributions` (bool) — currently hidden; expose it too.
- `entry.account.after_tax_basis`, `entry.account.after_tax_earnings` (decimal strings, starting balances of the after-tax bucket).
- `entry.contributions.after_tax` (decimal string, yearly amount while working).

Live data: plan 4's "Empower 401(k)" (id `employer-plan-2`) has `allows_after_tax: true`, `allows_in_plan_roth_conversion: true`, `allows_roth_employer_contributions: false`, `contributions.after_tax: "40500"`. Plans 1 and 3 have all features false and after_tax "0". Copies of the three saved scenarios are at `/opt/data/cache/scratch/rp_plan1.json`, `rp_plan3.json`, `rp_plan4.json` (latest version of each plan) — use them as local seed data; never touch the live server.

## What to build

### 1. Accounts and 401(k)s input tab (`web/src/ScenarioForm.tsx`)

On the employer-plan card, under "Yearly employer match" (the `EmployerPlanFields` component and the card body around it):
- The three feature checkboxes (after-tax contributions; in-plan Roth conversion; Roth employer contributions). Match the existing checkbox/label styling.
- "Yearly after-tax contribution while working" — a `MoneyInput` writing `entry.contributions.after_tax`, **enabled only when `allows_after_tax` is checked** (disable the input and show why when unchecked).
- "After-tax basis" and "After-tax earnings" balance inputs next to the existing Pre-tax / Roth contributions / Roth earnings inputs (`BALANCE_FIELDS["employer_plan"]`), employer-plan only.
- Match the styling and helper-text (`p.muted.help`) pattern of the existing fields.
- A read-only "Total annual additions" line on the card: entered deferral + employer + after-tax. Helper text: the engine caps annual additions at the 415(c) limit (less non-catch-up deferrals; see `engine/planner_engine/accounts/contributions.py` lines ~172-178, note "415(c) annual additions limit reached"), so the amount applied can be lower than entered. If the run reports the capped applied amounts (see §2), show both entered and applied.

### 2. Projection output tab: per-year contributions breakdown

- The engine already computes capped per-account amounts: `ContributionRecord` (`engine/planner_engine/accounts/contributions.py`) carries `pre_tax`, `roth`, `after_tax`, `employer_pre_tax`, `employer_roth`, `household_cash` plus a trace entry `contribution_<account_id>` with lines `requested/accepted/excess` and the split. `YearRow` (`engine/planner_engine/projection/models.py` ~line 644) has `contributions`, `contributions_from_household`, `conversions`, `trace`.
- FIRST check what the projection API response (`api/planner_api/projection.py`) already returns per year — the trace with the contribution split may already be in the response. Prefer rendering from existing fields; add the minimal missing fields to the response only if needed (reporting only, no math changes).
- In the Projection output tab, add a "Contributions" breakdown split into: employee deferral, employer match, after-tax contributions, and after-tax converted to Roth. Either a new year-table column or the per-year "Show math" panel (`web/src/YearTable.tsx`, projection page) — pick whichever fits the current layout (a column may crowd a wide table; the Show math panel may be cleaner), and report which you chose and why.

### 3. Backward compatibility + round-trip

- Plans/versions lacking any of these fields must load with defaults (features false, amounts "0") — the UI must not crash on older saved scenarios; use `??` defaults everywhere you read them.
- Editing and saving a plan must round-trip the values unchanged (no dropped/renamed fields; the backend rejects extras).

## Tests

- Frontend (vitest + testing-library, follow existing `web/src/*.test.tsx` patterns): employer-plan card renders the three checkboxes + after-tax input; after-tax input disabled unless `allows_after_tax`; Total annual additions line sums deferral + employer + after-tax; a scenario object missing the new fields renders defaults off/0 without crashing.
- Backend: round-trip test — POST a scenario with the after-tax fields set, create/read the version, assert values come back unchanged; plus a test that the projection response exposes the contributions split fields you rely on.
- Regression: existing golden tests must pass unchanged (plans without after-tax contributions produce identical results). `make check` (lint + mypy + tsc -b + pytest + vitest) passes.

## Acceptance — verify locally and report real numbers

Run the app locally: build + serve with a temp data dir, e.g. `make run DATA_DIR=/tmp/rp-at-data PORT=8090` (run it in a background shell). Seed the three plans by POSTing `/api/plans {"name": ..., "scenario": <file contents>}` for plans 1, 3, 4. Drive the UI with a headless browser (Playwright/Chromium via npx; install chromium if needed).

1. Open plan 4: the Empower card shows after-tax $40,500 with after-tax + in-plan-conversion boxes checked, Roth-employer box unchecked.
2. In the UI change after-tax to 0, save as a new version, run the projection: report the actual 2027 numbers before vs after (brokerage withdrawals and anything else that moved). Cory expects brokerage withdrawals to be LOWER with the 0; if the direction differs, report what actually happens plainly — do not tune anything to match.
3. Plans 1 and 3: the new fields show off/0, and their projection results are unchanged (re-run the projection on each seeded scenario and compare against the same run before the UI edits — the UI change must not alter saved scenarios).
4. Screenshots saved under `/opt/data/cache/scratch/rp-shots/` (OUTSIDE the repo, never commit): (a) plan 4 Empower card with the new fields visible, (b) the contributions breakdown (Show math panel or column) for a working year, (c) a plan 1 card showing the new fields off/0. If a headless browser cannot run, say so plainly instead of claiming a visual check.

Report: files changed, any API response additions (exact fields), acceptance results with real numbers, screenshot paths, what you verified vs could not, gaps.

## Out of scope

- Engine math, contribution limits, rule values, saved plan data on the live server.
- Olares chart, workflows, deploy.
- Optimizer/recommendation UI changes.
- **Do NOT commit or push.** Leave all changes in the working tree — this overrides the generic instruction to commit. Cory reviews the diff and screenshots before anything is committed.