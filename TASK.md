# TASK: Year detail — fix the layout collision + friendly account names + plain-English codes (plan Task 3)

Follow the repo's CLAUDE.md. This is ONE task from an approved plan — do ONLY this task.

**PRIVACY: synthetic data only in every test and fixture. Never read, copy, print or screenshot live plan data or database contents. Do not modify or delete any saved plans or versions.**

## Why (user-reported)
The live report's "Withdrawals by source" shows raw internal account ids (e.g. `alex-401k`,
`sam-roth`) instead of the names the user entered. Those ids come from the bundled sample plan
and are internal join keys (saved strategies reference them, e.g. `roth_split:alex-401k`) —
they must stay as keys but **must never be visible in the UI for resolvable accounts**. User's
explicit ask: "those keys should remain hidden and we should use the actual names entered."

Secondary confirmed bug: long raw ids overflow the ~420px grid cell and collide with the
adjacent "End balances" section (measured on synthetic data: 562px table inside a 421px cell).

## Scope
**Out of scope — do not touch:**
- `WithdrawalSummary` behavior/mounts (plan Task 1, commit `8cd6d9a`) beyond importing unified labels
- Row-click behavior/hint text (plan Task 4), BalanceChart hover amounts (plan Task 5)
- The SOFA exemption (plan Task 6)
- `engine/`, `api/`, `rules/`, saved plan data, contribution limits, tax math — **frontend-only**
  (reading engine code to verify semantics is fine)

## Context (grounded facts — verify; line numbers may have drifted)
- Full plan: `/opt/data/.hermes/plans/2026-12-06_085533-withdrawal-details-collapsible.md`
  (Task 3 is the source of truth; steps below are copied/adapted from it).
- Base commit `224ea18` (Task 2): every year-detail section is now a `<details>`, only
  "Withdrawals by source" open. Keep that structure and open-state behavior exactly as-is.
- `web/src/YearTable.tsx` `Detail` (~:287): withdrawals table renders `<td>{w.account_id}</td>`
  (~:329), raw `<td>{w.purpose}</td>` (~:330), `w.treatment.replaceAll("_", " ")` (~:331);
  penalty lines render raw `p.account_id` (~:341); End balances `<dt>` keys are raw account ids;
  Income `<dt>` is `k.replaceAll("_", " ")` (lowercase).
- The withdrawals `<section>` (~:307) has **no** `wide` class. `.detail-grid > .wide
  { grid-column: 1 / -1 }` already exists in `web/src/styles.css` (~:324) for exactly this purpose.
- `web/src/ProjectionPage.tsx` already builds an id→{name,kind} map for `WithdrawalSummary` using
  `accountLabel(id, info, plan, owners)` from `web/src/BalanceChart.tsx` (scenario accounts
  wrapped-or-flat, fallback `result.account_info`). `accountLabel` resolves
  `info?.name || plan?.account.name || KIND_LABELS[kind] || id`, prefixes the owner name and
  appends the employer.
- Existing label maps: `KIND_LABELS` in `BalanceChart.tsx` and whatever `WithdrawalSummary.tsx`
  uses for treatment labels. **Inspect both before writing new maps — unify into one source of
  truth; do not let two divergent copies exist.**
- Existing tests: `web/src/YearTable.test.ts` (+ Task 2's collapsibility test),
  `web/src/WithdrawalSummary.test.tsx`, `web/src/BalanceChart.test.tsx`. Baseline: pytest 652;
  vitest 98 (97 + Task 2's 1). Nothing may be deleted or weakened.

## Step 1: `web/src/labels.ts` (+ `labels.test.ts` first — write the test, watch it fail)
Canonical maps + helpers with graceful fallbacks (unknown values humanize, never crash):

```ts
export const TREATMENT_LABELS: Record<string, string> = {
  ordinary: "Ordinary income",
  qualified_roth: "Qualified Roth (tax-free)",
  nonqualified_roth: "Nonqualified Roth",
  basis: "Basis (tax-free)",
  capital_gain: "Capital gains",
  hsa_medical: "HSA medical (tax-free)",
};
export const PURPOSE_LABELS: Record<string, string> = {
  conversion: "Conversion (Roth)", // verify semantics: grep the engine for where purpose is set
  rmd: "RMD",
  spending: "Spending",
  strategy: "Strategy withdrawal",
};
export const humanize = (s: string) => s.replaceAll("_", " ");
export const treatmentLabel = (t: string) => TREATMENT_LABELS[t] ?? humanize(t);
export const purposeLabel = (p: string) => PURPOSE_LABELS[p] ?? humanize(p);
```

Move/re-export `KIND_LABELS` here if it overlaps (keep existing import sites working). Grep
`engine/planner_engine/` for where `purpose` and `treatment` values are set; confirm the four
purpose labels match actual semantics — adjust wording if not, and note findings in the commit
message body.

## Step 2: Account labels into the year detail (test first)
In `ProjectionPage.tsx`, reuse the id→account data already built for `WithdrawalSummary` to build
`labels: Record<string, string>` via `accountLabel()` for every id in the scenario accounts and
`result.account_info`. Pass `labels` down `YearTable` → `Detail`. Render:
- Withdrawals table Account cell: `labels[w.account_id] ?? w.account_id` (raw id only as
  last-resort fallback — never blank, never crash).
- Penalty lines: same lookup for `p.account_id`.
- End balances `<dt>`: `labels[k] ?? k`.
- Income `<dt>`: capitalize-first humanize (e.g. `social_security` → "Social security").
- Purpose cell: `purposeLabel(w.purpose)`; Treatment cell: `treatmentLabel(w.treatment)`.

## Step 3: Layout collision fix (do this before the label work — it's the visible bug)
Add the existing `wide` class to the withdrawals `<section>`. Add the guard
`.detail-grid > section { min-width: 0; overflow-x: auto; }` in `styles.css`. No other CSS
changes; no new deps.

## Step 4: Tests (`web/src/YearTable.test.ts`) — write first, watch fail, then implement
Synthetic fixtures only (ids like `alex-401k`, `employer-plan-401k-rollover` are fine as
synthetic values):
- With a labels map, `Detail` renders friendly names and the raw id does **not** appear in the DOM.
- Without labels, raw-id fallback renders (no crash).
- The withdrawals section carries the `wide` class (structural regression guard).
- `labels.test.ts`: every treatment and purpose enum value is mapped; unknown → humanized;
  empty/odd strings don't crash.
- Task 2's collapsibility tests and all pre-existing tests still pass.

## Step 5: Full check + commit
`make check` from repo root must be fully green before committing (pytest 652, vitest 98 + your
new tests, lint + mypy + prettier clean). Then commit:
`git commit -am "Year detail: fix withdrawals-table collision, friendly names and plain-English codes"`
Do NOT push, do not deploy, do not restart any app, do not start any server.

## Acceptance
1. No resolvable account id is ever rendered raw in the year detail (withdrawals table, penalty
   lines, End balances) — the entered/friendly name shows instead.
2. Raw id appears only as last-resort fallback for an unresolvable id.
3. Purpose/treatment cells are plain-English; unknown values humanize without crashing.
4. Withdrawals section is full-row (`wide`) and the CSS guard prevents any detail section from
   overflowing its cell.
5. `make check` exit 0; commits stay on branch `cc/withdrawal-details`.
6. No changes under `engine/`, `api/`, `rules/`, or saved-plan data.
7. Never `git stash`.
8. Finish with a short report: what changed, what you verified, what is left.