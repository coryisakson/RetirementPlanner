# TASK: UI rework phase 4, field help, "How this works" explainers, and Scenario switches panel (tasks H1-H5)

Follow the repo's CLAUDE.md. ONE approved change (five tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Product scope: a retirement ESTIMATOR, not a tax-planning tool (Cory). Help text is HIGH LEVEL, plain English, short; do not go deep into tax rules, link to the existing sources instead. Plan context: /opt/data/.hermes/plans/2026-12-08_ui-review-retirement-planner.md (section "Field help and explanations" is the spec). Phases 1-3 shipped (main da26c95): fixed header, sidebar, Overview, Plan summary, RepeatingList + Drawer.

## Design (decided by Cory)
1. **Help registry** `web/src/help.ts`: a typed map keyed by a stable help id (use the scenario field path where natural, e.g. `taxpayer.retirement_date`, `spending.annual`, `assumptions.inflation`, `never_claim_social_security`, `ss_claim_early_reinvest`, `properties.assessed_ratio`, `properties.sale`, `properties.rental`, `home.assessed_ratio`, `domicile_state`, `after_tax_contribution`, etc.) to `{ short: string; long?: string; sourceKey?: string }`. `short` is 1-2 sentences incl. units. `sourceKey` points into a small `HELP_SOURCES` map of official source URLs ALREADY in the repo (search `rules/*.yaml` `source:` values and `rules/PROVENANCE.md` for real URLs; reuse them; invent no URL).
2. **Components**: `HelpTip` (a "?" button next to a label: `aria-label="Help: <field>"`, opens a popover on click/focus/Enter and hover, Esc closes, `aria-describedby` wiring, readable at 14px, max-width 22rem, shows `short`, then `long` if any, then a "Source" link opening in a new tab with `rel="noopener noreferrer"`) and `Explainer` (a collapsible `<details>` titled "How this works" with 3-6 short plain sentences, an optional "Source" link, and a "Simplifications" bullet list of at most 4 items). Both reuse existing colors; base CSS before media overrides.
3. **Wire `HelpTip` into the shared field components** (`Field`, `MoneyInput`, `PercentInput`, etc. in ScenarioForm.tsx, and the equivalents in LocationPanel/EstateFields/OneOffSpending) via an optional `help` id prop, and SHORTEN the existing long inline hint paragraphs (`className="muted help"`) by moving their content into the registry (keep one-line hints only where they are essential, e.g. validation or a warning). Do not change any field label text that tests use (tests find fields by label): put the "?" OUTSIDE the label text node or exclude it from the accessible name (use `aria-hidden` on the glyph and a separate button whose own name is "Help: ...", placed as a sibling, not inside the `<label>`'s text content).
4. **Explainers (one per section)**: Household/filing, Accounts and withdrawals order, Income and Social Security (claim age, early-claim reinvest, never-claim), Spending, Health and cliffs (ACA cliff, IRMAA), Locations and timeline (domicile tax), Housing (property tax, assessed ratio, sale, rental), Assumptions, Estate and heirs. Content: what the plan does with the inputs and the main simplifications. Draft it from the README/BRIEF and the engine behaviours already documented there (read README.md, BRIEF.md, and the per-feature notes); no new claims; short.
5. **Scenario switches panel**: gather the scattered switch-style fields into one "Scenario switches" fieldset at the top of the Income and Social Security tab? NO: put it as its own card at the top of the **Household** tab titled "Scenario switches" containing: Never claim Social Security, Claim at 62 and reinvest (with its asset-mix control when ticked), the domicile state (if it is a plan-level switch), and any other plan-level boolean switch that already exists in the form (look for checkboxes bound to top-level scenario fields), each with a one-line description and a HelpTip. REMOVE them from where they were (keep the same state and the same disabled/mutually-exclusive logic and the same field labels so existing tests keep working; update tests only to find them on the Household tab).
6. **Basic / Advanced**: in the Assumptions tab and Health/Locations tabs, move the rarely-edited per-class yields, tax-drag or similar detail fields behind an "Advanced" `<details>` (collapsed by default, remembered via `useStoredFlag`), leaving the everyday fields visible (inflation and the four returns stay basic). Decide by reading what is there; list your choices in the final report. Fields inside a collapsed `<details>` must still be validated/counted (details content stays mounted).
7. A test (`help.test.ts`) that fails when a registered help id is not used or a used id is missing, and that every `sourceKey` resolves to a URL in `HELP_SOURCES`.

## Baseline
Branch `cc/ui-help` from main (da26c95). Expected green: pytest 919, vitest 227, lint/types clean. Nothing deleted or weakened; update tests only where fields moved (switches to the Household tab).

## Rules
- One task per commit, EXACT messages. Red first (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. New CSS: base rules before media overrides.
- Out of scope: wizard, tab merging, engine/api changes, olares/, version bumps, deep tax-law text.

## Steps
### H1 - help registry and components
`help.ts`, `HelpTip.tsx`, `Explainer.tsx` + tests (open/close, Esc, aria, source link attributes, registry consistency).
Commit: `feat(ui): help registry, HelpTip and Explainer components`
### H2 - help on fields, tabs Household, Accounts, Income, Spending
Wire `help` ids, shorten inline hints, add explainers. Tests: a representative HelpTip opens and shows the registry text; existing field-label queries still pass.
Commit: `feat(ui): field help on household, accounts, income and spending`
### H3 - help on the remaining tabs and the drawer editors
Health, Locations, Housing (properties, sale, rental, assessed ratio), Assumptions, Estate, one-off, heirs.
Commit: `feat(ui): field help on health, places, housing, assumptions and estate`
### H4 - Scenario switches panel
Commit: `feat(ui): scenario switches panel on the household tab`
### H5 - basic/advanced + docs
Commit: `feat(ui): advanced fields folded away; docs for help and switches`

## Acceptance
1. Every input has a "?" help (or an explicit exemption list in `help.ts` for self-explanatory fields such as names/dates, kept short), shown via keyboard and mouse. 2. Inline hint paragraphs shortened. 3. Explainers per section with source links from existing URLs only. 4. Switches panel on the Household tab with the same logic. 5. Advanced folding, still validated. 6. `make check` exit 0, counts at or above baseline. 7. `git diff --name-only da26c95..HEAD` only under web/ and README/BRIEF (+TASK.md). 8. No push/deploy/restart/stash. 9. Final report: advanced-field choices, the exemption list, deviations, existing tests changed and why.
