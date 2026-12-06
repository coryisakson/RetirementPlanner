# TASK: Part A — tax non-resident Idaho property (multi-property model) (plan tasks A1–A4)

Follow the repo's CLAUDE.md. This is ONE approved plan section (four tasks, one commit each) — do ONLY these tasks.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete any saved plans or versions. Do not touch the live app or database in any way. Use invented property values and locations from the bundled rules; never real figures.**

## Why
The household can own a non-rented property in McCall, Idaho (Valley County) while living in Germany. Idaho/Valley County property tax is a real annual bill, but the engine charges $0: the Stuttgart profile has no `foreign_property_rate`, and McCall's `home_property_rate` only applies when the household lives at the home (`home_here`). The scenario also has exactly one `home`, so two properties cannot be modeled.

## Source of truth
`/opt/data/.hermes/plans/2026-12-06_135818-idaho-property-tax-and-after-tax-roth-heirs.md`, section "Part A" (A1–A4, Phase 2 list, risks). Where this brief and the plan disagree, the plan wins except the deviations below.

## Baseline
Branch `cc/part-a-property-tax`, from main (Part C may or may not be merged; do not depend on it). Expected green at start: pytest 736 (or more), vitest 123 (or more), lint and type clean. Nothing may be deleted or weakened.

## Scope
**Out of scope — do not touch:**
- Part B (after-tax 415(c) warning/surface) and Part C (compare per-side law, `Headroom.target_fpl_pct`). The files `api/planner_api/strategies.py`, `web/src/ComparePage.tsx`, `web/src/YearTable.tsx` and `engine/planner_engine/cliffs/` belong to other runs.
- Sale of a property, rental income, estate treatment of property value, assessed-vs-market value (all Phase 2: list them in the docs only).
- Changing the existing single-`home` behavior. It must stay byte-for-byte identical (golden test).
- `olares/` chart files, version bumps, deploys.

## Grounded facts (verified 2026-12-06 on main; re-verify with grep before relying)
- `engine/planner_engine/projection/models.py`: `HomePlan` ~:290 (`value`, `location_id`, `growth: ... | None` meaning inflation, `sold_year`); `Scenario.home` ~:393.
- `engine/planner_engine/projection/run.py`: `_home_value()` ~:633–641 (zero from `sold_year`; growth None → inflation); `LocalYearInput` built ~:354–367 with `home_value` and `home_here`; `home_value = _home_value(...)` ~:1156; `loc.asset_taxes.get("home_property", ZERO)` consumed ~:1342; `lifetime_asset_tax` ~:1425.
- `engine/planner_engine/locations/tax.py`: `LocalYearInput` ~:229; `local_year()` ~:279; asset-tax block ~:558–627 (keys `financial_assets`, `foreign_property` [only when not `home_here`, suppressed by `regime_exempt`], `home_property` [with homeowner exemption, only when `home_here`]). Leave `local_year` UNCHANGED; add a sibling `property_tax_year()`.
- Idaho profile: `rules/locations/us-id-mccall.yaml` has `asset_taxes.home_property_rate: 0.0047` and a homeowner exemption (primary residence only). Stuttgart: `rules/locations/de-stuttgart.yaml` (EUR).
- Currency precedent: Idaho tax is USD while the residence profile may be EUR; `income_tax (USD)` is the existing FX precedent in `local_year`. Follow it; add explicit FX only if the precedent does not cover a USD tax in a EUR-resident year.
- `api/planner_api/scenario_schema.py`: `SCHEMA_VERSION = 12`. READ its module docstring and follow the repo's rule for additive fields with defaults (old saved JSON must still load). If a bump plus migration is required, do it and say so; if not, say so. Do not guess.
- Web: `web/src/ScenarioForm.tsx` has a section registry near ~:971 (`"Home (property taxes)"`); the Home section is around ~:376. Reuse the existing location/profile picker; unify, don't duplicate.

## Deviations from plan (explicit)
- Projection view: prefer the existing local-tax breakdown / trace (`property_tax:<id>`). Add a new table column only if the existing breakdown cannot carry per-property tax; say which you chose.
- Validator for a property that duplicates the `home`: v1 leaves both and documents it (no validator).

## Rules
- One task per commit with the EXACT messages below. Red first: write the failing test, run it, watch it fail, then implement (new models/fields fail naturally; no revert, NEVER `git stash`).
- Full gate (`make check`) green before each commit; check its exit code, do not pipe it through `tail`.
- Do NOT push, deploy or restart any app; no `npm install`.

## Steps
### A1 — model
`PropertyPlan` (frozen): `id: str`, `label: str`, `location_id: str`, `value: Decimal` (start of plan, start-year dollars), `growth: Decimal | None` (None → inflation, same as `home`), `sold_year: int | None`, `rented: bool = False`. Add `Scenario.properties: tuple[PropertyPlan, ...] = ()` beside `home`. Validate unique ids and that `location_id` exists where the scenario already validates `home.location_id` (follow that pattern). Test: round-trips through the dict-based scenario schema; default empty tuple leaves existing fixtures identical.
Commit: `feat: PropertyPlan model and Scenario.properties`

### A2 — engine
Per property per year: indexed value with the same growth pattern as `home` (`_home_value`), zero from `sold_year`, skipped when `rented` (emit a trace note instead of tax). New `property_tax_year()` in `locations/tax.py`: tax = that property's location profile `asset_taxes.home_property_rate` × value, NO homeowner exemption, NOT suppressed by `regime_exempt` (a US-state tax, not a foreign asset tax); trace step `property_tax:<id>`; return USD following the FX precedent. Aggregate into the year's cash outflows and `lifetime_asset_tax` the same way `asset_tax` is consumed today.
Tests (synthetic): Stuttgart residence + McCall property value V → tax = 0.0047 × V (indexed) each year; after `sold_year` → 0; `rented: true` → 0 plus trace note; two properties in two profiles → both charged; no exemption applied; GOLDEN: scenarios with `home` and empty `properties` produce an identical full result dump before and after (prove with a dual-run against the base commit via `git worktree add`, never stash).
Commit: `feat: charge property tax per owned property`

### A3 — API + UI
API: the scenario schema passthrough validates `properties` (dict-based). Web: in the Home section of `ScenarioForm.tsx`, a property list with add/edit/remove: location picker, label, value, growth, sold year, rented toggle. The projection view shows annual property tax per property (see deviations).
Tests: the form renders N properties and round-trips them (synthetic fixture); API accepts and returns `properties`; an invalid location id gives a clear validation error.
Commit: `feat: property list editor and per-property tax display`

### A4 — docs + validation
`BRIEF.md`/README feature list: multi-property model, rules (own-location rate, no exemption, not regime-exempt), and the Phase 2 list (sale, rental, estate treatment, assessed vs market value, `foreign_property_rate` naming). Full `make check`.
Commit: `docs: multi-property tax feature and phase 2 list`

## Acceptance
1. Stuttgart residence + McCall property: annual tax = rate × indexed value, USD, trace `property_tax:<id>` (test).
2. `sold_year`, `rented`, two-property cases pass (tests).
3. Existing `home` scenarios give an identical result dump (dual-run golden, reported with the method used).
4. Form add/edit/remove round-trips; API validates; schema-version decision stated.
5. `make check` exit code 0; pytest/vitest counts above baseline.
6. `git diff --name-only <base>..HEAD` shows only engine projection/locations, api scenario files, web ScenarioForm + its tests/types, tests/, BRIEF.md/README. No strategies/cliffs/Compare/YearTable/olares files.
7. No live data touched; no push, deploy, restart or stash.
8. Finish with a short report: what changed, what you verified, what is left, and any deviation.
