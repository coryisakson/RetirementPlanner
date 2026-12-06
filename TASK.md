# TASK: Year-row discoverability — whole-row toggle + hint line (plan Task 4) + Monte Carlo account names

Follow the repo's CLAUDE.md. This is ONE task from an approved plan — do ONLY this task.

**PRIVACY: synthetic data only in every test and fixture. Never read, copy, print or screenshot live plan data or database contents. Do not modify or delete any saved plans or versions.**

## Why (user-reported)
Cory saw only totals in the year table and did not realize a year row expands to per-account
detail. Make the expansion obvious: the whole row should toggle the detail, and a hint line
should say so. Secondary: the Monte Carlo tab's year table still renders raw account ids
(known gap left by Task 3, commit `fba39f5`) — pass friendly names there too, per the user's
"keys stay hidden, show the entered names" rule.

## Scope
**Out of scope — do not touch:**
- BalanceChart / CliffChart hover behavior (plan Task 5)
- The SOFA exemption (plan Task 6)
- The engine "Show the math" trace blocks — raw ids there stay as-is (pending user decision)
- `ScenarioForm.tsx` KIND_LABELS wording (intentionally different form copy)
- `engine/`, `api/`, `rules/`, saved plan data, tax math — **frontend-only**

## Context (grounded facts — verify; line numbers may have drifted)
- Full plan: `/opt/data/.hermes/plans/2026-12-06_085533-withdrawal-details-collapsible.md`
  (Task 4 is the source of truth for the row-toggle part).
- Base commit `fba39f5` (Task 3): `Detail` takes an optional `labels: Record<string,string>`
  prop; `YearTable` accepts and forwards `labels`; `acct(id)` in `Detail` resolves
  `Object.hasOwn(labels,id) ? labels[id] : id`.
- `web/src/YearTable.tsx`: the row toggle today is the `aria-expanded` button
  ("Show math for {year}", ~:559-563) calling `toggle(row.year)` (~:439). The expanded detail
  is a SEPARATE `<tr id={`detail-${row.year}`}>` (~:567). Earlier verification found the row
  `<tr>` click does nothing today — only the button toggles.
- `web/src/MonteCarloPanel.tsx` (~:594) renders `<YearTable rows={shown.result.rows} real={true} />`
  WITHOUT a `labels` prop → its year detail falls back to raw ids. Inspect what name data the MC
  panel has in scope (`shown.result.account_info`, the scenario/plan accounts, owners) and build
  the same id→name record `ProjectionPage` passes (it uses `accountLabel(id, info, plan, owners)`
  from `web/src/BalanceChart.tsx` over scenario accounts wrapped-or-flat, fallback
  `result.account_info`). Names must match what the Projection tab shows for the same account;
  if owners/plan data is not in scope in MC, use `account_info[].name` and say so in the report.
- Existing tests: `web/src/YearTable.test.ts` (collapsibility + friendly names),
  `web/src/MonteCarloPanel.test.tsx` (check whether it exists; extend or create),
  `web/src/ProjectionPage.test.tsx`. Baseline: pytest 652; vitest 103 across 19 files.
  Nothing may be deleted or weakened.

## Step 1: Whole-row toggle (test first — write the failing test, watch it fail)
- Add a click handler on the main year `<tr>` (NOT the detail `<tr>`, NOT the trace rows) that
  calls the same `toggle(row.year)`.
- `cursor: pointer` on the clickable row (`styles.css`).
- Keep the `aria-expanded` button fully working for keyboard/aria users; its click must not
  double-toggle (stopPropagation or equivalent) — clicking the button once still expands once.
- Verify no other per-row click handlers exist that would conflict (grep the row render).
- Clicking inside the expanded detail (sections, tables, trace) must NOT collapse the row.
- Test (structural, synthetic fixtures): clicking the row `<tr>` opens the detail
  (`detail-{year}` present / button `aria-expanded=true`); clicking again closes; the button
  alone still toggles; a click inside the detail does not collapse.

## Step 2: Hint line
Add a muted help line under the year table: "Click a year for income, per-account withdrawals
and end balances." Use the existing `.help` class. Structural test: the hint text renders.

## Step 3: Monte Carlo account names (test first)
- Build the id→name labels record in `MonteCarloPanel.tsx` from the data in scope and pass
  `labels` to the `YearTable` it renders.
- Raw id remains the last-resort fallback for unresolvable ids (never blank, never crash).
- Test (synthetic): the MC year table shows friendly names and no raw id in the DOM for
  resolvable accounts; fallback still works for an unknown id.

## Step 4: Full check + commit
`make check` from repo root must be fully green before committing (pytest 652, vitest 103 +
your new tests, lint + mypy + prettier clean). Then commit:
`git commit -am "Whole year row toggles detail; add hint line; Monte Carlo account names"`
Do NOT push, do not deploy, do not restart any app, do not start any server, never `git stash`.

## Acceptance
1. Clicking anywhere on a year row toggles its detail; the aria-expanded button still works and
   does not double-toggle; clicks inside the expanded detail do not collapse the row.
2. The hint line renders under the year table.
3. The Monte Carlo year table shows friendly account names (no raw ids for resolvable accounts).
4. `make check` exit 0; commits stay on branch `cc/withdrawal-details`.
5. No changes under `engine/`, `api/`, `rules/`, or saved-plan data; trace blocks untouched.
6. Finish with a short report: what changed, what you verified, what is left.