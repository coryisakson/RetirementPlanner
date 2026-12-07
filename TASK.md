# TASK: Part E — Idaho income tax while domiciled in Idaho but living abroad, plus property-tax gaps (E1-E4)

Follow the repo's CLAUDE.md. ONE approved plan section (four tasks, one commit each). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete saved plans or versions. Do not touch the live app or database. Invented figures only.**

## Why
Cory pays Idaho income tax while living in Stuttgart. Idaho taxes its domiciliaries (residents) on ALL income, wherever earned. The engine only charges a state income tax when the CURRENT location profile is the Idaho one (`local_year` on the current profile). While the current profile is Stuttgart, Idaho tax is $0. An earlier plan note wrongly assumed "non-resident => $0"; that holds only if he has broken Idaho domicile. Add a plan-level "state of domicile" that keeps the state's income tax running while the household lives abroad. Separately, three Part A (property tax, merged in PR #27) gaps need closing.

Verified law (2026-12-07): Idaho Code 63-3029 credits only income tax paid to another STATE; German income tax is NOT creditable against Idaho tax. Idaho Rule 700: no credit for taxes paid to cities/counties. So: no foreign tax credit applies to the domicile tax.

## Source of truth
Idaho profile: `rules/locations/us-id-mccall.yaml` (`local_tax`: base `federal_taxable_income`, 5.3% over a threshold, indexed; Social Security exempt; `foreign_tax_credit: false`). Part A code in `engine/planner_engine/locations/tax.py` (`property_tax_year`), `engine/planner_engine/projection/run.py` (`_property_values`, `_property_tax`, `_with_property_taxes`, `_local_hook`), `api/planner_api/scenario_schema.py` (SCHEMA_VERSION 13, last migration `_v12_to_v13`), `web/src/LocationPanel.tsx` (`PropertiesBlock`).

## Baseline
Branch `cc/part-e-domicile-tax` from main (chart 0.0.20, fa22993). Expected green: pytest 769, vitest 137, lint/types clean. Nothing deleted or weakened.

## Scope
**Out of scope:** sale of property, rental income and its taxes, estate treatment of property value, assessed vs market value (Cory said NOT to do these), Part B/C code, `olares/`, version bumps, deploys. No change to federal tax math. No change to results for scenarios WITHOUT `domicile_state_id` and WITHOUT properties (prove with a dual-run, see below).

## Grounded facts (verify by reading the code; do not trust blindly)
- `local_year(inp, income, us_income_tax, us_total_income, federal_taxable_income)` in `locations/tax.py` is a pure function returning `LocalYearResult` (`income_tax` USD, `asset_taxes`, `net_cost`, `trace`, ...). `LocalYearInput` fields: year, profile, joint, people, usd_per_unit, inflation, start_year, regime_active, regime_year, regime_note, account_value, home_value, home_here.
- `_local_hook` in `projection/run.py` (~:341-385) builds the input for the CURRENT profile, calls `local_year`, then `_with_property_taxes(result, property_taxes)`. Property tax lines are appended there.
- Prior-year SALT: `prior_us_salt` in `run.py` (~:770, :1152, :1396) is `loc.income_tax + loc.asset_taxes.get("home_property", ZERO)`. It does NOT include the new `property_tax:<id>` keys.
- Property taxes (Part A) are charged only inside the local hook, which only runs in years where a location profile is in force. Part A's PR documents that a plan with `scenario.location` set but NO `location_timeline` got $0 property tax (a synthetic probe showed lifetime_asset_tax 0 in that case). Re-probe first: find exactly when the hook runs (`run.py` ~:1211) and what `scenario.location` alone does.
- A property whose `location_id` equals the home's `location_id` may duplicate the home and is currently charged twice, silently.
- Existing `LocationProfile.us_resident: bool` marks a US-resident-rules profile (Idaho is true; Stuttgart is false). A domicile state must be a US profile.

## Deviations
- None intended. If the schema doc requires something different from the migration pattern, follow the repo's rule and say so.

## Rules
- One task per commit with the EXACT messages below. Red first: write the failing test, run it, see it fail, then implement (new fields/params fail naturally; never `git stash`).
- `make check` green before each commit; check its exit code, do not pipe it.
- Do NOT push, deploy or restart anything; no `npm install`.

## Steps
### E1 — model + schema
`Scenario.domicile_state_id: str | None = None` (id of a location profile that must be in the plan and have `us_resident` true; validate with a clear message, same pattern as `home.location_id`). Bump `SCHEMA_VERSION` to 14 and add `_v13_to_v14` setting `domicile_state_id` to None via setdefault, following the module docstring. Add the field to `web/src/api.ts` `Scenario`.
Tests: round-trip; None default leaves existing fixtures identical; unknown id and a non-US profile id are rejected with a clear error; migration test from a v13 dict.
Commit: `feat: Scenario.domicile_state_id and schema 14`

### E2 — engine: domicile income tax while living elsewhere
When `domicile_state_id` is set and differs from the current year's profile id, compute that state's income tax on the household's income for the year by calling `local_year` with the DOMICILE profile (same year, joint, people, inflation, start_year, usd_per_unit 1 since USD; `regime_active` False; `account_value` 0; `home_value` 0; `home_here` False; same `income`, `us_income_tax`, `us_total_income`, `federal_taxable_income`). Take ONLY `income_tax` (USD): not its asset taxes, health costs or regime. Add it to the current local result via a helper like `_with_property_taxes`: increase `income_tax`, `net_cost`, append a trace entry `domicile_income_tax:<id>` (description: state taxes its domiciliaries on worldwide income; no credit for German tax, Idaho Code 63-3029 credits only other states), and include a `lines` entry with the amount. DO NOT change `foreign_tax_credit` or the federal credit math. Skip entirely when the domicile profile id equals the current profile (already charged), or the state's tax table is unknown (surface `unknown`, never silently zero, following `property_tax_year`'s unknown pattern). Feed the amount into `prior_us_salt` (see E3).
Tests (synthetic): Stuttgart resident with domicile Idaho: Idaho tax equals the tax a plain Idaho-resident run computes on the same income (compute that reference from a second scenario with the Idaho profile current, compare the income_tax number); Social Security income is exempt per the profile; domicile None gives $0 and an identical dump; domicile equal to the current profile is not double counted; Stuttgart `foreign_tax_credit` is unchanged by setting a domicile; trace step present.
Commit: `feat: charge domicile-state income tax while living abroad`

### E3 — property-tax gaps (Cory: address the property tax)
(a) SALT: include `property_tax:*` and `domicile_income_tax` amounts in `prior_us_salt` (and wherever `home_property` is summed for itemized deductions). The existing SALT cap logic then applies. Test: a plan that itemizes sees a higher SALT figure with a property than without; no change without properties.
(b) No-timeline gap: with `scenario.location` set and no `location_timeline`, property and domicile taxes must still be charged if the local hook runs for that profile; if the hook does not run at all without a timeline, make property tax (and domicile tax) computed in that case too using `scenario.location` as the current profile, WITHOUT changing any other local-tax behavior for plans that today produce no local tax. If that cannot be done without changing existing results, do NOT force it: instead surface a clear note/validation (a plan with properties or a domicile but no timeline and no location gets a visible `unknown`-style warning in the year trace and in the UI help), and report exactly why.
(c) Duplicate of home: when a property's `location_id` equals the home's `location_id`, add a trace note each year ("<label> is in the same place as the home; if it is the same property, remove it so it is not taxed twice"). No error, no change to amounts. Test it.
Commit: `fix: property tax counts toward SALT, works without a timeline, flags a duplicate of the home`

### E4 — UI + docs + validation
`LocationPanel.tsx`: a "State of domicile" select (blank = none) listing only profiles with `us_resident` true, with help text: "Idaho taxes its residents on all income, even while you live abroad. Choose it if you have kept Idaho domicile; leave blank if you have established non-residency. No credit is given for German tax. Social Security is exempt in Idaho." Component test (renders options only for US profiles, change round-trips). Update `BRIEF.md` and `README.md` (domicile state, the no-credit rule, SALT, duplicate note, remaining Phase 2: sale, rental, estate value, assessed vs market value). Full `make check`.
Commit: `feat: domicile state selector and docs`

## Dual-run proof (required)
Create a `git worktree add` of the base commit (fa22993) in scratch (never stash). Run the same synthetic scenario (home + Idaho-to-Stuttgart timeline, NO domicile, NO properties) on base and branch from separate trees and compare the full result dump (hash plus byte length). Report the method and result. Remove the worktree afterwards.

## Acceptance
1. Stuttgart resident with domicile Idaho: Idaho income tax matches the Idaho-resident reference, shown as trace `domicile_income_tax:<id>`; no German-tax credit against it; federal credit unchanged.
2. No domicile and no properties: identical dump to base.
3. Property taxes count toward SALT; duplicate-home note; no-timeline behavior fixed or clearly reported.
4. Schema 14 migration works; validation rejects bad ids.
5. UI selector round-trips; docs updated.
6. `make check` exit 0; counts above baseline.
7. `git diff --name-only fa22993..HEAD` shows only engine locations/projection, api scenario_schema, web LocationPanel/api types/tests, tests/, README/BRIEF (+ TASK.md). No olares/ files.
8. No live data touched; no push, deploy, restart or stash.
9. Final report: what changed, verified, left, deviations.
