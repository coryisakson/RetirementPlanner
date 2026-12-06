# TASK: Collapsible year-detail sections (plan Task 2)

Follow the repo's CLAUDE.md. This is ONE task from an approved plan — do ONLY this task.

## Scope
The expanded year detail (`Detail` in `web/src/YearTable.tsx`) becomes one long
always-open block. Make each of its sections a native `<details>` collapsible, with
ONLY **"Withdrawals by source"** open by default.

**Out of scope — do not touch:**
- The `WithdrawalSummary` component / its mounts (plan Task 1 — already done, commit `8cd6d9a`)
- The layout-collision fix / friendly account labels / plain-English purpose+treatment codes (plan Task 3 — later run)
- Whole-row click behavior and hint text (plan Task 4), BalanceChart hover amounts (plan Task 5)
- The SOFA exemption (plan Task 6) — engine/schema work, separate run
- `engine/`, `api/`, `rules/`, saved plan data, contribution limits, tax math. **Frontend-only.**

## Privacy
Never read, copy or print real/saved plan data. All fixtures synthetic. The bundled sample
plan is fine for manual checks.

## Context (grounded facts — verify; line numbers may have drifted)
- Full plan: `/opt/data/.hermes/plans/2026-12-06_085533-withdrawal-details-collapsible.md`
  (Task 2 is the source of truth; the steps below are copied from it).
- `Detail` component: `web/src/YearTable.tsx` ~275-345 — sections include Income,
  Withdrawals by source (+ penalty warnings), End balances, and anything after ~line 329.
  `Detail` today receives `{row, real, policy}` and renders the "Chosen policy: …" note.
- The repo already uses native `<details>/<summary>` collapsibles in FanChart,
  InheritancePanel, LocationPanel, MonteCarloPanel, OptimizerPanel — follow that pattern,
  no new UI library, no new JS.
- Existing tests: `web/src/YearTable.test.ts` (harness to follow). Current baseline:
  pytest 652, vitest 97 (94 existing + 3 from Task 1) — nothing may be deleted or weakened.

## Step 1: Write the failing test (`web/src/YearTable.test.ts`)
Render a year row expanded (follow the existing harness). Assert:
- `Detail` renders one `<details>` per section (Income, Withdrawals by source, End balances, …).
- The "Withdrawals by source" `<details>` has the `open` attribute; Income and End balances do NOT.
- The "Chosen policy: …" note stays visible whenever the row is expanded (it is NOT inside a collapsed `<details>`).
- Each `<summary>` carries the section's existing heading text.

## Step 2: Run to verify failure
`cd web && npx vitest run src/YearTable.test.ts` → FAIL.

## Step 3: Implement
Wrap each `<section>` body in `<details>` + `<summary>`; move the existing `<h4>` heading
text into the `<summary>`, keeping the look nearly unchanged (carry the heading class on the
summary or an inner element so styles still apply). Default `open` ONLY on the withdrawals
section. Do NOT change the data, the math, or the row-toggle behaviour. If a section is
empty, keep whatever empty-state it has today (collapsed or hidden — match current behavior).

## Step 4: Run to verify pass
`cd web && npx vitest run src/YearTable.test.ts`, then `npx tsc -b && npm run lint`
in `web/`, and `npx prettier --check` on the files you touched.

## Step 5: Full check + commit
`make check` from repo root must be fully green (pytest 652 passing, none deleted or
weakened; vitest 97 + your new/changed tests; lint + mypy clean). Then commit:
`git commit -am "Year detail sections collapsible; withdrawals open by default"`

## Acceptance
- Each year-detail section is a native `<details>`; only "Withdrawals by source" starts open.
- "Chosen policy" note remains visible on expand; row-toggle behaviour unchanged.
- Headings/section text preserved; app look barely changes; no new CSS library, no new JS deps.
- `make check` exit 0.
- Do NOT push. Leave commits on the branch `cc/withdrawal-details`.
- Never `git stash`. Do not modify saved plan data or start any server.
- Finish with a short report: what changed, what you verified, what is left.