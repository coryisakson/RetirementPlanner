# TASK: UI rework phase 5, first-run guided wizard for new plans (tasks W1-W4)

Follow the repo's CLAUDE.md. ONE approved change (four tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Product scope: a retirement ESTIMATOR; keep it simple. Plan context: /opt/data/.hermes/plans/2026-12-08_ui-review-retirement-planner.md (Cory decided: "Wizard yes"; steps household -> accounts -> income -> spending -> run, skippable). Phases 1-4 shipped (main a81427c): fixed header, sidebar, Overview, Plan summary, RepeatingList + Drawer, help registry + HelpTip + Explainer, Scenario switches panel.

## Read first
`PlansPage.tsx` (list, "New plan from sample", create/duplicate), `App.tsx` (hash routes), `ProjectionPage.tsx` (editor), `ScenarioForm.tsx` and the field components, `api.ts` (`createPlan`, `getSampleScenario` or equivalent: the sample is fetched from `/api/projection/sample`), `help.ts`.

## Design
1. **Entry points**: on the Plans page add a primary button "New plan (guided)" next to the existing "New plan from sample" (keep that one). A new route `#/new` (guided wizard, no plan exists yet). When a plan with no saved versions beyond v1 and the "sample" origin is opened, no wizard prompt (do not nag).
2. **Wizard** (`web/src/Wizard.tsx`, route `#/new`): a full-page stepper (progress bar "Step 2 of 6" + step titles list, Back / Next / "Skip this step" / "Cancel" which returns to the plans list; keyboard friendly; the fixed overview header is NOT shown here, but the live result summary strip is: a slim "Projection so far" line showing Funded through / net to heirs from a debounced projection of the draft scenario once enough is entered, hidden before that). Steps, each reusing the EXISTING field components (extract small step components from `ScenarioForm.tsx` sections where needed; do not duplicate field logic; do not change field labels or saved data shape):
   1. **About you**: plan name, filing status, start year, taxpayer (name, birth date, retirement date, life expectancy), spouse (optional: a "Add a spouse" checkbox).
   2. **Accounts**: the accounts RepeatingList with Add + drawer (balances, types, owners), with the Explainer.
   3. **Income and Social Security**: wages, Social Security PIA and claim age per person, the never-claim / claim-at-62 switches in a short "Social Security" card.
   4. **Spending**: annual spending, rise with inflation, optional one-off items list.
   5. **Assumptions**: inflation and the four returns (basic fields only, defaults pre-filled, "Typical values" hint text via help).
   6. **Review and create**: the Plan summary component in read-only form for the draft (reuse `PlanSummary`), a "Create plan" button that creates the plan through the existing create endpoint with the draft scenario, then opens it at `#/plans/<id>` landing on the Overview. A "Skip" anywhere jumps to this step; unfinished required items are listed as warnings (not blockers) with a "Go to step" link.
3. **Starting scenario**: start from the sample scenario from the API with account/people lists emptied appropriately? NO: simpler and safer: start from a minimal blank scenario built client-side from the sample (clone the sample, then clear `accounts`, spouse, one-off items, properties, timeline, mortgage, home, and keep the sample's `assumptions` and strategy defaults) so required fields are valid. The draft lives in React state and in `sessionStorage` (key `rp.wizard.draft`) so a reload does not lose it; Cancel clears it. Nothing is saved to the server until "Create plan".
4. **Validation**: reuse the existing per-field browser validation and server validation (the create endpoint returns 422 paths: show them on the review step and link to the step that owns each path using `INPUT_TABS`-like mapping).
5. **Accessibility**: step list as an ordered list with `aria-current="step"`, focus moves to the step heading on step change, buttons labelled, no color-only status.
6. No engine/API/schema changes.

## Baseline
Branch `cc/ui-wizard` from main (a81427c). Expected green: pytest 919, vitest 255, lint/types clean. Nothing deleted or weakened.

## Rules
- One task per commit, EXACT messages. Red first (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. New CSS: base rules before media overrides. `tests/test_no_external_origins.py` bans scheme-qualified URLs under web/: do not add any.
- Out of scope: polish pass, tab merging, engine/api changes, olares/, version bumps.

## Steps
### W1 - blank draft builder and stepper shell
`wizardDraft.ts` (blank scenario from sample, sessionStorage persistence) and `Wizard.tsx` stepper with navigation, progress and skip, route `#/new`, entry button. Tests: blank draft is valid shape, persistence survives remount, Next/Back/Skip, Cancel clears.
Commit: `feat(ui): guided new-plan wizard shell`
### W2 - the data steps
Steps 1-5 reusing existing components. Tests: entering values updates the draft; accounts add via list and drawer; spouse toggle; assumptions defaults.
Commit: `feat(ui): wizard steps for household, accounts, income, spending, assumptions`
### W3 - review and create
Review step with the plan summary, the live "Projection so far" strip, create, 422 handling, redirect to the new plan Overview. Tests: create posts the draft scenario; failure shows paths with links; success navigates.
Commit: `feat(ui): wizard review and create`
### W4 - docs and validation
README/BRIEF short note, a11y checks (focus to heading, aria-current), full `make check`.
Commit: `docs(ui): guided new-plan wizard`

## Acceptance
1. "New plan (guided)" creates a valid plan from entered data only on the final step. 2. Skippable/back-forward steps with a persisted draft. 3. Errors from the server are shown with step links. 4. `make check` exit 0, counts at or above baseline. 5. `git diff --name-only a81427c..HEAD` only under web/ and README/BRIEF (+TASK.md). 6. No push/deploy/restart/stash. 7. Final report: how the blank scenario is built, deviations, existing tests changed and why.
