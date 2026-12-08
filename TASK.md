# TASK: HSA medical spending while working (tasks H1-H4)

Follow the repo's CLAUDE.md. ONE approved change (four tasks, one commit each). Engine + api + web. Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

## Feature (Cory's words)
"For HSA we have the option to enter a Yearly contribution while working, I also want to enter Yearly spend while working that also shows the configured medical expenses entry and allows the user to enter values up to that amount, but shows the difference as a note that says Leave $xxx invested, pay medical from Income. Effectively allowing no HSA deductions for the medical needs while working."

## Current behaviour (read before changing)
`spending.medical_annual` (start-year dollars, indexed with `spending.indexed`) is added to spending each year (`projection/run.py` ~line 1572, `medical`), passed to the step as `YearInput.medical_expenses`, and in `step.py` (~line 645) every HSA pays it first, tax-free, up to its balance (`ledger.take(a.id, inp.medical_expenses - medical, "medical")`); the rest is funded by income/withdrawals as part of spending. So today an HSA of a working household is drained by medical expenses while the owner is still working. `ContributionPlan` (`projection/models.py` ~line 83; `while_working` pro-rata via the `fraction` in `_contribution_input`, `run.py` ~line 225) holds the yearly HSA contribution `amount`.

## Model
New optional field on `ContributionPlan`: `hsa_medical_while_working: Cents | None = None`. Meaning, for an HSA account only: the most the HSA pays toward the household's medical expenses PER YEAR while its owner is still working (start-year dollars, indexed like `medical_annual`, i.e. by the spending index when `spending.indexed`). `None` keeps today's behaviour exactly (HSA pays all medical). Any value (including 0) caps the HSA's medical payment while the owner works; the remaining medical cost is simply paid from income/regular funding (it is already part of `spending`), so the HSA stays invested. After the owner retires the cap no longer applies (HSA pays medical as today). In the retirement year (`fraction` strictly between 0 and 1) apply the cap pro rata: effective cap = medical - (medical - cap) * fraction, so fraction 1 gives the cap and 0 gives no cap. "Working" and `fraction` are the same notion as the contribution's `while_working` logic, but the cap must apply even when the year's contribution is zero or `end_year` has passed or `while_working` is false (compute it from the owner's work years like the contribution fraction does; find where `fraction` is derived and reuse it), and it must not be lost when `_contribution_input` returns None.
Validation (Scenario model validator, error text names the field path): value >= 0; only allowed on HSA accounts; the SUM over HSAs of `hsa_medical_while_working` must not exceed `spending.medical_annual` ("HSA medical spending while working cannot exceed the household's medical expenses (...)"); if `spending.medical_annual` is 0 a non-null value must be 0 or null (error otherwise). Multiple HSAs: each pays up to its own cap in account order; None means uncapped for that HSA.
Step input: add `hsa_medical_caps` to `YearInput` (account id -> cap in dollars for that year; absent id = uncapped) and use it in the HSA loop of `step.py`. Trace: when a cap reduces the HSA payment add a trace line stating the medical total, what the HSA paid, and the amount paid from income, with the rule/source "plan input".
Schema: follow the repo convention for additive scenario fields (check `git log` for how earlier optional fields were added: bump `SCHEMA_VERSION` and register a no-op/`setdefault` migration if that is the convention; the projection cache key already includes `SCHEMA_VERSION`). API/JSON: the new field appears in the scenario schema/TypeScript types (`web/src/api.ts`).

## Tasks
### H1 - engine
Red-first tests with SYNTHETIC scenarios (a working couple, medical_annual 6000, an HSA with balance and contribution): (a) no field => results identical to today (hash/JSON equality against a baseline computed in the test from the same scenario without the field); (b) cap 2000 while working => the working years' HSA payment is 2000, 4000 comes from income (cash need/withdrawals/net income reflect it), HSA balance after those years is higher than in (a); (c) cap 0 => HSA pays nothing while working; (d) after retirement the HSA pays all medical as before; (e) retirement year pro rata; (f) indexed with the spending index; (g) two HSAs; (h) validation errors (sum over medical, non-HSA account, negative, medical_annual 0). Also run `scripts/equiv_hashes.py` on a git worktree of the base commit and on this branch: all existing synthetic variants must hash identically (the field defaults to None).
Commit: `feat(engine): optional cap on HSA-paid medical expenses while working`

### H2 - api/schema
Schema version/migration per convention, OpenAPI/TS types updated, API tests: field round-trips through save/open/run, validation errors return 422 with the field path, the projection cache key differs when the field differs, old stored scenarios still open and run unchanged.
Commit: `feat(api): HSA medical-while-working field in the scenario schema`

### H3 - UI
Where the HSA account's contribution plan is edited (accounts drawer; find the "Yearly contribution" field for HSA accounts), add directly under it "Yearly medical spend from this HSA while working" (`hsa_medical_while_working`), a money input with `min=0` and `max` = the household's medical expenses (`spending.medical_annual`), empty = no limit (today's behaviour; show the helper "Empty: the HSA pays all medical expenses, as before"). Show the configured medical expenses beside it: "Medical expenses entered: $X a year (Budget and Market)" with a link that opens the Budget and Market panel, and, when a value is entered, the difference as a note exactly: "Leave $D invested, pay medical from income" with D = medical expenses minus the entry (with several HSAs, minus the sum of all entries; if D would be negative show the inline field error instead). When `medical_annual` is 0 show the field disabled with the hint "Enter medical expenses in Budget and Market first". Values above the max show an inline error (use the field error mechanism of `Field`) and are not sent. Add help text (`help.ts`, a source-less "how this works" note: HSA balance stays invested while you work; medical is paid from income; after retirement the HSA pays medical as before). Add the field to the Plan summary's account section if contributions are listed there. Tests: field shows the medical amount and the note, max and inline error, disabled state, empty = null in the request, round trip.
Commit: `feat(ui): yearly HSA medical spend while working with the leave-invested note`

### H4 - docs
README/BRIEF: the new option and its behaviour, with the pro-rata and indexing rules and the simplification note ("while working" follows the owner's work years). Full `make check`.
Commit: `docs: HSA medical spending while working`

## Baseline
Branch `cc/hsa-medical-working` from the current main (pytest 994, vitest 361).

## Rules
- One task per commit, EXACT messages. Red first (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. No scheme-qualified URLs in web/.
- NEVER run `pkill -f` or kill processes. Out of scope: olares/, version bumps of the chart.
- Results for scenarios without the new field must be byte-identical to today.

## Acceptance
1. Behaviour as specified, hand-checkable in the tests. 2. No change for existing scenarios (equiv hashes identical). 3. UI field with the max, the medical amount, the note, errors. 4. `make check` exit 0. 5. No push/deploy/restart/stash. 6. Final report: how "working" and the retirement-year fraction were derived, schema/migration decision, tests added, anything not verified.
