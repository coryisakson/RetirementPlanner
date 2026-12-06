# TASK: Part B — after-tax 401(k) guard and 415(c) visibility (plan tasks B3, B4, B5, B6, B8 + brokerage-rule pin)

Follow the repo's CLAUDE.md. This is ONE approved plan section — do ONLY these tasks, one commit each.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete saved plans or versions. Do not touch the live app or database. Invented balances only; never real figures.**

## Why
Cory saw "raise after-tax contributions -> net to heirs goes DOWN" in the app. Diagnosed: not a calculation bug. After-tax money is taken from household surplus that would otherwise go to the taxable brokerage, and the 401(k) bucket grows slower than that brokerage in his plan's asset mix; at higher amounts the 415(c) limit also silently cuts the request. Cory decided (B7, Option 1): keep `allows_in_plan_roth_conversion` default `false` and ship a WARNING; no silent change to saved plans. He also set a product rule: the calculator must NOT assume brokerage is sold to fund after-tax contributions, unless the chosen withdrawal strategy directs sales.

## Source of truth
`/opt/data/.hermes/plans/2026-12-06_135818-idaho-property-tax-and-after-tax-roth-heirs.md`, Part B (B3-B8 and the B1 ROOT CAUSE block). Where this brief and the plan disagree, the plan wins except the deviations below.

## Baseline
Branch `cc/part-b-after-tax`, from main at 5eea253. Expected green at start: pytest 736, vitest 123, lint/types clean. Nothing may be deleted or weakened.

## Scope
**Out of scope — do not touch:**
- Part A (properties, `PropertyPlan`, schema 13) and Part C (compare per-side law, `Headroom.target_fpl_pct`): other branches/PRs (#26, #27). Do not touch `api/planner_api/strategies.py`, `engine/planner_engine/cliffs/`, `web/src/ComparePage.tsx`, `web/src/YearTable.tsx`, `web/src/LocationPanel.tsx`.
- Engine MATH. B1 verified it is correct. No change to growth, tax, withdrawal or contribution calculations. Do NOT change the default of `allows_in_plan_roth_conversion` (Option 1).
- `olares/`, version bumps, deploys.

## Grounded facts (verified on main; re-verify with grep)
- 415(c) truncation, `engine/planner_engine/accounts/contributions.py` ~:172-178: `room_415 = max(limit_415c - regular, 0)`; `employer = min(item.employer, room_415)`; `after_tax = min(item.after_tax, room_415 - employer)`; note `"415(c) annual additions limit reached"` when after_tax + employer < requested. So the employer match is protected and after-tax money is cut first; the excess is simply not contributed (stays as household cash). `engine/planner_engine/projection/run.py` ~:205-240 builds the `ContributionInput`.
- Web `web/src/ScenarioForm.tsx` (~:420-530, the per-plan feature/contribution block): feature checkboxes from `FEATURE_LABELS` (~:376-377: `allows_after_tax`, `allows_in_plan_roth_conversion`); `setFeature` (~:430); yearly after-tax input (~:490); a help paragraph (~:496) already says after-tax money "stays in the plan's after-tax sub-balance and its earnings are taxed when withdrawn" without conversion; `applied = firstContribution(result, a.id)` (~:385-393) drives an "Applied in <year> (last run): accepted of requested ... N over the limit" line and a 415(c) explainer (~:517). So much of B5 ALREADY EXISTS in the UI after a run.
- Types: `web/src/api.ts` ~:46-47 `allows_after_tax?`, `allows_in_plan_roth_conversion?`.
- Compare/baseline code for B6: `engine/planner_engine/recommend/compare.py`, `recommend/levers.py`, strategy/optimizer endpoints in `api/planner_api/` (read only unless the audit finds a real bug), `web/src/VersionHistory.tsx`, `StrategyViews.tsx`, `OptimizerPanel.tsx`.
- Reuse existing synthetic fixtures/builders in `tests/` (look for an employer-plan scenario with `after_tax` contributions). Unify, don't duplicate.

## Deviations from plan (explicit)
- B5: do not invent new API fields. Verify what the UI already shows. Add only what is missing: a visible "not all applied" notice driven by data the UI already has (the `split.excess` from the last run, or the engine note if it is already exposed). If a notice already renders when excess > 0, say so in the report and only add a test that pins it.
- B4 copy must be plain and honest, no figures from any real plan. Suggested text: "After-tax contributions will NOT be converted to Roth. At death your heirs pay income tax on the earnings, with no step-up. Enable in-plan Roth conversion?" with a button that ticks `allows_in_plan_roth_conversion` for that plan. Show only when `allows_after_tax` is true AND conversion is false AND the yearly after-tax amount (or the after-tax balance) is greater than 0.

## Rules
- One task per commit, EXACT messages below. Red first where practical (write the test, run it, watch it fail; new UI props fail naturally; never `git stash`). Full gate `make check` green before each commit; check its exit code (do not pipe through `tail`).
- Do NOT push, deploy or restart any app; no `npm install`.

## Steps
### B3 — pin the 415(c) truncation behavior
Synthetic employer-plan scenario: deferral + employer + after-tax requested above the 415(c) limit. Assert: employer is paid in full, after-tax is reduced to the room left, the note `"415(c) annual additions limit reached"` is present, and the excess is not contributed (no error, no silent drop of the employer match). Include a case under the limit (no note).
Commit: `test: pin 415(c) after-tax truncation behavior`

### B4 — warn when after-tax is on but conversion is off
Implement in `ScenarioForm.tsx` per the deviations above, with the one-click enable. TDD: component test with a synthetic fixture: warning appears when after-tax on + conversion off + amount > 0; disappears when conversion is ticked, when after-tax is off, or when the amount is 0; clicking the button sets `allows_in_plan_roth_conversion` to true on that plan only. The default must stay `false` (assert a new account's features).
Commit: `feat: warn when after-tax is on but in-plan Roth conversion is off`

### B5 — make the 415(c) cut visible
Per the deviations: ensure that when the last run applied less than requested because of the limit, a clear notice appears next to the after-tax field (what was requested, what was applied, why). Reuse `firstContribution`. Test with a synthetic result fixture: notice shown when excess > 0, hidden otherwise.
Commit: `feat: show when the 415(c) limit cuts after-tax contributions`

### B6 — comparison baseline audit
Read the compare/lever baseline code and confirm the baseline run differs from the variant only in the lever under test. Add a regression test: identical configs on both sides give `net_to_heirs_change == 0` (and zero difference in the other headline numbers). If you find a REAL defect, do not fix it silently: write it in the report with file and line, keep the test for the working behavior, and leave the fix for Cory's decision.
Commit: `test: identical comparison configs give zero heirs change`

### Brokerage rule pin (same commit as B6 or its own)
Cory's rule: the engine must not sell brokerage to fund after-tax contributions unless the withdrawal strategy directs sales. Write a synthetic test: a working household with surplus cash and a taxable brokerage, after-tax contributions on; assert the brokerage balance is not reduced to pay for them (the money comes from household surplus). Also test a year with NO surplus: record what the engine actually does (shortfall, brokerage drawn, or contribution reduced) and report it plainly. Do NOT change engine behavior: if the no-surplus case violates the rule, mark the test as documenting current behavior, and report it.
Commit: `test: pin that after-tax contributions do not liquidate brokerage`

### B8 — full validation
Full `make check`. Update `README.md`/`BRIEF.md` only if a user-visible behavior needs a sentence (the warning and the 415(c) notice).
Commit: `docs: after-tax warning and 415(c) notice`

## Acceptance
1. B3 tests pin: employer protected, after-tax cut first, note present, excess not contributed.
2. B4 warning shows exactly when specified and the one-click enable works; default stays false.
3. B5 notice renders when the last run cut contributions; hidden otherwise.
4. B6 identical-config regression test passes; any real defect is reported, not silently fixed.
5. Brokerage pin tests pass; the no-surplus behavior is reported plainly.
6. `make check` exit 0; pytest and vitest counts at or above baseline.
7. `git diff --name-only 5eea253..HEAD` shows only web ScenarioForm (+ its tests/types), tests/, README/BRIEF (and engine/api files ONLY if B5 needs a field, which must be explained). No Part A or Part C files.
8. No live data touched; no push, deploy, restart or stash.
9. Short final report: what changed, what you verified, what is left, and any deviation.
