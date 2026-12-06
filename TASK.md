# TASK: Run B — ACA cliff strategies, engine Phase 3 (plan Tasks 3.1, 3.2, 3.3)

Follow the repo's CLAUDE.md. This is a MULTI-TASK run from an approved plan — do ONLY the tasks
listed below, in order, one task per commit.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or
screenshot Cory's live plan data or database contents. Do not modify or delete any saved plans
or versions. Do not touch the live app or database in any way.**

## Why (user request)
Cory wants one-click ACA-cliff strategies and an optimizer that respects his MAGI cap, plus a
comparison view that lets him judge 400% vs 250% vs no-cap. Run A (merged, main `4cd56a8`)
delivered the engine primitives: parameterized ACA MAGI cap on conversions (`ConversionLimits.aca_fpl_pct`
+ `aca_buffer_usd`), `cap_fill` withdrawal policy (`magi_cap_fpl_pct`/`magi_buffer_usd`),
`fill_to_threshold` with parameterized `aca_target`, cap-aware `tax_minimizing`, and the opt-in
CSR cost-sharing law flag `law.aca_cost_sharing`. Phase 3 builds the user-facing surfaces on top.

## Source of truth
Full task specs: read `/opt/data/.hermes/plans/2026-12-06_111532-aca-cliff-strategies.md`,
section "Phase 3" (Tasks 3.1, 3.2, 3.3), and implement them in that order. Line anchors in the
plan may have drifted — trust grep. Where this brief and the plan disagree, the plan wins
(EXCEPT the UI-wiring carve-out below, which is explicit).

## Baseline
Branch `cc/aca-run-b`, HEAD `4cd56a8` (= main, Run A merged). Green baseline: **pytest 712
passed; vitest 113 across 20 files**; ruff/mypy/tsc clean. Nothing existing may be deleted or
weakened.

## Scope summary (verify each against the plan)
- **3.1 Strategy presets** — create `engine/planner_engine/strategies/presets.py` with four
  presets, each a valid `StrategyPlan` that runs clean on the sample scenario:
  - `aca_400`: `cap_fill` withdrawal @ 400% FPL + $5,000 buffer + `fill_to_threshold` with
    `aca_target` 400.
  - `aca_250_csr`: same @ 250% + CSR cost-sharing ON (scenario `law.aca_cost_sharing=true`).
    Label it as the plan says: keeps silver-plan cost-sharing reductions, modelled as an
    AV-based patient share, not actual claims.
  - `convert_early_shift`: aggressive working-year conversions even where MAGI exceeds the cap
    (Q4 variant), then `cap_fill` + capped conversions in ACA years.
  - `no_cap_baseline`: today's default strategy (guard against drift).
  All cap presets carry the $5,000 safety buffer (Q3). Expose them on the catalog surface
  `GET /api/strategies` (`api/planner_api/strategies.py` `list_strategies` ~:101,
  `StrategyCatalog` ~:55-63). REUSE Run A's cap primitives — do not re-implement cap logic.
- **3.2 Optimizer cap constraint** — `engine/planner_engine/optimize/roth.py` (+ `verify.py`,
  which today only checks the `aca_cliff` bool ~:88-96): the Roth optimizer minimises lifetime
  tax + cliff cost subject to `aca_fpl_pct` when set. API passthrough via
  `api/planner_api/optimizer.py` request body if needed (`scenario_schema.py` ~:261 already
  defaults the fields). Hard requirement: WITHOUT a cap the schedule matches current behaviour
  byte-for-byte (golden test).
- **3.3 Comparison metrics** — `api/planner_api/strategies.py` `CompareSide` (~:79) and
  `engine/planner_engine/recommend/compare.py`: each side carries the ACA numbers Cory needs to
  judge 400 vs 250 vs no-cap: lifetime premium tax credit received, lifetime cliff loss,
  over-cap/over-target years, lifetime tax, ending balance, and total conversion amount +
  working-year conversion split. Purely additive fields — existing consumers keep working.

## UI carve-out (explicit deviation from the plan's 3.1 file list)
`web/src/StrategyPanel.tsx` preset buttons and ALL other `web/` work belong to Run C (Phase 4),
which runs AFTER A+B are verified. Do NOT touch `web/` in this run. The plan's "Run B/C wiring"
note on StrategyPanel resolves to Run C.

## Out of scope (do NOT do)
- Phase 4 / Run C: all UI work (`web/` entirely).
- Run A tasks (already merged): conversion caps, cap_fill, fill_to_threshold target, tax_minimizing
  cap awareness, CSR factor, schema 12 migration.
- No chart/deploy changes, no Docker, no servers (pytest + vitest only — vitest should be
  untouched and stay green).

## Rules
- **Red-first TDD per task**: write the failing tests, run them, record the red output, then
  implement to green. One task per commit.
- Tier boundaries are INCLUSIVE (Cory, 2026-12-06): exactly 250% FPL keeps the 27% CSR tier;
  only >250% is over. Do not change `csr_patient_share` semantics.
- Gate before every commit: `make check` (lint + typecheck + pytest + vitest) fully green.
  Commit messages: `feat: ACA cliff strategy presets`, `feat: optimizer respects ACA MAGI cap`,
  `feat: ACA metrics in strategy comparison`.
- Tests: `tests/test_strategy_presets.py`, `tests/test_optimizer_aca_cap.py`,
  `tests/test_compare_aca_metrics.py` (synthetic scenarios; reuse existing fixture style, e.g.
  `api/planner_api/sample.py` and Run A's `tests/test_withdrawal_cap_fill.py`).
- Do NOT push, do not deploy, do not restart any app or service. Never `git stash`.
- Finish with a short report: what changed per task, red/green evidence, what is left for Run C.

## Acceptance
1. Four presets exist, are valid `StrategyPlans`, run clean on the sample scenario, and are
   served by `GET /api/strategies`; `aca_250_csr` sets `law.aca_cost_sharing=true`; all cap
   presets carry a $5,000 buffer.
2. `convert_early_shift` produces working-year conversions (incl. over-cap where the scenario
   allows) and zero over-cap years in ACA years where feasible.
3. Optimizer with cap 250 never schedules a conversion pushing MAGI over 250% × FPL − buffer;
   without a cap the schedule is byte-identical to baseline (golden test).
4. `verify.py` enforces `aca_fpl_pct`, not just the `aca_cliff` bool.
5. Compare sides carry: lifetime PTC, lifetime cliff loss, over-cap/over-target years, lifetime
   tax, ending balance, total conversions + working-year conversion split; a compare of
   [no_cap_baseline, aca_400, aca_250_csr] returns correct values on the sample scenario.
6. `make check` green at HEAD: pytest ≥ 712 + new tests, vitest 113 unchanged, ruff/mypy/tsc clean.
7. `web/` untouched (`git diff --name-only 4cd56a8..HEAD` shows no `web/` files).
8. No live data touched; all fixtures synthetic.