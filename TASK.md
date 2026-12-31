# TASK: shrink the codebase without losing features or quality (BMAD shrink audit, batch 1)

Owner approval (Cory, 2026-12-31): apply the LOW-risk findings of the BMAD audit, and remove the
pre11 regression fixture (R1). Medium-risk items are OUT of scope for this run unless listed below.

## Inputs (read all four first)
- /opt/data/cache/scratch/shrink/engine.md
- /opt/data/cache/scratch/shrink/api.md
- /opt/data/cache/scratch/shrink/web.md
- /opt/data/cache/scratch/shrink/tests.md

## In scope
1. Every finding rated `low` (or `none`) in the four reports, in each report's suggested order.
2. R1 from tests.md: delete tests/fixtures/pre11_sample.json, its test in tests/test_survivor_years.py,
   scripts/regen_pre11_fixture.py and the doc/comment mentions (keep pre12 and premiums26 fixtures).
3. Correction to engine.md T1: the two `test_saved_plans_project_byte_identically` tests are NOT
   verbatim copies (ls1 checks the sample's three places; ls5 checks `_fingerprint(moved) == SAVED_WITH_MOVE`).
   MERGE them into ls1 keeping every assertion; do not drop any.

## Hard rules
- Re-verify each dead-code claim with `git grep` over the whole repo before deleting. If a claim is
  wrong, skip it and list it in the report.
- Computed results must not change: do NOT bump the engine `__version__`, SCHEMA_VERSION, migrations,
  rules YAML, serialized/stored result fields, API response shapes, OpenAPI paths or user-visible text.
  If a finding would change any of these, skip it and report it.
- Never remove validation, error handling, security, accessibility, tax-rule logic, migrations or
  saved-plan compatibility. A test may only go if the report names the surviving test; check that the
  survivor exists and asserts the same behaviour.
- Commit in small logical batches (one per area/category), each with `make check` green before the
  next. Use `make check` exit status, never a piped tail.
- Do NOT push. Do not touch data/ or any planner.db.

## Report at the end
Per commit: findings applied (ids), lines removed (git diff --shortstat), findings skipped and why,
final `make check` result with test counts, and anything not verified.
