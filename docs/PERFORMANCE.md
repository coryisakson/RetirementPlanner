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
editing rules, as before. Levers and claiming are cached too (phase C); Recommend (stored runs), Monte Carlo and the other endpoints are not.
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

## Phase C: levers, claiming and Recommend

All numbers: the same synthetic bench scenario and sample, one machine (24 CPUs, up to 8 workers).

| operation | baseline | now | how |
|---|---:|---:|---|
| project | 0.126 s | 0.11 s | hot paths (C4) |
| analyze_levers (bench, 20 runs) | 2.81 s | 1.5 s through the API (pool); 2.6 s serial | C2 pool, C4 |
| compare_claiming (sample, 81 runs) | 5.02 s | 2.3 s through the API (pool); 4.8 s serial | C2 pool |
| recommend (bench request, serial evaluator) | 1.89 s | 1.6 s | C4 (heir-tax cache, no re-validation in `grow`) |
| levers request, cached (`X-Cache: hit`) | 2.8 s | 5.2 ms | C1 |
| claiming request, cached | 5.0 s | 3.8 ms | C1 |

`bench_engine.py` keeps best of 3 in one process, so its second and third runs see warm caches; the
first (cold) run is what the "now" column quotes where they differ.

**C1 cache.** `POST /api/strategies/levers`, `/social-security` and the stored
`/api/plans/{id}/versions/{n}/levers|social-security` answer from the projection cache. Key: the
projection key plus an operation tag (`levers` / `claiming`), so projection keys are unchanged.
Only successes are stored; `X-Cache` and byte-identical bodies as in phase B. Timelines are not cached.

**C2 parallel candidates.** `analyze_levers` and `compare_claiming` take an optional
`parallel_map`; the API passes `pool.ProjectionPool`, which runs the candidates in the spawn
process pool (scenarios cross as JSON, results come back in the original order). Dedupe and skip
logic run before any projection. It stays in-process for one worker, fewer than 4 candidates, or if
the pool cannot start or breaks (the serial run then reproduces any error exactly). Blocked rules and
`ValueError` keep their types and messages; the first failing candidate in order wins.

**C3 Recommend.** Review found no repeated candidate work to remove: the per-run memo keyed on
the scenario hash already existed (each distinct candidate is evaluated once, the incumbent re-run in
every decision is a memo hit), rules projection is already shared, and the final fixed-return projection is a different
run from the baseline path runs, so there is no baseline projection to reuse. Added `SearchStats`
(memo hits, evaluations) and tests. The production run already evaluates each candidate's paths in
the pool; evaluating several candidates at once was skipped because it would change which
candidates a time or count budget reaches. With a time budget, faster evaluation may legitimately
cover more candidates; with `max_candidates` the evaluated set is identical.

**C4 hot paths (all proven identical).** (1) `check_runnable` caches the blocked values per
(rule set identity, features) when no RMD birth dates are involved. (2) `HeirTax.extra` caches per
(heir, inflation, start year, rules identity, year, amount, exponent). (3) `grow` builds its
`GrowthRecord`/`TraceEntry` with `model_construct` (all fields are already `Decimal`s).
Skipped as not provably identical or not worth it: memoising `grow` or `compute_federal_tax` on
pydantic equality (equal values with different Decimal exponents would share an entry and could change
JSON bytes; only ~18% of tax calls repeat anyway), fewer iterations in `largest_within` (already
secant/bisection; its cost is the tax evaluations), `model_construct` elsewhere (some callers
pass ints that validation turns into `Decimal`s).

## Verification (phase C)

`scripts/equiv_hashes.py` prints a SHA-256 of the serialized `project`, `analyze_levers`,
`compare_claiming` and `recommend` output on the six synthetic variants; run on a `git worktree` of
base 073755e and on this branch the 24 hashes are identical. In the test suite:
`tests/test_levers_parallel.py` (parallel vs serial JSON on 4 + 4 scenarios, ordering, errors,
fallbacks), `tests/test_analysis_cache.py`, `tests/test_recommend_memo.py`,
`tests/test_perf_identical.py`, plus the existing suite.

### Intentional hash change: leftover income is spent while working

Engine rule change (schema 21): in a working year the income left after tax, contributions and
planned spending is reported as `leftover_spent` and not deposited. Every `project`, `levers`,
`claiming` and `recommend` hash on the synthetic variants therefore differs from the pre-change
checkout by design (lower brokerage balances, less investment income, less tax). The fixtures
`tests/fixtures/pre11_sample.json` and `pre12_sample.json` were regenerated for the same reason.
`scripts/equiv_hashes.py` hardcodes no expected values and was not changed.

### Intentional hash change: explicit reinvestment (schema 22)

Retired-year surplus, property-sale proceeds and the Roth-conversion tax source are now explicit
options (`reinvest_surplus`, `sale_proceeds_to`/`sale_reinvest_pct`, `tax_paid_from`). With none set,
surplus and sale proceeds are spent and reported (`surplus_spent`, `sale_proceeds_spent`) rather
than deposited, so the `project`, `levers`, `claiming` and `recommend` hashes differ again by design.
Fixtures `pre11_sample.json` and `pre12_sample.json` were regenerated (`scripts/regen_pre11_fixture.py`,
`tests/regression_fixture.py`). `scripts/equiv_hashes.py` still hardcodes nothing.
