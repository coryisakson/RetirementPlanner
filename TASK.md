# TASK: Run A — ACA cliff strategies, engine Phases 0–2 (plan Tasks 0.1, 1.1–1.4, 2.1–2.3)

Follow the repo's CLAUDE.md. This is a MULTI-TASK run from an approved plan — do ONLY the tasks
listed below, in order, one task per commit.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or
screenshot Cory's live plan data or database contents. Do not modify or delete any saved plans
or versions. Do not touch the live app or database in any way.**

## Why (user request)
Cory wants ACA-cliff strategies: keep MAGI under a configurable federal-fpl cap — BOTH the 400%
PTC cliff and the 250% CSR cliff — via cap-aware Roth conversions during working years and
cap-aware withdrawals in retirement, with a safety buffer below the caps (his words, Dec 6:
"safely buffer below the caps"). His ACA-covered years are his Idaho years before Medicare.
He also asked for a CSR cost-sharing factor on medical spend ("ACA should have some cost
sharing factor, so yes include that").

## Source of truth
Full task specs with red/green steps and file lists: read
`/opt/data/.hermes/plans/2026-12-06_111532-aca-cliff-strategies.md` and implement **Phases 0, 1
and 2** (Tasks 0.1, 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.3) in that order. Line anchors in the plan
may have drifted — trust grep. Where this brief and the plan disagree, the plan wins.

## Baseline
Branch `cc/aca-cliff-strategies`, HEAD `941ee94` (= main). Green baseline: **pytest 659 passed;
vitest 112 across 20 files**; ruff/mypy/tsc clean. Nothing existing may be deleted or weakened.

## Scope summary (verify each against the plan)
- **0.1** Identity proof: `aca_cliff=True` behaviour ≡ a parameterized 400% cap (test first).
- **1.1** `ConversionLimits`: add `aca_fpl_pct: int | None` (100–800) and `aca_buffer_usd: int = 0`;
  effective MAGI target = `aca_fpl_pct`% × FPL − `aca_buffer_usd`; parameterized bisection;
  `aca_cliff` bool unchanged.
- **1.2** Conversion cap honours the parameterized target; precedence: explicit `aca_fpl_pct` > bool.
- **1.3** API pass-through for the new fields (`scenario_schema.py`, optimizer/schema surface).
  Repo convention: adding scenario fields bumps `SCHEMA_VERSION` (now 11) with a migration that
  leaves stored rows untouched (JSON upgrades on read) — follow the v10→v11 SOFA precedent.
- **1.4** Near-cap warnings/traces for conversions (reuse `near_cliff_margin` patterns).
- **2.1** `WithdrawalKind.cap_fill` + `WithdrawalStrategy.magi_cap_fpl_pct` +
  `magi_buffer_usd` (effective cap = pct% × FPL − buffer); withdrawal policy fills the spending
  gap while keeping MAGI at/below the effective cap; API pass-through.
- **2.2** `tax_minimizing` optimizer never produces MAGI-over-cap years when a feasible cap_fill
  exists; levers list the cap lever with engine-run savings.
- **2.3** CSR cost-sharing factor on medical spend: opt-in flag (default OFF → byte-identical to
  baseline); in ACA-coverage years patient out-of-pocket = `medical_annual` × tier patient share
  (≤150% FPL → 0.06, 150–200 → 0.13, 200–250 → 0.27, >250 → 0.30; tier bounds inclusive —
  exactly 250% FPL keeps the 27% tier, per Cory 2026-12-06; derived from the 94/87/73/70
  AV tiers already in `rules/2026.yaml`); factors live in rules YAML with provenance entries
  (HHS CSR/AV definitions; first-order approximation — say so in the provenance note). Apply
  where `medical_annual` is added to spending in `projection/run.py` (~line 987), ACA-coverage
  years only. Grep `aca_subsidy_cliff` for the existing law/scenario flag resolution pattern.

## Out of scope (do NOT do)
- Phase 3: presets (`aca_400`, `aca_250_csr`, `convert_early_shift`), optimizer cap presets,
  comparison view.
- Phase 4: ALL UI work (ScenarioForm, projection page, CliffChart, web/src entirely).
- No chart/deploy changes, no Docker, no servers needed (pytest + vitest only).

## Rules
- **Red-first TDD per task**: write the failing tests, run them, record the red output, then
  implement to green. One task per commit (message per the plan, e.g. `feat: parameterized ACA
  FPL cap on Roth conversions`).
- **No-regression**: with new fields at defaults (None/0/flag off), existing behaviour must be
  unchanged — Task 0.1's identity test and Task 2.3's flag-off identity test prove it.
- Gate: `make check` fully green before you finish (pytest, vitest, ruff, mypy, tsc). Fix any
  formatting/lint on files you touched yourself.
- Strict types; comment why, not what; keep ruff line length clean.
- If you hit a session limit or a blocker on one task: commit everything green so far, write
  progress notes into `TASK-REPORT.md`, and stop cleanly — do not leave half-failed tests.

## Hard constraints
- Do NOT push, do not open a PR, do not merge, do not deploy, do not restart any app or service.
- Never `git stash`. Kill any process you start by EXACT PID (never pkill with a pattern).
  Delete `data/planner.db*` ONLY if you created them (you should not need any server).
- Do not modify saved plans, versions, or any database.

## Acceptance
1. Every task's tests failed first (red) then passed (green) — red→green evidence in your report.
2. `aca_fpl_pct=None` + `aca_buffer_usd=0` + flag-off paths are behaviourally identical to
   baseline (identity tests pass).
3. `make check` exit 0; commits stay on branch `cc/aca-cliff-strategies`; nothing pushed.
4. Finish with a short report: tasks completed, commit list, test counts before/after,
   make-check status, caveats, and anything left for Run B.