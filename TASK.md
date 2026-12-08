# TASK: performance phase C, faster Analyze Levers, compare claiming and Recommend (tasks C1-C5)

Follow the repo's CLAUDE.md. ONE approved change (five tasks, one commit each). Do ONLY these.

**PRIVACY: all tests, fixtures and benchmarks use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Plan: /opt/data/.hermes/plans/2026-12-08_performance.md. Baseline (docs/PERFORMANCE.md, `scripts/bench_engine.py`, bench scenario): project 0.126 s; analyze_levers 2.813 s / 20 project calls; recommend 1.888 s / 25 calls; compare_claiming (sample, reinvest off) 5.016 s / 81 calls. Profile: a projection is dominated by `step.solve`/`step.run` (tax solving per year), `compute_federal_tax`, pydantic model construction/copy (~20%); levers spend ~1/3 in `ceilings.largest_within`. Phase B (cache in `api/planner_api/projection_cache.py`, memory LRU + `projection_cache` table) already shipped for projection runs (main 073755e).

Cory: "Make the Recommend engine and Analyze Levers also run faster."

HARD RULE: results must stay BYTE-IDENTICAL to base (same rows, same order, same numbers, same JSON). Speed must never change a number. Verify by comparing serialized outputs old vs new on several synthetic scenarios in tests (keep the old serial implementation callable for the comparison, e.g. a `parallel=False` path, so the equivalence test runs both in-process).

## Read first
`engine/planner_engine/recommend/levers.py` (`analyze_levers`, `_candidates`, `compare_claiming`, `project_fixed`), `recommend/advisor.py` and `recommend/candidates.py` (how recommend evaluates candidates, `serial_evaluator`, `Evaluate`, paths), `api/planner_api/pool.py` and `simulation.py`/`recommendations.py` (how the pool is used today and its worker-count/cgroup logic), `api/planner_api/strategies.py` (levers and compare endpoints), `engine/planner_engine/step.py`, `ceilings.py`, `tax/federal.py`, `projection_cache.py`, `docs/PERFORMANCE.md`.

## Tasks
### C1 - cache whole lever and claiming results
Extend the Phase B machinery so the API endpoints that call `analyze_levers` and `compare_claiming` (strategies.py) answer from the same memory+table cache: key = projection_cache key of the request scenario plus an operation tag ("levers", "claiming"); only successes; `X-Cache` header; byte-identical body hit vs miss. Also the job runner path in strategies.py line ~203 if applicable. Recommend runs are stored runs already (leave the stored-run flow as is; do not cache recommendation jobs). Tests as in Phase B: hit/miss, identical bytes, errors not cached, rules/engine change misses.
Commit: `perf: cache analyze levers and claiming comparisons`

### C2 - evaluate lever candidates in parallel
In `analyze_levers` and `compare_claiming` the candidate projections are independent: evaluate them concurrently through the existing process pool (`pool.py`, worker count logic and `WorkerFailure` error handling reused; see how Monte Carlo/recommend use it) with these constraints: results collected in the ORIGINAL candidate order; the dedupe-by-key and skip logic unchanged; fall back to the serial path when the worker count is 1, the candidate count is small (below 4), or the pool is unavailable; errors surface as before (same exception types/messages, RulesBlockedError etc.). Keep the serial function as `parallel=False` for tests. Tests: parallel vs serial equivalence (JSON equal) on at least 4 synthetic scenarios incl. early-claim reinvest, property sale/rental, single filer; error propagation (blocked rule) same type; ordering preserved.
Commit: `perf: evaluate lever candidates in parallel with identical results`

### C3 - Recommend: reuse and parallelise
Inspect `advisor.recommend`/`candidates`: it already may use the pool for paths. Find redundant work: identical candidate scenarios evaluated more than once across rounds (memoise by candidate key within a run, in memory only), the fixed baseline projection recomputed, rules lookups repeated per candidate. Implement the safest wins only (per-run memoisation keyed on the candidate scenario JSON hash; reuse of the baseline projection), results identical including `truncated` semantics (budget-based truncation must not change which candidates are evaluated when the budget is not hit; when the time budget IS hit, faster evaluation may legitimately cover more candidates, document it). Tests: same inputs with `max_candidates` set (not time-bound) => identical `RecommendationResult` JSON old vs new; memo hit counters in a test.
Commit: `perf: recommend memoises repeated candidates and reuses the baseline`

### C4 - hot path in the tax solver
Profile again (`scripts/bench_engine.py` profile output) and optimise the top items WITHOUT changing results: e.g. `ceilings.largest_within` (bracket-fill searches: fewer iterations via bracket boundaries/bisection that converges to the SAME value, memoise pure sub-results per (year, status, taxable inputs)), `compute_federal_tax` bracket lookups (precomputed cumulative bracket tables per rules object, built once), avoid repeated pydantic `model_copy`/validation in inner loops (construct once, `model_construct` only where inputs are already validated), cache pure tax functions with `functools.lru_cache` on hashable (Decimal, status, year, rules id) tuples. Do only changes you can prove identical with the equivalence tests; skip anything risky and say so. Record before/after of `bench_engine.py` in docs/PERFORMANCE.md.
Commit: `perf: faster tax solver hot paths with identical results`

### C5 - verify, document
Add an equivalence test that runs `project` on 6 synthetic scenarios and compares the JSON to stored golden hashes? NO (goldens rot): instead compare against the unoptimised path where C4 kept one, else rely on the existing 949-test suite (which already asserts many exact numbers). Update `docs/PERFORMANCE.md` with a final table: baseline vs now for project, analyze_levers, recommend, compare_claiming, cached levers request. Full `make check`.
Commit: `docs: phase C performance results`

## Baseline
Branch `cc/perf-levers` from main (073755e). Expected green: pytest 949, vitest 303, lint/types clean.

## Rules
- One task per commit, EXACT messages. Red first where testable (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. NEVER run `pkill -f` or kill processes.
- Out of scope: UI, Monte Carlo, schema, olares/, version bumps.

## Acceptance
1. Levers/claiming endpoints cached (X-Cache, identical bytes). 2. Parallel candidate evaluation with identical results and ordering. 3. Recommend memoisation, identical for a fixed candidate count. 4. Hot-path speedups with identical results (list what you skipped and why). 5. `make check` exit 0, counts at or above baseline. 6. `git diff --name-only 073755e..HEAD` only under engine/, api/, scripts/, docs/, tests/ (+TASK.md). 7. No push/deploy/restart/stash. 8. Final report: before/after table, anything not proven identical, deviations.
