# TASK: BalanceChart hover — per-account amounts + total (plan Task 5)

Follow the repo's CLAUDE.md. This is ONE task from an approved plan — do ONLY this task.

**PRIVACY: synthetic data only in every test and fixture. Never read, copy, print or screenshot live plan data or database contents. Do not modify or delete any saved plans or versions.**

## Why (user-reported)
Cory: hovering the "End-of-year balances by account" chart shows only the year, not dollar
amounts. The plan's grounded investigation (2026-12-06) found the `<Tooltip>` ALREADY has a
per-series money formatter (`web/src/BalanceChart.tsx` ~:204-207, in the deployed 0.0.16
image), so the root cause is UNKNOWN. Candidates: (a) entries not painting (recharts v3
quirk), (b) tooltip clipping at the container edge (chart has `margin.right: 200` for direct
end labels), (c) the hover landing on a different element (x-axis tick, legend, direct
labels). Reproduce first.

## Scope
**In scope:** `web/src/BalanceChart.tsx` (Tooltip ~:204-207), `web/src/CliffChart.tsx`
(~:80-83, same pattern — fix together if the repro shows the same defect), create
`web/src/BalanceChart.test.tsx` (none exists today).
**Out of scope:** the SOFA exemption (plan Task 6); `engine/`, `api/`, `rules/`; the "Show
the math" trace blocks; `ScenarioForm.tsx`; saved plan data; the Tasks 1-4 year-table
behavior (do not regress it); repo dependencies (no `npm install` in the repo).

## Step 1: Reproduce (do not skip if you can help it)
- Headless Chromium: `/opt/hermes/tools/chromium-1248/chrome-linux64/chrome`.
  `playwright-core` is PREINSTALLED at `/opt/data/cache/scratch/node_modules` — require it
  from an absolute path or set NODE_PATH; do NOT add it to the repo's package.json.
- Run the app with `make dev` from the repo root (uvicorn :8000 + vite :5173). Before
  starting, check whether `data/planner.db*` already exists; if not, your run creates it and
  you MUST delete it afterwards. Create the SYNTHETIC sample plan via the API (see
  `api/planner_api/sample.py` for the endpoint) and run the projection.
- Dispatch mousemove at the MIDDLE of a stacked band (not axis ticks, not the legend, not
  the direct end labels); screenshot the tooltip. Compare with hovering an x-axis year tick.
  Classify the root cause as (a), (b) or (c) and record the evidence.
- **Timebox:** ~15 turns. If blocked (server/API/harness trouble), document what you found
  from code reading and proceed to Step 2 — the custom content renderer below is
  root-cause-agnostic and satisfies the plan either way.
- **Cleanup is mandatory:** kill every server you started by EXACT PID (never pkill with a
  pattern); delete `data/planner.db*` ONLY if you created them; leave all other data alone;
  never `git stash`; do not push; do not deploy; do not restart any app or service.

## Step 2: Implement the target UX (mandated regardless of root cause)
- Extract a pure helper `tooltipRows(point: Record<string, number>, labels)` returning
  `[{ label, amount, total }]` — amounts via the existing `money()` formatter, total = sum
  of the series values.
- Replace/augment the default `<Tooltip>` with an explicit custom `content` renderer using
  that helper: year title, one row per series (color swatch + label + amount), bold **Total**
  row. Constrain it inside the chart container so it cannot clip (fix positioning/width —
  this is candidate (b)).
- `CliffChart.tsx`: same pattern fix IF the repro shows the same defect there; otherwise keep
  consistent and note it.
- Keep the legend's final-value money display as-is.

## Step 3: Tests (test first where practical)
- `BalanceChart.test.tsx`: unit-test `tooltipRows` (amounts formatted, total = sum of
  series, empty point → zero total); a render test of the custom tooltip content with a
  synthetic point if feasible in jsdom; structural guard that the legend display is unchanged.
- Baseline: pytest 652; vitest 107 across 19 files. Nothing existing may be deleted or weakened.

## Step 4: Full check + commit
`make check` from repo root fully green (pytest 652, vitest 107 + your new tests, lint/mypy/
prettier clean). Then commit:
`git commit -am "BalanceChart hover shows per-account amounts + total"`
Do NOT push, do not deploy, do not restart any app, do not start any server that outlives the
task, never `git stash`.

## Acceptance
1. Hover tooltip shows per-series amounts + a bold Total, constrained inside the container;
   legend unchanged.
2. CliffChart consistent (fixed together, or documented as unaffected with evidence).
3. `make check` exit 0; commits stay on branch `cc/withdrawal-details`.
4. No repo dependency changes; no `engine/`, `api/`, `rules/` changes; dev servers killed by
   exact PID; any db files you created removed.
5. Finish with a short report: root cause found (or why not), what changed, what you
   verified, what is left.