# TASK: performance phases A and B, benchmark then projection cache (tasks B1-B5)

Follow the repo's CLAUDE.md. ONE approved change (five tasks, one commit each). Do ONLY these.

**PRIVACY: all tests, fixtures and benchmarks use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database (the live data dir); tests use temp dirs.**

Plan: /opt/data/.hermes/plans/2026-12-08_performance.md (read it). Cory: "Project re-runs a lot. Make it faster and cache it if nothing changes between saves and loads." The UI re-runs `POST /api/projection/run` (and the version run endpoints) on open and on every input change (debounced).

HARD RULE: results must stay BYTE-IDENTICAL to base. Speed/caching must never change a number or a response body. Cache only pure functions of (scenario, rules, engine version).

## Read first
`api/planner_api/projection.py` (`run_projection`, `call_engine`, `verified_rules`, `rules_dir`), the version run endpoints in `plans.py` (search `/run`), `engine/planner_engine/projection/run.py::project`, `api/planner_api/db/` (engine, migrations; how tables are added; `SCHEMA` / migration pattern), `scenario_schema.py`, `rules/` loading (`verified_rules`), `engine` version constant, `api/planner_api/pool.py`.

## Tasks
### B1 - benchmark script (measure, no behaviour change)
`scripts/bench_engine.py` (run with `.venv/bin/python scripts/bench_engine.py`): builds a SYNTHETIC large scenario (use the sample from `planner_api.sample` as the base, then add several accounts, two properties incl. one rented and one sold, early-claim reinvest on, 40-year horizon) and times, best of 3: `project`, `compare_claiming` if it exists, `analyze_levers`, `recommend` (fixed small time budget/seed so it is repeatable), reporting wall time and the NUMBER OF `project` CALLS each makes (count by wrapping/monkeypatching `project` in the module namespaces that call it). Print cProfile top 20 cumulative for `project` and for `analyze_levers`. Write the baseline numbers into new `docs/PERFORMANCE.md` (a table: operation, seconds, project calls) with the command to reproduce. Test: a smoke test that the script's functions run on the small sample quickly (do not run the full benchmark in tests).
Commit: `perf: engine benchmark script and baseline numbers`

### B2 - cache key
`api/planner_api/projection_cache.py`: `cache_key(scenario, rules_fingerprint) -> str` = SHA-256 over canonical JSON of the scenario (sorted keys, no whitespace, via the pydantic dump used for storage), the engine version, the scenario SCHEMA_VERSION and a fingerprint of the verified rules files that are actually loaded (hash of the bytes of the rules YAML files in `rules_dir()` plus any rules the engine reads; compute once per process and per mtime). Tests: same scenario => same key; reordering dict keys => same key; changing any input field, the engine version or a rules byte => different key.
Commit: `perf: projection cache key (scenario, engine version, rules)`

### B3 - server cache
In front of `run_projection` and the saved-version run endpoint: an in-process LRU (64 entries, thread-safe, stores the serialized response bytes) plus a persistent table `projection_cache(key TEXT PRIMARY KEY, result_json TEXT, engine_version TEXT, created_at TEXT)` created through the existing migration mechanism; pruned to the newest 500 rows. Lookup order: LRU, table, engine. Only successful results are cached (never 409/422). Add response header `X-Cache: hit` or `miss`. The response BODY must be byte-identical for hit and miss. Do not change any other endpoint behaviour. Tests: miss then hit (header + identical bytes); different scenario misses; error not cached; table survives a new process (new app instance on the same db); pruning at 500; rules/engine change misses.
Commit: `perf: cache projection results in memory and in the database`

### B4 - UI shows it, no extra work
In the web client, read `X-Cache` where the run result is received (api.ts) and show "cached" next to "Updated" in the overview header status when it was a hit (no layout change at 800-1440px; header stays one line). If reading the header needs CORS/fetch changes, keep it minimal. Tests for the label.
Commit: `feat(ui): header status shows when a result came from the cache`

### B5 - verify and document
Dual-run: with `git worktree` of main (name `wt-base`, NOT stash) run `project` on 6 synthetic scenarios (the sample, the bench scenario, one with early-claim reinvest, one with a rented and a sold property, one single-filer, one with the mortgage) through the real API app (TestClient) cached vs uncached vs base and assert byte-identical response bodies; commit this as a test that compares cached to uncached (base comparison is the assistant's job). Measure and record in `docs/PERFORMANCE.md`: cold vs cached request time on the bench scenario via TestClient. Full `make check`.
Commit: `docs: performance notes and cache verification`

## Baseline
Branch `cc/perf-cache` from main (dce0f9c). Expected green: pytest 919, vitest 297, lint/types clean.

## Rules
- One task per commit, EXACT messages. Red first where testable (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. NEVER run `pkill -f` or kill processes.
- Out of scope: engine algorithm changes (that is phase C), Monte Carlo, olares/, version bumps.

## Acceptance
1. Benchmark script and baseline numbers in docs/PERFORMANCE.md (call counts for Levers and Recommend included). 2. Cached repeat of an unchanged scenario returns without running the engine, byte-identical body, `X-Cache` header. 3. Survives restart via the table. 4. Errors never cached; rules/engine changes miss. 5. `make check` exit 0, counts at or above baseline. 6. `git diff --name-only dce0f9c..HEAD` only under api/, web/, scripts/, docs/, tests/ (+TASK.md). 7. No push/deploy/restart/stash. 8. Final report: baseline timings and project-call counts for Levers/Recommend, cold vs cached times, deviations.
