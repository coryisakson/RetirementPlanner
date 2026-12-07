# TASK: Properties in the estate, and assessed vs market value (plan tasks J1-J4)

Follow the repo's CLAUDE.md. ONE approved change (four tasks, one commit each). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete saved plans or versions. Do not touch the live app or database. Invented figures only.**

## Why
The multi-property model (`Scenario.properties`, PR #27) charges property tax but the properties never reach heirs: `death_event` in `inheritance/analyze.py` takes only the home's value (`home_value`), so a McCall lot the household still owns at death adds nothing to gross estate, estate tax or net to heirs. Also the property tax base is always market value x rate; US counties tax ASSESSED value (often a fraction of market value after exemptions/caps), so the tax is overstated. Cory excluded sale of property and rental income; do NOT build those.

## Design (decided)
### Estate (J1/J2)
- Properties owned at a death (not sold before that year; rented ones count too) are part of the estate exactly like the home: indexed market value (the same value series used for property tax, `_property_values`), added to the gross estate and passed on by the same rule as the home: ownership is joint, so at a first death half the value goes to the surviving spouse (marital deduction) and half is the decedent's gross estate; at the final death (or both decedents) the value goes to the heirs. Reuse the home's code path: generalize `death_event`'s `home_value` input to also take `property_value` (or sum into one "real estate" figure with a separate trace/note line listing each property id, label and value). Keep the home behavior and every existing number identical when `properties` is empty (dual-run).
- Heirs' income tax: real estate gets a step-up in basis at death, so no income tax on gain; consistent with how the home is treated today. Add a note line in the death event notes ("Properties: <label> <value> passes with step-up; sale not modelled") and in the docs.
- Net-to-heirs and gross estate in the result summary must include the property values; the final-year net worth/`net_to_heirs` figures that already include the home must also include the properties; make sure the year-by-year "home equity" style figures are untouched unless they already include properties for a reason (read the code; state what you changed).
- Property with `location_id` in a foreign profile: value is in USD as entered (existing convention); no FX change.
- A property with `sold_year <= death year` is excluded (proceeds are not modelled: say so in the docs; known gap, do not build).

### Assessed value (J3)
- `PropertyPlan.assessed_ratio: Decimal = 1` (assessed value / market value; validate 0 < ratio <= 1.5, allow slightly >1 for odd markets) and `HomePlan.assessed_ratio: Decimal = 1` (same; the home's property tax and foreign-property-tax base use value x ratio; the EXEMPTION logic on the home (Idaho homeowner exemption, cap) stays defined on the assessed value, i.e. apply the ratio before the exemption; read `locations/tax.py` and state precisely what you did). Estate values always use MARKET value, never assessed.
- Tax math: tax = rate x (market value x ratio) for properties (no exemption); for the home as above. Trace lines show market value, ratio, assessed value, rate and tax.
- Schema 18: `_v17_to_v18` adds `assessed_ratio` defaults lazily (missing = 1) per the module docstring (additive defaults on nested models; follow the repo's rule exactly; if no data migration is required say so and still bump if the docstring requires it).
- UI (`web/src/LocationPanel.tsx`: `PropertiesBlock` and the Home section): an "Assessed / market value (%)" number field per property and for the home (default 100), help: "Counties tax assessed value. If your assessor values the property below market, enter the ratio (e.g. 80). The estate always uses market value." Add to `api.ts` types. Component tests.

## Baseline
Branch `cc/property-estate-assessed` from main (6f264ac). Expected green: pytest 852, vitest 153, lint/types clean. Nothing deleted or weakened.

## Scope
**Out of scope:** sale of property and sale proceeds, rental income/taxes, anything else, `olares/`, version bumps, deploys. No change for scenarios without properties and with `assessed_ratio` default (dual-run required).

## Rules
- One task per commit, EXACT messages. Red first (failing test, run it, see it fail, implement; never `git stash`). Use `/opt/data/repos/RetirementPlanner/.venv/bin/python -m pytest` and `make check` (the repo `.venv` already exists: never create a venv or pip install; never run bare python). `make check` green before each commit; check its exit code, never pipe it.
- Do NOT push, deploy or restart anything; no `npm install`.

## Steps
### J1 - estate includes properties (engine)
Implement the estate design. Tests (synthetic couple, a McCall-like property value V, known inflation): final death: gross estate and net to heirs rise by exactly the indexed V; sold before death: no change; rented: counted; first death: half to the spouse (marital deduction) and the other half in the decedent's gross estate, then the survivor's death passes the whole; two properties add; estate tax rises when the property pushes the estate over the exclusion (use a scenario near the federal exclusion); no properties: identical numbers.
Commit: `feat: owned properties pass to heirs with the estate`

### J2 - results surfaces
Make sure summary/inheritance outputs, the heirs view and the net-worth figures include properties and list them in the death-event notes (API model fields additive; `api.ts` types; UI shows a line for properties in the heirs breakdown if a home line exists there). Tests.
Commit: `feat: show properties in the heirs breakdown`

### J3 - assessed ratio
Model, schema 18, tax math, UI field for properties and home. Tests: ratio 0.8 gives tax = 0.8 x the ratio-1 tax; ratio 1 is identical; the home's exemption uses the assessed value; the estate ignores the ratio; validation bounds; migration from a v17 dict.
Commit: `feat: assessed-to-market ratio for property and home tax`

### J4 - docs + validation
README/BRIEF: estate treatment, step-up note, assessed ratio, remaining Phase 2: sale and proceeds, rental income. Full `make check`.
Commit: `docs: properties in the estate and assessed ratio`

## Dual-run proof (required)
`git worktree add` the base commit (6f264ac) into scratch (never stash). Same synthetic scenarios WITHOUT properties and default ratios (one with a home + timeline, one without a home): base vs branch full result dump hash and length. Report the method; remove the worktree.

## Acceptance
1. A property owned at death adds its indexed market value to gross estate and net to heirs (first death half to spouse). 2. Sold properties excluded; rented included. 3. Assessed ratio scales property/home tax only; estate uses market value. 4. No properties + default ratios: identical dumps. 5. UI fields and heirs line work. 6. Schema 18 migration. 7. `make check` exit 0, counts at or above baseline. 8. `git diff --name-only 6f264ac..HEAD` only in engine inheritance/projection/locations, api scenario_schema, web LocationPanel/heirs view/api/tests, tests/, README/BRIEF (+TASK.md); no olares/. 9. No live data touched; no push/deploy/restart/stash. 10. Final report incl. deviations and exactly what you changed about the home's exemption base.
