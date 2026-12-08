# Performance notes

All numbers come from SYNTHETIC scenarios (`planner_api.sample` plus extras built in
`scripts/bench_engine.py`). No real plan data is used.

## Benchmark (baseline, before any caching)

Reproduce: `.venv/bin/python scripts/bench_engine.py` (add `--no-profile` to skip cProfile).

Scenario: the sample plus 5 extra accounts (10 total), two properties (one rented, one sold in 2038),
early-claim reinvest on, 2026-2065 (40 years). Best of 3 wall times, one process.
Recommend runs with `paths=2, seed=4, max_candidates=12` (serial evaluator).
A "project call" is one full year-loop run (`project_fixed`, which `project` wraps).

| operation | seconds | project calls |
|---|---:|---:|
| project | 0.126 | 1 |
| compare_claiming (bench scenario) | 0.000 | 0 (no-op while early-claim reinvest is on) |
| compare_claiming (sample, reinvest off) | 5.016 | 81 |
| analyze_levers | 2.813 | 20 |
| recommend | 1.888 | 25 |

Profile highlights (cumulative): a projection is dominated by `step.solve` / `step.run` (tax solving
per year), `compute_federal_tax` and pydantic model construction/copy (about 20% of a projection).
Levers spend about a third of their time in `ceilings.largest_within` (bracket-fill searches).
Levers and Recommend are many projections each (20 and 25 here), which is where phase C should look.

## Projection cache

`POST /api/projection/run` and `POST /api/plans/{id}/versions/{n}/run` answer from a cache when
nothing changed. Key (`api/planner_api/projection_cache.py`): SHA-256 over the canonical scenario
JSON, the engine version, the scenario `SCHEMA_VERSION` and a fingerprint of every `*.yaml` under
the rules directory (recomputed only when a file's mtime or size changes). Lookup order: in-process
LRU (64 entries), then the `projection_cache` table (pruned to the newest 500 rows), then the
engine. Only successful results are stored; 409 and 422 never are. The response carries
`X-Cache: hit` or `miss`, and the body is the same bytes either way. The overview header shows
"Updated · cached" for a hit.

Limits worth knowing: `verified_rules()` is cached per process, so editing a rules file while the
server runs changes the key (a new entry) but not the rules the engine already loaded; restart after
editing rules, as before. Recommend, Levers, Monte Carlo and the other endpoints are not cached.
A saved version's run still checks the older per-version `result_cache` table first.

Cold vs cached on the bench scenario, through `TestClient` (median of 5, one process):

| request | time |
|---|---:|
| cold (engine run, `X-Cache: miss`) | 151 ms |
| cached, in memory (`hit`) | 4.4 ms |
| cached, from the table in a fresh app (`hit`) | 8.2 ms |

## Verification

`tests/test_projection_cache_equivalence.py` posts six synthetic scenarios (sample, bench,
early-claim reinvest, rented and sold property, single filer, mortgage) and asserts the miss,
memory-hit and table-hit bodies are byte-identical to the direct engine run. The same six were also
posted to a `git worktree` of main (dce0f9c) and to this branch: the SHA-256 of every response body
is identical to base, for the miss and for the hit.
