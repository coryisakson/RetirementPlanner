# Task: HSA support — wire medical expenses, coverage tier, Medicare stop, inheritance verification

Read CLAUDE.md first.

## Context — what already exists (do not rebuild)

The `Hsa` account type exists and is partially wired:

- `Hsa` class: `engine/planner_engine/accounts/models.py` (~line 222) — single balance, tax-deferred growth (`accounts/growth.py`), excluded from RMDs (`RETIREMENT_KINDS`).
- Contributions: `accounts/contributions.py` applies per-account yearly `amount` (the `ContributionPlan` in `projection/models.py` ~line 78) against rules/2026.yaml limits (`hsa_self_only` $4,400, `hsa_family` $8,750, age-55 catch-up $1,000 — all indexed), picks the limit from `hsa_coverage` ("self_only" | "family"), and treats HSA contributions as Schedule 1 above-the-line adjustments (they reduce AGI/MAGI). Over-limit amounts are not contributed; the excess is reported in the record and trace.
- Withdrawals: `accounts/withdrawals.py` (~line 450) — tax-free for qualified medical expenses only (IRC 223(f)(1)); every non-medical purpose raises `ValueError`. Keep that.
- Annual step: `step.py` (~lines 586-589) — HSAs pay `YearInput.medical_expenses` first, tax-free. Medical expenses are part of spending (`step.py` ~157-158; validated ~188: medical ≤ spending, else raises). This machinery is implemented and unit-tested (`tests/test_step.py` ~172) — but see gap 1.
- Inheritance: `inheritance/analyze.py` (~line 406) — an HSA to a non-spouse stops being an HSA and its value is the heir's income for the death year (IRC 223(f)(8)(B)); already implemented. The spouse is a separate beneficiary designation (`inheritance/models.py` `SPOUSE`).
- UI: HSA is selectable in the account form (`web/src/ScenarioForm.tsx` `KIND_LABELS` + `BALANCE_FIELDS`); a "Yearly contribution while working" money input binds `contributions.amount` for every non-cash account kind (`ScenarioForm.tsx` ~537, ~585). Rule limits reach the UI via the `rules` map on the projection entry (see the `limit415c` pattern, ~line 386).

## The gaps this task wires

1. **`YearInput.medical_expenses` is never set by production code.** `projection/run.py` builds the `YearInput` (~line 1153) without it, so it defaults to ZERO and the HSA never pays for anything in a real projection — the balance is inert. There is no scenario field and no UI input for medical expenses.
2. **`hsa_coverage` is not exposed in the UI** — it defaults to "self_only", so the family limit ($8,750) is unreachable from the app.
3. **No Medicare stop on contributions.** IRS rules: once the owner is enrolled in Medicare (including Part A), they cannot contribute to an HSA. `CoverageKind` already includes "medicare" (`projection/models.py` ~160) but the contribution engine ignores it.
4. **Spouse-inheritance path unverified.** Pub 969 / IRC 223(f)(8)(A): an HSA whose beneficiary is the spouse becomes the spouse's HSA — tax-free, no inheritance income tax. Confirm the engine models that (the non-spouse taxed path already exists); pin both with tests.

## Scope

### A. Medical-expense input (scenario → engine → UI)
- Add an annual medical-expenses input to the scenario: start-year dollars, indexed like the other spending inputs (follow the existing indexing pattern), default 0. Household-level.
- Wire `projection/run.py` to pass `medical_expenses` into each year's `YearInput`, honouring the step contract: spending includes medical; the HSA pays the medical part tax-free first; the rest of spending funds normally. If the spending computation does not currently include a medical component, add it so medical ≤ spending always holds (`step.py` raises otherwise).
- UI: a "Yearly medical expenses" input in the Health and cliffs section (`ScenarioForm.tsx` ~759), with help text noting HSAs pay it tax-free first and the excess comes from regular spending.
- Do NOT invent default medical spend: default 0, user-entered.

### B. HSA coverage-tier UI
- On HSA accounts, expose a self-only / family selector bound to `contributions.hsa_coverage` (default self_only).
- Show the applicable limit as help text, read from the rules map (follow the `limit415c` pattern) — never hardcode dollars.

### C. Medicare contribution stop
- In the contribution engine, stop HSA contributions for an owner in any year the owner has Medicare coverage active (from the scenario's coverage periods, `CoverageKind == "medicare"`). No medicare period → no stop.
- Add a trace line when Medicare stops contributions, naming the year and rule (enrollment in Medicare ends HSA contribution eligibility; Pub 969 / IRC 223(b)(7)).

### D. Inheritance verification + tests
- Spouse-designated HSA: tax-free (becomes the spouse's HSA; no inheritance income tax). Non-spouse: FMV taxed as the heir's income in the death year (already implemented). Add tests pinning both behaviours.
- The Pub 969 one-year-after-death medical-expense offset for non-spouse heirs is OUT of scope — keep taxing the full FMV (conservative).

## Out of scope — do not build
- Non-qualified withdrawals (pre-65 income + 20%, post-65 income only): the engine deliberately rejects non-medical purposes; keep that.
- HDHP eligibility gating: the user asserts HDHP status; no plan-design modelling.
- HSA → traditional IRA rollover at 65.
- Changes to engine math for non-HSA accounts, contribution limits, rule values, or any saved plan data.
- Sample-plan changes (fixtures depend on it) — use synthetic test scenarios.

## Constraints
- Limits stay rules-driven (rules/2026.yaml hsa block).
- HSA contributions are already Schedule 1 adjustments — do not double-deduct or alter the MAGI treatment.
- **Regression invariant:** with default `medical_expenses` = 0 and no HSA, projection output must be byte-identical to before. A passing regression suite alone is not proof; the reviewer runs a dual-run identity check.
- Strict types (mypy --strict), ruff clean; comments explain why, not what.
- **Do NOT commit or push; leave all changes in the working tree.** (This overrides the wrapper default.)

## Acceptance
- `make check` passes end to end: pytest (existing + new), vitest, ruff, mypy --strict, tsc, eslint, web build.
- New engine tests: medical-expense wiring (HSA pays first tax-free; excess medical funded from regular spending; medical ≤ spending validation); family vs self-only limits; age-55 catch-up; Medicare stop; spouse vs non-spouse HSA inheritance.
- New UI tests: coverage-tier selector and medical-expense input render and persist.
- One synthetic HSA scenario exercising the whole path: HSA + family coverage + yearly contributions + medical expenses + a medicare year → limits applied, MAGI reduced, medical-first tax-free draw, contributions stop at Medicare.