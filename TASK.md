# TASK: Run C — ACA cliff strategies UI (plan Phase 4, Tasks 4.1–4.3 + stretch 4.4)

Follow the repo's CLAUDE.md. This is a MULTI-TASK run from an approved plan — do ONLY the tasks
listed below, in order, one task per commit.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or
screenshot Cory's live plan data or database contents. Do not modify or delete any saved plans
or versions. Do not touch the live app or database in any way.**

## Why (user request)
Runs A and B shipped the ACA-cliff engine and API (merged to main: cap_fill withdrawals,
fill_to_threshold @ aca_target, conversion MAGI caps, law.aca_cost_sharing, 4 strategy presets,
optimizer aca_cap constraint, CompareSide ACA metrics). Cory now needs the UI: one-click presets,
a MAGI-vs-cap visualisation, and a comparison view for cap strategies. Engine/API changes are
NOT expected in this run — if you believe one is needed, STOP and report instead.

## Source of truth
Read `/opt/data/.hermes/plans/2026-12-06_111532-aca-cliff-strategies.md`, section "Phase 4"
(Tasks 4.1, 4.2, 4.3, stretch 4.4) and implement in that order. Line anchors may have drifted —
trust grep. Where this brief and the plan disagree, the plan wins (EXCEPT the two explicit
deviations below).

## Baseline
Branch `cc/aca-run-c`, HEAD `93a1ecf` (= main, Runs A+B merged). Green baseline: **pytest 736;
vitest 113 across 20 files**; ruff/mypy/tsc clean (`make check`). Do not weaken or delete any
existing test; do not change engine/API behaviour.

## Grounded facts (verified 2026-12-06 — re-verify with grep before relying)
- `web/src/api.ts`:
  - `WithdrawalKind` (:418) = baseline|proportional|pretax_first|bracket_fill|tax_minimizing —
    MISSING `"cap_fill"` (engine emits it; `StrategyPlan.withdrawal.kind`). Add it, plus
    `magi_cap_fpl_pct`/`magi_buffer_usd` on the withdrawal type if absent, and
    `aca_fpl_pct`/`aca_buffer_usd`/`aca_target_fpl_pct` on conversion limits/plan if absent.
  - `Threshold` (:431) = irmaa_tier_1|irmaa_tier_2|aca_cliff|medicaid — engine also emits
    threshold lines keyed `aca_target` (run.py `_thresholds` :410 emits one per headroom entry
    with a threshold; CliffKind includes `"aca_target"`, cliffs/common.py:12).
  - `Headroom.cliff` (:590) = aca|aca_silver|medicaid|irmaa — MISSING `"aca_target"`.
  - `CompareSide` (:899) = strategy|summary|chosen — MISSING the `aca` field Run B added:
    `AcaMetrics` = lifetime_aca_credit, lifetime_aca_cliff_loss, over_aca_cliff_years,
    over_aca_target_years, lifetime_tax, ending_balance, total_conversions,
    working_year_conversions, retired_year_conversions (all Decimal/tuple[int,...]).
  - There is NO fetch for `GET /api/strategies` (the catalog) in web yet. The endpoint now
    returns `{...existing fields..., presets: [{key,label,description,strategy,law}]}`.
- `web/src/StrategyPanel.tsx`: hardcoded `WITHDRAWAL_OPTIONS` (:14, no cap_fill),
  `CONVERSION_OPTIONS` (:22, has fill_to_threshold), `THRESHOLD_OPTIONS` (:29, no aca_target),
  `ScheduleSummary` renders limits incl. aca_cliff.
- `web/src/ProjectionPage.tsx`: `OUTPUT_TABS` (:55) includes `{ id: "cliffs", label: "Cliffs" }`
  — the plan's "Health and cliffs" tab is this existing Cliffs tab; extend it, do not add a tab.
- `web/src/CliffChart.tsx`: recharts LineChart drawing `rows[].thresholds` (key/label/basis/
  amount; basis taxable_income|magi; RANGE=1.25 visibility rule; CLIFF_INK for MAGI lines).
- `web/src/YearTable.tsx`: has an ACA section (`c.aca` :81); `display()` helper exported.
- `web/src/ComparePage.tsx`: version-compare UI with `c.metrics` rows (:120). The strategy
  compare API (`POST /api/strategies/compare`, api.ts :1145) takes exactly TWO sides.
- Tests: vitest + jsdom, `web/src/*.test.tsx`; helpers `testFixtures.ts`, `testServer.ts`,
  `setupTests.ts`. Label conventions live in `web/src/labels.ts` (+ labels.test.ts).
- Preset law flags: `StrategyPlan` CANNOT carry law flags. `aca_250_csr`'s preset object carries
  `law: {"aca_cost_sharing": true}` — when the UI applies a preset to a scenario it MUST merge
  the preset's `law` into `scenario.law` (and leave other law flags untouched).
  Getting this wrong silently loses the CSR modelling.

## Tasks
- **4.1 Cap controls + presets in StrategyPanel** (`web/src/StrategyPanel.tsx`, `api.ts`,
  `labels.ts`; test `web/src/StrategyPanel.test.tsx` — new file): add `cap_fill` to withdrawal
  options (friendly label), `aca_target` to threshold options, an "ACA MAGI cap" control
  (off / 400% / 250% / custom %) that sets the strategy fields, and preset buttons fed by
  `GET /api/strategies` (add the catalog fetch to api.ts; in tests, mock it — prefer fetching
  over hardcoding, but a hardcoded fallback constant is acceptable if mocking is fragile).
  Applying a preset sets `strategy` AND merges preset `law` into the scenario (see above).
  jsdom test: selecting the 250% cap/preset sets the fields and the run payload carries
  `magi_cap_fpl_pct: 250`, `aca_fpl_pct: 250`, and `law.aca_cost_sharing: true`.
- **4.2 MAGI-vs-cap visualisation** (`web/src/CliffChart.tsx`, `web/src/ProjectionPage.tsx`
  Cliffs tab, `web/src/YearTable.tsx`; tests `CliffChart.test.tsx` — new, extend
  `ProjectionPage.test.tsx`): the engine already emits an `aca_target` threshold line when a cap
  is set — make sure CliffChart plots it correctly (magi basis) and the web types accept
  `"aca_target"` (Headroom.cliff, Threshold). Year detail: ACA headroom section in plain English
  ("$X of MAGI room left under your 250% cap"); over-cap years highlighted with a plain-English
  note (e.g. "RMDs alone exceed the cap — unavoidable" where the engine flags it). No raw ids
  in user-facing text — follow labels.ts conventions.
- **4.3 Comparison view for cap strategies** (`web/src/ComparePage.tsx`, `web/src/StrategyBar.tsx`;
  test `web/src/ComparePage.test.tsx` — new): let the user pin two strategies (including the
  four presets, via the catalog) and compare them side by side on the Run B metrics — the new
  `aca` fields: lifetime PTC received, lifetime cliff loss, over-cap years, lifetime tax,
  ending balance, conversions split working vs retired. Plain-English labels. NOTE: the API is
  two-sided; do NOT build an N-way endpoint. Show two chosen sides (user picks from pinned
  preset/strategy options); if the plan's "three side by side" can't be done two-sided, present
  it as A vs B with the presets selectable — and say so in your report.
- **4.4 STRETCH (only if 4.1–4.3 are committed and green)**: ConversionChart/OptimizerPanel
  headroom overlay — conversion amounts vs remaining headroom in working years.

## Deviations from the plan (explicit, approved by the task author)
1. "Health and cliffs" tab = the existing `cliffs` tab (extend, don't add).
2. Compare is two-sided (API constraint); no N-way endpoint. Screenshot verification is out of
   scope for this run (no browser) — jsdom tests only; visual QA happens after the run.

## Out of scope
- Engine/API/Python changes (runs A+B are merged and frozen; pytest must stay at 736 passing).
- Deploying, chart bumps, Docker, servers. No `npm install` (node_modules is present; if it is
  genuinely missing, STOP and report).
- Never `git stash`. Do NOT push. Do not merge.

## Rules
- Red-first TDD per task where practical: write the failing jsdom test first for 4.1 (the
  payload-carrying test); for 4.2/4.3 tests may accompany implementation — note honestly in the
  report which tasks had a clean red run.
- One task per commit. Gate before every commit: `make check` fully green (lint + typecheck +
  pytest 736 + vitest with the new tests). Commit messages: `feat: ACA cap controls and presets
  in StrategyPanel`, `feat: MAGI-vs-cap chart and headroom labels`, `feat: cap strategy
  comparison view`, `feat: conversion headroom overlay (stretch)` (last only if done).
- Keep diffs idiomatic to the existing code (recharts patterns, TabBar/TabPanel, format helpers).
- Finish with a short report: what changed per task, red/green evidence, anything left for
  Run D (verification + ship), and any engine/API gap you found but did not fix.

## Acceptance
1. StrategyPanel offers cap_fill + aca_target with friendly labels, an ACA cap control, and the
   four presets from the catalog; applying `aca_250_csr` puts `law.aca_cost_sharing: true` on the
   scenario and the run payload carries cap 250 + buffer 5000.
2. CliffChart plots the `aca_target` line when a cap is set; year detail shows plain-English
   headroom and over-cap notes; no raw ids in UI text.
3. Compare view: two sides selectable from pinned presets/strategies, showing lifetime PTC,
   cliff loss, over-cap years, lifetime tax, ending balance, and working/retired conversion split.
4. `make check` green at HEAD: pytest 736 unchanged-passing, vitest ≥ 113 + new tests,
   ruff/mypy/tsc clean.
5. No engine/API files changed (`git diff --name-only 93a1ecf..HEAD` shows only `web/` files
   and TASK.md); no live data touched.