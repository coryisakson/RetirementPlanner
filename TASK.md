# TASK: SOFA exemption — per-segment override for German local health costs + local income tax (plan Task 6)

Follow the repo's CLAUDE.md. This is ONE task from an approved plan — do ONLY this task.

**PRIVACY: this is an engine-behaviour change. Verify on SYNTHETIC scenarios only. Never read,
copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete
any saved plans or versions.**

## Why (user request)
Cory lives in Stuttgart under SOFA status: he does not pay German local health premiums or
German local income taxes. He wants a per-timeline-segment "SOFA exemption" toggle that zeroes
both for the segment's years. **Scope decided — Cory, Dec 6 ("#2"):** zero the health premiums
(GKV + Zusatzbeitrag + care insurance) AND the German local income tax on pensions/withdrawals.
The foreign tax credit goes to zero with them (no German tax paid → nothing to credit).

## Starting point
Branch `cc/withdrawal-details`, HEAD `3f4819a` (includes a tooltip-swatch CSS fix — intentional,
do not revert). Baseline: **pytest 652; vitest 112 across 20 files.** Nothing existing may be
deleted or weakened.

## Scope
**In scope:**
- `engine/planner_engine/projection/models.py` — `LocationSegment`: add `sofa_exemption: bool = False` next to `feie`
- `api/planner_api/scenario_schema.py` — `SCHEMA_VERSION` 10 → 11 + v10→v11 migration
- `engine/planner_engine/projection/run.py` — zero local health cost, local income tax and foreign tax credit for exempt years
- `web/src/api.ts` — `LocationSegment.sofa_exemption?: boolean`
- `web/src/LocationPanel.tsx` — per-segment checkbox, DE segments only
- Create `tests/test_sofa_exemption.py`; modify or create `web/src/LocationPanel.test.tsx` (check whether it exists first)

**Out of scope:** `rules/` YAML (the flag lives on the scenario segment, not the location rules);
`FeiePanel.tsx` (precedent to copy from, not to change); US federal tax math, ACA/IRMAA cliffs,
living costs, contribution limits; the Tasks 1–5 UI behaviour (do not regress it); saved plan
data; repo dependencies (no installs); pushing or deploying.

## Grounded facts (verified 2026-12-06 — trust these line anchors, re-verify if they drift)
- Stuttgart `health:` block (`rules/locations/de-stuttgart.yaml:183-227`): `percent_of_income` —
  GKV general 14.6% (§241 SGB V) + Zusatzbeitrag 3.13% + care 3.6% (4.2% childless), capped at
  the Beitragsbemessungsgrenze €69,750/person; income types include wages, pensions,
  pretax/roth distributions, SS, interest/dividends, cap gains.
- `LocalHealth` docstring (`engine/planner_engine/locations/models.py:349`): health cost is
  "charged to the cash need" — zeroing it changes withdrawal amounts (intended).
- Engine flow (`engine/planner_engine/projection/run.py`): `:320` `here = scenario.location_for(year)`;
  `:485` `credit = loc.foreign_tax_credit`; `:548-553` YearRow takes `local_tax=loc.income_tax`,
  `local_tax_local`, `foreign_tax_credit`, `us_tax = tax.total_tax - credit`,
  `local_health_cost=loc.health_cost`; lifetime sums at `:1311` (credit) and `:1351` (health);
  strategy `score` at `:1345` uses local net.
- `scenario.segment_index(year)` exists (used at `run.py:794`) — the per-year segment hook.
- Per-segment election precedent: `LocationSegment.feie` (schema 10), edited per segment in
  `web/src/FeiePanel.tsx`; `web/src/LocationPanel.tsx:40-50` already iterates
  `scenario.location_timeline`.
- Migration pattern (`api/planner_api/scenario_schema.py` header): bump `SCHEMA_VERSION`,
  register a v10→v11 rewriter; **stored rows are never rewritten in place, JSON upgrades on read.**
- German tax does not enter federal MAGI, so the exemption cannot move ACA/IRMAA cliffs —
  US-side math stays untouched.

## Steps
1. **RED tests first (mandatory this time — new files, so no revert is needed):** write
   `tests/test_sofa_exemption.py` covering, on a synthetic de-stuttgart timeline segment:
   - Flag ON: exempt years have `local_health_cost == 0`, `local_tax == 0`,
     `foreign_tax_credit == 0`, `us_tax == tax.total_tax`; non-exempt years unchanged;
     lifetime sums equal the row sums; a strategy run works.
   - Flag OFF: output identical to the baseline (no behaviour change).
   - Schema: a v10 JSON scenario reads with `sofa_exemption: false`; round-trip preserves
     `true`; stored rows are not rewritten in place.
   Run pytest and confirm the new tests FAIL for the right reasons (missing field / no zeroing).
   Record the failure output in your report.
2. **Engine model + schema:** add `sofa_exemption: bool = False` to `LocationSegment`; bump
   `SCHEMA_VERSION` to 11; register the v10→v11 migration (every `location_timeline` entry
   gains `"sofa_exemption": false`).
3. **Engine run:** in `projection/run.py`, where the year's location result is computed
   (~:320-553), if the year's segment (`scenario.segment_index(year)`) has `sofa_exemption`
   → zero `income_tax`, `income_tax_local`, `health_cost` and `foreign_tax_credit` BEFORE they
   feed YearRow / lifetime sums / strategy score. Consequence to preserve:
   `us_tax = tax.total_tax - credit` becomes the full US tax. Do NOT special-case the lifetime
   sums or the score — they follow from the zeroed rows. Do not touch US federal tax,
   ACA/IRMAA cliffs or living costs.
4. **API/UI:** `api.ts` type (`sofa_exemption?: boolean`); `LocationPanel.tsx` per-segment
   checkbox — label something like "SOFA exemption (no local health premiums or German income
   tax for these years)" — rendered ONLY for segments whose profile has `country === "DE"`;
   wire through the same scenario-persist path as the FEIE elections. The engine applies the
   flag wherever set (Cory's declaration); the UI gates on DE. The "health cost abroad" row
   (`YearTable.tsx:135`) and the LocationPanel lifetime figure (`:562`) then show $0
   automatically — no changes needed there.
5. **vitest:** `LocationPanel.test.tsx` — checkbox renders only for DE segments; toggling sets
   the field on that segment only.
6. **Green + commit:** `make check` from repo root fully green (pytest 652 + your new tests;
   vitest 112 + your new tests; lint/mypy/prettier clean). Then commit:
   `git commit -am "SOFA exemption: per-segment override for German local health costs and local income tax"`

## Hard constraints
- Do NOT push, do not deploy, do not restart any app or service.
- Never `git stash`. Kill any server you start by EXACT PID (never pkill with a pattern);
  delete `data/planner.db*` ONLY if you created them. (This task should need no servers at
  all — pytest + vitest only.)
- Do not modify saved plans, versions, or the database.
- Do not change engine math beyond the specified zeroing; do not touch contribution limits.

## Acceptance
1. New pytest tests failed first (red), then passed after implementation (green) — both outputs
   in your report.
2. Flag OFF is bit-identical to baseline behaviour; flag ON zeroes exactly the four quantities
   for exempt years only, with lifetime sums and strategy score following automatically.
3. v10 scenarios read as `sofa_exemption: false`; stored rows never rewritten in place.
4. UI checkbox renders only for DE segments and persists through the existing scenario path.
5. `make check` exit 0; commits stay on branch `cc/withdrawal-details`; nothing pushed.
6. Finish with a short report: red→green evidence, what changed, test counts before/after,
   caveats, what is left.