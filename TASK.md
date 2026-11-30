# Task: load user-supplied location values (Italy, Germany/Stuttgart) into the seeded profiles
Read CLAUDE.md and the location profile data/schema from step 9b (rules/locations/*, engine/planner_engine/locations/, provenance file). Cory supplied these values on 2026-11-30. Load them as DATA (no hard-coded numbers in Python). Provenance rule: every value keeps `source` and `verified`; for these use source "Provided by Cory Isakson 2026-11-30 (not independently verified)" PLUS, where an official page is available, a cross-check URL and a `cross_check` note stating whether you could confirm it (do your own web check; if an official source disagrees, KEEP Cory's value but add a loud `todo: TODO(verify) official source says X` note and mention it in the report). Mark estimates as editable defaults.

## Values
Italy (Sulmona profile and any generic Italy profile):
- IRPEF 2026 brackets: 0-28,000 at 23%; 28,001-50,000 at 33%; above 50,000 at 43%.
- Regional surcharge: default estimate 1.7% (editable estimate, depends on region/Abruzzo).
- Municipal surcharge: default estimate 0.8% (editable estimate).
- IVAFE (foreign financial assets): 0.2%.
- IVIE (foreign real estate): 1.06%.
Germany / Stuttgart:
- Statutory care insurance (Pflegeversicherung): 3.6%; 4.2% if childless and age 23+ (profile needs a childless flag and age threshold input).
- Stuttgart property tax (Grundsteuer): Hebesatz B = 160%. DO NOT model as a direct percentage of property value. Model it the German way: annual Grundsteuer = Grundsteuermessbetrag x Hebesatz, where the Messbetrag is a user input per property (annual amount, Grundsteuerwert x Steuermesszahl); the profile stores the Hebesatz 160% and the UI asks for the Messbetrag (with a helper line explaining where to find it on the Grundsteuermessbescheid, and what happens when blank: property tax unknown, flagged, not zero-filled silently).

## Work
1. Update the YAML/profile data and schema (add Hebesatz + Messbetrag mechanism, childless flag) with a persistence schema/migration bump if the stored profile shape changes; saved plans and profiles must load unchanged.
2. Previously-null values these fill (Italy brackets/surcharges/IVAFE/IVIE, German care rate, Stuttgart property tax) must stop blocking runs; remaining nulls stay blocked.
3. UI: the profile editor shows these with their provenance (user-provided / estimate badges) and the Messbetrag field for Stuttgart.
4. Update the provenance doc listing these as user-provided, with cross-check results.
5. Tests: Italy tax golden hand-calc on a retiree year using the brackets plus surcharges; Stuttgart property tax = Messbetrag x 1.60 hand calc; care insurance 3.6% vs 4.2% cases; a run that previously failed with "blocked" now runs; blank Messbetrag flagged. `make check` passes; existing tests unchanged unless justified. Do not touch other locations or the Olares chart.
Report: values loaded, cross-check results (any disagreement with official sources), tests.
