# TASK: Early-claim awareness in the lever/optimizer/recommender, and a reinvestment series in the comparison chart (plan tasks I1-I3)

Follow the repo's CLAUDE.md. ONE approved change (three tasks, one commit each). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete saved plans or versions. Do not touch the live app or database. Invented figures only.**

## Why
`Scenario.ss_claim_early_reinvest` (schema 16/17, PRs #32/#33) makes the projection claim at 62 for everyone with a PIA, ring-fences the reinvested benefit in the synthetic account `ss-reinvest`, and overrides the saved claim ages. But the claiming-age lever, the claiming comparison, the recommender candidate and the Roth optimizer's claim-age search still vary the SAVED claim ages, which the setting overrides, so their results are meaningless while the setting is on. The same problem was solved for `never_claim_social_security` (see `SS_OFF`, `engine/planner_engine/recommend/levers.py`, `recommend/candidates.py`, `optimize/roth.py`, PR #31). Also the early-claim comparison chart (`web/src/EarlyClaimChart.tsx`) plots only the two totals; it should also plot the reinvestment account.

## Design (decided)
- With `ss_claim_early_reinvest` true: every claim-age option is NOT APPLICABLE with the reason `"claim age is locked to 62 by the early-claim setting"`. Reuse the existing mechanism exactly as `SS_OFF` does: a new constant next to `SS_OFF` in `projection/models.py` (e.g. `SS_EARLY_LOCKED`), the same n/a plumbing in `levers._candidates`, `compare_claiming` (reason string, empty rows), `cumulative_social_security`, `candidates._social_security`, and `optimize/roth.py` (`_outers` claim combos and the `reason`/`search_space` text). `optimize_claiming=true` is ignored with the reason surfaced, never silently evaluated.
- If BOTH flags are somehow set the model already rejects it; do not add handling.
- Chart: the early-claim comparison endpoint (`recommend/early_claim.py`, `api/planner_api/strategies.py`) has per-year series with balances for A and B. Add per-year `early_reinvested` and `early_reinvested_real` (the `ss-reinvest` balance, 0 when absent) to the series rows (additive fields; extend the API response model and `api.ts` types), and in `EarlyClaimChart.tsx` draw a third, dashed series "of which reinvested Social Security" (existing chart components/style; no new library). Legend and tooltip text updated. The table already has the age 75/85/95 column.
- No change to any result when `ss_claim_early_reinvest` is false: dual-run required.

## Baseline
Branch `cc/early-claim-awareness` from main (chart 0.0.24, 43f02d7). Expected green: pytest 847, vitest 150, lint/types clean. Nothing deleted or weakened.

## Scope
**Out of scope:** everything else (properties/estate work is a separate task), `olares/`, version bumps, deploys, schema changes (none needed: do NOT bump the schema).

## Rules
- One task per commit, EXACT messages. Red first (failing test, run it, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it.
- Do NOT push, deploy or restart anything; no `npm install`.

## Steps
### I1 - engine/API awareness
Implement the n/a behavior in levers, `compare_claiming`, cumulative series, the recommender candidate and the optimizer. Tests (synthetic couple with PIAs): with the flag on, each of the five places reports n/a with the exact reason and runs no projections for claim ages (assert rows empty / candidates n/a / optimizer `claim_ages` unset and the reason mentions the lock); with the flag off behavior is unchanged (compare against existing expectations).
Commit: `feat: claim-age tools skip when claiming is locked to 62`

### I2 - chart series
Per-year `early_reinvested` fields end to end plus the dashed series. Tests: endpoint series carries the reinvested balance, equal to the `ss-reinvest` end balance of the flag-on run for each year, 0 for the baseline; component test that the chart renders three series with the legend text and no crash when the reinvested values are all 0.
Commit: `feat: plot the reinvestment account in the early-claim chart`

### I3 - docs + validation
README/BRIEF: the lock behavior and the chart series. Full `make check`.
Commit: `docs: early-claim awareness in the claim-age tools`

## Dual-run proof (required)
`git worktree add` the base commit (43f02d7) into scratch (never stash). Same synthetic couple scenario with both SS flags off: base vs branch full result dump hash and length; also run the claiming comparison endpoint function (`compare_claiming`) on both and compare. Report the method; remove the worktree.

## Acceptance
1. Flag on: every claim-age tool reports n/a with the lock reason; optimizer ignores `optimize_claiming` with the reason. 2. Flag off: identical dumps and identical `compare_claiming` output to base. 3. Chart shows the third series with correct values. 4. `make check` exit 0, counts at or above baseline. 5. `git diff --name-only 43f02d7..HEAD` only in engine recommend/optimize/projection models, api strategies, web chart/api/tests, tests/, README/BRIEF (+TASK.md); no olares/, no schema file. 6. No live data touched; no push/deploy/restart/stash. 7. Final report incl. any deviations.

## Environment (important)
The Python env already exists: use `/opt/data/repos/RetirementPlanner/.venv/bin/python -m pytest ...` for tests and `make check` for the gate (it uses the repo `.venv`; never run bare `python`/`pytest`, never create a venv or pip install). A first test file `tests/test_early_claim_lock.py` already exists untracked from an aborted run: review it, keep what is correct, and commit it with I1.
