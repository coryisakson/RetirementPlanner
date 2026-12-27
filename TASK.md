# TASK: Separate inflation assumption for health costs (`assumptions.health_inflation`)

Follow the repo's CLAUDE.md. One feature, one PR.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or
screenshot Cory's live plan data or database contents. Do not modify or delete any saved plans
or versions. Do not touch the live app or database in any way.**

## Environment
- Use `.venv/bin/python -m pytest` and `make check` (ruff, mypy --strict on `engine/`, eslint,
  vitest). Never create a venv, pip install, or run bare `python`.
- Gate: `make check` must pass end to end. Run it directly; do not pipe it in a way that masks
  the exit code.

## Why
Health costs (insurance premiums, deductibles, copays) historically rise faster than general
inflation — the user's 2024 advisor plan escalates health insurance at 5%/yr against 3.1% general
inflation. Today every entered health dollar is indexed with the single `assumptions.inflation`
spending index (`spend_index` in `engine/planner_engine/projection/run.py`), so there is no way
to express "health costs grow at their own rate". Add an optional Assumptions-level rate.

## What to build
1. **Engine model** — `engine/planner_engine/projection/models.py`, class `Assumptions`
   (~line 199): add
   `health_inflation: Annotated[Decimal, Field(ge=-0.5, le=0.5)] | None = None`
   with a comment: separate yearly inflation for entered health costs; `None` indexes them with
   the general `inflation` assumption exactly as before.
2. **Engine indexing** — `engine/planner_engine/projection/run.py` (verify these anchors; line
   numbers may have drifted):
   - `infl = InflationIndex(path, a.inflation, scenario.start_year)` (~line 1397, with
     `a = scenario.assumptions` ~line 1368). Add
     `health_infl = InflationIndex(path, a.health_inflation, scenario.start_year) if a.health_inflation is not None else None`
     — same `path`, so a `YearlyPath` with its own inflation still governs, matching how `infl`
     behaves (~line 1395 comment).
   - In the year loop, `spend_index = infl(years_in) if scenario.spending.indexed else Decimal(1)`
     (~line 1728): add `health_index` = `spend_index` when `health_infl is None`, else
     `health_infl(years_in) if scenario.spending.indexed else Decimal(1)`. The "Rise with
     inflation" toggle gates health costs too — `PhaseHealthCosts` is documented as "indexed like
     spending".
   - Pass `health_index` (not `spend_index`) into `_health_costs(...)` (~line 331: its
     `premium_annual`, `out_of_pocket_annual` and the `spending.medical_annual` household
     fallback all index with it) and into `_hsa_medical_caps(...)` (~line 288, called ~line 2019:
     the cap is a medical-dollar figure compared against the health-indexed `medical`, and
     `models.py` ~line 590 groups `spending.medical_annual` with
     `accounts[].contributions.hsa_medical_while_working`). Rename the `_health_costs` parameter
     to `health_index` and fix its docstring.
   - Trace: `health_costs_entered` currently emits `lines | {"spending_index": spend_index}`
     (~line 390). When `health_inflation` is None the trace must stay byte-identical to today.
     When set, the index line must name and show the health index (key `health_index`) and the
     step description must say entered health costs index with the health inflation assumption
     (falling back to the spending index when unset). Grep for readers of `spending_index` from
     this step (web/, tests/, golden files) and adapt them.
   - Update the `PhaseHealthCosts` docstring (~line 259, "indexed like spending") to mention the
     health inflation assumption with fallback to general inflation.
   - **Out of scope, do NOT change:** computed premiums (`_person_health` ~line 424, ACA
     slcsp/premium, Medicare Part B, IRMAA — they stay on the general `infl` because credits and
     thresholds are indexed by the inflation assumption), `RuleBook(verified_rules,
     a.inflation)`, general spending indexing, wages, and the other `a.inflation` readers in
     `recommend/`, `optimize/`, `simulate/` (levers.py ~718-740, verify.py ~59, roth.py ~167/235,
     simulate/run.py ~355, advisor.py ~100). If you find further readers where a health rate
     would naturally apply, list them in your report; do not change them.
3. **Engine version** — `engine/planner_engine/__init__.py`: `__version__` "0.0.4" → "0.0.5"
   (results change when the field is set; projection caches key on it).
4. **Schema** — `api/planner_api/scenario_schema.py`: `SCHEMA_VERSION` 26 → 27; add
   `_v26_to_v27` following the `_v25_to_v26` pattern (additive optional field: return `data`
   untouched; docstring says saved plans keep projecting exactly as before because the model
   defaults it to `None`); register `26: _v26_to_v27` in `MIGRATIONS`. Update the hard pin
   `tests/test_api_hsa_medical.py:51-52` (`assert SCHEMA_VERSION == 26`) to 27 following its
   comment convention.
5. **Assistant param** — `api/planner_api/assistant/fields.py`: add
   `Param("assumptions.health_inflation", "Health cost inflation rate", "rate")` after the
   inflation Param (~line 57). Verify the read-back and the setter handle `None`/blank
   (= same as inflation); follow how other optional params behave. The tool description at
   `api/planner_api/assistant/mcp_server.py:142` enumerates settable fields — update that text
   to include `assumptions.health_inflation` (text only).
6. **Web types** — `web/src/api.ts` (~line 472): the `Scenario["assumptions"]` type gains
   `health_inflation?: Dec | null` with a comment (absent/null: index health costs with general
   inflation, as on older saved plans).
7. **Web UI** — `web/src/ScenarioForm.tsx`, `AssumptionsFields` (~line 1224): add a
   "Health inflation" input directly after "Inflation" (`PercentInput`, `web/src/FormFields.tsx`
   ~line 151) with `help="assumptions.health_inflation"`. Blank means "same as Inflation"
   (store `null`); a value stores the percent as a decimal string like the other PercentInputs.
   If `PercentInput` cannot express blank/null, follow an existing optional-input pattern in the
   repo rather than inventing one; the placeholder must communicate "same as Inflation".
8. **Help text** — `web/src/help.ts`: add `"assumptions.health_inflation"` next to
   `"assumptions.inflation"` (~line 728). Short plain English: the separate yearly growth applied
   to the health premiums and out-of-pocket amounts entered on the Health tab (start-year
   dollars); leave blank to grow them with general inflation. Respect the length cap enforced by
   `web/src/help.test.ts`. Where Health-tab copy or the assumptions Explainer says health costs
   are indexed "like spending", update the wording to mention the health rate with fallback.

## Tests (test-first where natural)
- Engine: new `tests/test_health_inflation.py` with synthetic scenarios (reuse fixtures from the
  existing health-cost tests — grep `health.costs` / `PersonHealthCosts` / `medical_annual` in
  tests/):
  a. `health_inflation` unset: entered premiums/out-of-pocket and `medical_annual` index with
     general inflation (today's behavior; assert exact values).
  b. set to 0.05 with inflation 0.031: premiums, out-of-pocket and `medical_annual` grow at 5%
     (e.g. entered 6300 → 6300 * 1.05^k for year offsets), while `spending.annual` still grows
     at 3.1%.
  c. `spending.indexed` False + health rate set: health costs stay flat.
  d. `hsa_medical_while_working` cap indexes with the health rate.
  e. computed ACA/Part B/IRMAA premiums still use general inflation when the health rate is set
     (scope guard).
- Schema: a v26 JSON upgrades to 27 with `assumptions` untouched and validates; check whether any
  other test or golden file pins `schema_version` 26 literally or embeds traces with
  `spending_index` and update per the rules above.
- Web: the Assumptions section renders the new input; blank submits null/absent; a value submits
  the decimal string; the help entry passes the length test. Follow existing component-test
  patterns.

## Acceptance
1. `make check` passes end to end (report the exact command and its exit status).
2. A plan saved without `health_inflation` projects identically to before (demonstrate with a
   synthetic before/after comparison or exact-value assertions; the engine `__version__` bump
   changes cache keys, not numbers).
3. With `health_inflation` set, entered health premiums/out-of-pocket (and the household
   `medical_annual` fallback and the HSA medical cap) index at that rate; everything else is
   unchanged.
4. `SCHEMA_VERSION == 27`, `_v26_to_v27` registered, v26 stored JSON upgrades cleanly.
5. UI shows "Health inflation" under Assumptions, blank = same as Inflation, with help text.
6. Commits are logical (engine / schema+api / web / tests can be combined as you see fit).

## Do NOT
- Do NOT push, open a PR, deploy, restart anything, or touch the live app/database/plans.
- Do NOT change `rules/*.yaml`, tax math, or computed premium logic.
- Do NOT add dependencies.

Finish with a short report: what changed, what you verified (commands + results), any deviations
from this brief, and the list of other `assumptions.inflation` readers you found but left alone.