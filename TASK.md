# TASK: Location profile entry with an AI prompt and a complete schema (tasks L1-L5)

Follow the repo's CLAUDE.md. ONE approved change (five tasks, one commit each). api + web + docs. Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC data only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

## Why (Cory's words)
"Improve the new Location Profile Entry. It is entirely unclear how one would add a new state or country or city. Maybe you can provide a complete json schema and a Prompt to enter into an AI chat so that the user could get a reasonable response ready to paste in for the location. Be sure it includes safe defaults for when the AI can't resolve the values."

## Current state (read first)
- `engine/planner_engine/locations/models.py`: `LocationProfile` (id slug, name, country ISO-2, region, currency ISO-3, us_resident, fpl_area, `medicaid_expansion: ProfileLeaf[bool]` (required), local_tax, special_regime, asset_taxes, health `LocalHealth`, living_cost, inheritance, feie_housing_location, notes). Every tax value is a `ProfileLeaf`: `{value, source, verified}` or `{value: null, todo: "TODO(verify)..."}`; user-supplied values need a source starting `Provided by ` (see `USER_SOURCE_PREFIX`, `_check_profile_source`); `"estimate": true` marks an editable default. A null value blocks only the runs that need it. Read the seed YAMLs in `rules/locations/` (`us-id-mccall.yaml`, `it-sulmona.yaml`, `de-stuttgart.yaml`, `PROVENANCE.md`) as the reference examples.
- `api/planner_api/locations.py`: GET/POST/PUT/DELETE `/api/locations`. `web/src/LocationsPage.tsx`: a "New profile" button opens an `Editor` with a raw JSON textarea (BLANK template) and `ProfileFacts`. Nothing explains what a profile is, which level (country, state, city) to create, or where the values come from.

## Tasks
### L1 - machine-readable schema and the AI kit (api)
- A generator `scripts/export_location_schema.py` that writes `docs/location-profile.schema.json`: the complete JSON Schema of `LocationProfile` from the pydantic model (`model_json_schema`, resolved refs kept), with a `description` for every field (add `Field(description=...)`/docstrings or a curated `FIELD_GUIDE` dict in the api package: plain English, what the field means, units (fractions vs percent, local currency, start-year dollars), and what to do when unknown). A test fails when the checked-in file differs from the generated one (so a model change forces the schema/prompt to be regenerated) and when any field lacks a description.
- `GET /api/locations/ai-kit` returns `{schema, example, prompt}`: the schema above, one trimmed real example (a seed profile, e.g. McCall for a US state), and the prompt text built by one function `build_location_prompt(place: PlaceRequest)` (query params: place name, country ISO-2, region optional, currency optional, level `country|state|city`). The prompt itself is in L2.
Commit: `feat(api): complete location profile JSON schema and AI kit endpoint`

### L2 - the prompt (api, one module `api/planner_api/location_prompt.py`)
A single prompt a user pastes into any AI chat, self-contained (the schema and example are embedded; no attachments). It must:
1. State the task: produce ONE JSON object for a location profile of the named place, for a retirement estimator (not tax advice), for this app's schema; reply with the JSON only, in one code block, no commentary.
2. Explain the level: which jurisdiction the profile represents (country; US state; city only when the city levies its own income tax or the cost differs), and that `id` is a lowercase slug like `us-id-boise`, `country` ISO-2, `region` the state/province code, `currency` ISO-3.
3. SAFE DEFAULTS, stated as hard rules: never invent a number; every value not known with confidence is `{"value": null, "todo": "TODO(verify) <what is missing>"}`; optional blocks the place does not have (or that cannot be resolved) are `null` (`local_tax`, `special_regime`, `inheritance`), `asset_taxes` and `living_cost` keep the schema defaults, `living_cost.multiplier` 1 and `extra_annual` 0 unless the user gave figures; for US places use health kind `us_cliffs`, `us_resident` true, `fpl_area` per state (Alaska, Hawaii, else contiguous), `medicaid_expansion` true/false only if known else the null leaf; for non-US places `us_resident` false, `health` an honest null-valued leaf structure (decide from the schema which kind carries a null value; if none can, use kind `none` with `note: "unknown: add later"` and say so in `notes`), `fpl_area` contiguous, `feie_housing_location` null; every value the AI does state must carry `source` = `Provided by AI chat (unverified): <name of the official page it relied on>` and `verified: false` (never `true`); mark rates it is only estimating with `"estimate": true`; percentages are fractions (0.05 = 5%); amounts in the local currency, start-year dollars; dates as years.
4. Ask it to end `notes` with a short list of what it could not resolve.
5. Include the compact schema and the worked example; end with the place details. Keep it under about 14k characters; test the length and that the prompt contains each rule above (substring checks) and the place details.
Tests: prompt contains the place, all rules, embeds a schema that equals the checked-in one; unknown level/country rejected with 422.
Commit: `feat(api): AI prompt builder for new location profiles`

### L3 - check and repair a pasted reply (api)
`POST /api/locations/check` with `{text}` (a pasted AI reply): extract the JSON (strip code fences and prose, take the first balanced object), parse it, apply SAFE REPAIRS, validate with `LocationProfile`, and return `{ok, profile, repairs[], unresolved[], errors[]}` with NO database write. Repairs (each listed in plain English with its JSON path): missing required `medicaid_expansion` -> null leaf with todo; any leaf claiming `verified: true` with a `Provided by AI chat` source -> `verified: false`; a user value with no/invalid `source` -> source set to `Provided by AI chat (unverified): source not given`; unknown extra keys dropped (listed); a leaf the validator rejects (wrong type, out of range) at a path -> replaced with the null+todo leaf and listed as "replaced"; id normalised to a slug and made unique against the seeds and existing profiles by a numeric suffix; `country`/`currency` upper-cased. `unresolved[]` = every null/todo/estimate leaf with a plain label (path, what it affects, e.g. "State income tax rate: blocks runs that need it"). `errors[]` = anything still invalid after repair, each with path and message. Never raise 500 for bad text: `ok: false` with an error "No JSON object found" etc.
Tests with SYNTHETIC replies: clean reply, fenced reply with prose, `verified: true` forged, missing medicaid, bad number, extra key, duplicate id, garbage text, truncated JSON.
Commit: `feat(api): check and repair a pasted AI location reply`

### L4 - UI
In `LocationsPage.tsx`:
- An explainer at the top, "What is a location profile?": a profile is a place you might live; it holds that place's local income tax, property tax, health cost and living cost; create one per country, per US state, or per city only when the city has its own income tax or its cost is quite different; pick a built-in, copy it, or add a new one below. Link existing help.
- A prominent "Add a place with an AI chat" panel (above the list; keep "New profile" as "Start from blank"): step 1 form (place name e.g. "Boise, Idaho", level select, country, region, currency; prefill sensible values), step 2 "Copy the prompt" (button copies the prompt from `GET /api/locations/ai-kit?...`, with a visible read-only textarea fallback if the clipboard is unavailable; also "Download the JSON schema"), step 3 "Paste the AI's reply" textarea + "Check reply", step 4 the report from `POST /api/locations/check`: three readable lists ("Fixed for you", "Still unknown (blocks only runs that need them)", "Problems to fix") with plain wording, and "Review and create" which opens the existing `Editor` prefilled with the repaired profile (isNew) so the user can edit before saving. Disable create while `errors` is non-empty. A one-line warning that AI values are unverified and are saved as such.
- Improve the Editor help text and put the "unverified values" count on each saved profile (already shown) with a pointer "ask an AI to fill these: copy the prompt, paste the profile" is NOT needed; keep scope tight.
Accessible labels, keyboard operable, narrow screens. Tests: panel renders, prompt copy (mock clipboard), check report lists, error state disables create, Review opens the editor with the repaired profile.
Commit: `feat(ui): add a location with an AI prompt, schema download and reply check`

### L5 - docs and gate
README: a "Adding a place" section (levels, the AI flow, safe defaults, what unverified means); BRIEF acceptance item 13 note. Regenerate and commit `docs/location-profile.schema.json` if not already. Full `make check`.
Commit: `docs: adding a location with the AI prompt`

## Baseline
Branch `cc/location-ai-kit` from the current main (after the HSA change is on it). Expected green: whatever main is at.

## Rules
- One task per commit, EXACT messages. Red first (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. No scheme-qualified URLs in web/ (the prompt/schema text served by the API may name official pages without a scheme).
- NEVER run `pkill -f` or kill processes. Out of scope: engine tax logic (the model itself must not change except descriptions/`Field` metadata that leave behaviour and the stored JSON byte-identical; run the equivalence script if you touch the model), olares/, chart versions.

## Acceptance
1. `docs/location-profile.schema.json` complete with a description per field and a drift test. 2. The prompt is self-contained and contains the safe-default rules. 3. A pasted reply, even messy, is repaired or explained with paths; AI values are never stored as verified. 4. The UI explains what a profile is and walks through add-by-AI. 5. `make check` exit 0. 6. No push/deploy/restart/stash. 7. Final report: repair rules implemented, prompt length, anything unverified.
