# TASK: UI round 2 (small fixes U1-U6, then the "What-if" panel W1-W2)

Follow the repo's CLAUDE.md. ONE approved change (eight tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Context: /opt/data/.hermes/plans/2026-12-08_ui-review-retirement-planner.md and /opt/data/.hermes/plans/2026-12-08_ui-round2.md. Phases 1-6 and follow-ups shipped (fixed `OverviewHeader`, `Sidebar` with icons, Overview, Plan summary, RepeatingList + Drawer, help registry, strategy bar "Active strategy" collapsible, wizard). The performance cache shipped (header shows "cached"). Cory's feedback (verbatim):

U1. "The header numbers and labels for the following should be aligned to the left side: Net to heirs, Ending Balance, Lifetime Federal Tax. The ov-value such as <span class="ov-value">Funded through 2065</span> is getting truncated on a wide screen. It should have the entire middle of the header to fill if needed. That is what I meant for you to center."
U2. "The Plan version history should just be another tab at the bottom of the left nav Results section. not the bottom of every page"
U3. "When I open a plan it lands on the Projection tab. Default to the Overview tab."
U4. "Update pages like the Projection to indicate when they are loading the projection. The current notice says to run it, but it is already running in the background."
U5. "Left Nav should stop scrolling once the history is moved off the bottom of all pages."
U6. "Fix the Active Strategy summary order so the Spending strategy is first, just like the inputs"
W.  "Spending and assumptions are 2 factors people really want to experiment with. Find a way to work those into a panel like you did the Active Strategy. It should also stand out, default collapsed to a summary when populated, and be on every page like the Active strategy is. These are the factors that are primary to explore questions around spending and investment ups and downs."

## Tasks
### U1 - header layout
Metrics area: the middle section takes ALL space between the Menu/left area and the right status group (`flex: 1 1 auto; min-width: 0`), metrics laid out left-aligned INSIDE it (label above value, both left-aligned text, `text-align: left`) for Net to heirs, Ending balance, Lifetime federal tax; the "Funded through ..." value must never truncate while room exists (let it grow; `white-space: nowrap` with the funded block `flex: 0 1 auto` and the other blocks fixed-width; ellipsis only when truly out of room); the metric group is centered as a whole within the middle area (`justify-content: center`) with equal gaps. Right group (issues chip, saved/updated, cached) stays at the right. One line, fixed 52px at 800-1440px+. Base CSS before @media. Tests where DOM-testable (class structure); the assistant checks visually.
Commit: `fix(ui): header metrics left-aligned in a centered group, funded text no longer truncated`

### U2 - version history as a nav tab
Move the Plan version history panel out of the bottom of every page into its own Results tab at the BOTTOM of the Results group in the sidebar (`id: "history"`, label "Version history", short "History", with an icon in `icons.tsx` e.g. history/clock). Keep it mounted per KEEP_MOUNTED logic like the others. Every existing history control keeps working. Tests: appears only on its tab, tab registered, URL/localStorage handling.
Commit: `feat(ui): version history as a Results tab`

### U3 - default landing
Opening a plan lands on Overview regardless of any stored tab from older builds? NO: a saved choice still wins within a session, but the DEFAULT for a plan opened from the Plans list (no `?out=` in the URL) is Overview: investigate why it lands on Projection (a stored localStorage key `rp.tab.out` that older builds wrote, e.g. "projection"; the default `out` id; a plan-open redirect) and fix the cause: opening a plan from the list or a new plan always starts on Overview; reloading or tab-switching keeps the current tab in the URL hash. Tests: open from list => Overview even with a stale stored value; `?out=projection` still wins.
Commit: `fix(ui): plans open on the Overview tab`

### U4 - loading notice
Results pages that say "run the projection" (Projection table, Withdrawals, Strategies, Optimizer/Levers panes etc.; grep "Run the projection", "Run projection to", "No projection yet") must reflect the real state: while the background run is pending show a loading state ("Calculating the projection...", `role="status"`, a small spinner glyph via CSS), when it errored show the error with a "Re-run" button, only when nothing has been requested show the run prompt. Use the existing run mutation state (`run.isPending`, `run.isError`, `result`) via one shared small component `ProjectionStatus`. Tests for pending, error, empty, done.
Commit: `fix(ui): results pages show when the projection is loading`

### U5 - sidebar stops scrolling
After U2 the sidebar must not scroll with the page: `position: sticky; top: var(--overview-h); height: calc(100vh - var(--overview-h)); overflow-y: auto` only when its content is taller than the viewport; no page-level scroll coupling (the nav stays fixed in view while the main column scrolls). Check the `.shell-nav` / `.sidebar` rules (Phase 1 had a measured stickiness problem). Fix at the cause (an ancestor with `overflow` or `align-items` preventing sticky; make `.shell` `align-items: flex-start`). Add a CSS comment with the cause. DOM tests if applicable; the assistant checks visually.
Commit: `fix(ui): left navigation stays in view while the page scrolls`

### U6 - Active strategy summary order
In the one-line "Active strategy" summary put the Spending strategy FIRST, then the remaining parts in the same order as the strategy bar inputs / the inputs tabs (find the summary builder and the input order; match the order of the controls shown when expanded). Tests for the string.
Commit: `fix(ui): active strategy summary lists spending first`

### W1 - "What-if" panel component
New `web/src/WhatIfBar.tsx`, shown on every plan page directly below the Active strategy bar, same visual family (collapsible, `aria-expanded`, `useStoredFlag`, content stays mounted when collapsed), titled "What if: spending and investments", but visually distinct (accent border/left bar, slightly raised card, icon) so it stands out. Collapsed (default WHEN the plan is populated: i.e. spending and assumptions have values; expanded for a new/empty plan) it shows a one-line summary: "Spend $X/yr, rises with inflation · Stocks 6.0%, Bonds 3.5%, Cash 2.0%, Real estate 4.0% · Inflation 2.5%" (units, derived from the scenario). Expanded it holds compact controls EDITING THE SAME scenario fields as the Spending and Assumptions tabs (one source of truth, no copies: bind to the same scenario state/updaters; changes re-run the projection live through the existing debounced mechanism):
- Spending: annual spending (amount), rises with inflation switch, spending strategy select if one exists in the strategy bar (do NOT duplicate the existing strategy control; link/mention instead), one-off total shown read-only with a link to the Spending tab.
- Assumptions: inflation, the four asset-class returns (stocks, bonds, cash, real estate), each with a `HelpTip` (reuse `help.ts` ids of the same fields).
- Quick "nudge" buttons: spending -10% / +10%, returns -1pt / +1pt (all classes), inflation -/+0.5pt, and "Reset to saved" which restores the values from the last SAVED version (only visible when changed). Show a small delta line "Net to heirs +$12,340 vs saved" using the existing saved-version comparison already built for the Overview (reuse that hook; no new API call).
- If the Active strategy bar already contains any of these fields, MOVE them here (one place), keeping labels so tests find them (update tests minimally to expand the bar first, as before).
Accessibility: labelled region, controls reachable by keyboard, no color-only status. Mobile: stacks under 900px.
Commit: `feat(ui): What-if panel for spending and assumptions on every page`

### W2 - wiring, tests, docs
Tests: shown on every output tab and input tab; collapsed summary text from a synthetic scenario; expanded edits change the scenario (same state as the Spending/Assumptions tabs: change in one is visible in the other); nudge buttons; Reset to saved; default state collapsed when populated and expanded when empty; `help.test.ts` consistency. README/BRIEF short note. Full `make check`.
Commit: `docs(ui): What-if panel, header and navigation updates`

## Baseline
Branch `cc/ui-round2` from the current main. Expected green: whatever main is at (vitest ~303+, pytest 949+).

## Rules
- One task per commit, EXACT messages. Red first where testable (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. New CSS: base rules BEFORE @media overrides. No scheme-qualified URLs in web/.
- NEVER run `pkill -f` or kill processes. Out of scope: engine/api, olares/, version bumps.

## Acceptance
1. U1-U6 behaviours as above. 2. What-if panel on every page, collapsed summary when populated, edits the same scenario fields, nudges, reset, delta. 3. `make check` exit 0, counts at or above baseline. 4. `git diff --name-only <base>..HEAD` only under web/ (+TASK.md, README/BRIEF). 5. No push/deploy/restart/stash. 6. Final report: root cause for U3 and U5, where the What-if fields were taken from, tests changed and why.

## Added by Cory (2026-12-08): glossary and the essentials error (tasks G1-G2, do after W2)

Cory: "I need a small glossary to define the options inside the 4 picklists on the Active Strategy section. Maybe a pop up glossary with a summary of each. You figure out what to call the button or link. Also the Essentials vs discretionary gives this error: spending.strategy: Value error, enter essential and discretionary spending"

### G1 - fix the essentials vs discretionary error
Cause: `engine/planner_engine/withdrawals/models.py` (SpendingStrategy validator) rejects kind "essentials" when `essentials` and `discretionary` are both 0; the Active strategy bar (`StrategyBar.tsx`, spending strategy select ~line 145) switches the kind without supplying amounts, so the first run after choosing it returns the 422. The Monte Carlo panel already has the two amount inputs (`MonteCarloPanel.tsx` ~line 291; reuse its field components/help ids `mc.essentials`, `mc.discretionary`, `mc.threshold`, `mc.discretionary_cut`). Fix in the UI only (NO engine change): when the user picks "Essentials vs discretionary" in the bar, prefill `essentials` and `discretionary` from the plan's annual spending (`scenario.spending` amount): essentials = 70% rounded to whole dollars, discretionary = the remainder (so they sum to the plan amount), keep existing values if already non-zero; and show the editable essentials, discretionary, threshold and cut fields inside the expanded bar directly under that select (only for that kind) with a one-line hint "Starts as a 70/30 split of your annual spending". Also guard: if the kind is essentials and both amounts are 0 (a hand edit), show an inline field error instead of firing the run. Tests: choosing the kind prefills 70/30 of the annual amount and the run does not 422; existing non-zero values are kept; zero/zero shows the inline error.
Commit: `fix(ui): essentials vs discretionary starts with a 70/30 split instead of a server error`

### G2 - strategy glossary
In the Active strategy bar (expanded body), next to the four strategy pickers (find them: spending strategy, withdrawal order, conversions/Roth, Social Security claim or market/returns model: whatever the four `select`s are in `StrategyBar.tsx`) add a link-style button "What do these mean?" (with a book icon from `icons.tsx`, add one) that opens a modal dialog (`role="dialog"`, `aria-modal="true"`, labelled "Strategy glossary", Esc and a Close button, focus trapped and returned, scrolls inside on small screens; use the existing Drawer if it fits, else a small modal component with base CSS before @media). Content: one section per picker with its heading and every option in that picker listed as a term with a 1-2 sentence plain-English definition (what it does and when it fits), derived from each option's existing `describe()` text / labels / README+BRIEF notes; no tax-code detail; "Source" links only from existing HELP_SOURCES. Put the definitions in a typed registry `strategyGlossary.ts` keyed by picker and option value, and add a test that EVERY option value present in each picker has a glossary entry (so new options can't ship without one). Optionally mark the currently selected option in each section ("Selected").
Commit: `feat(ui): strategy glossary dialog for the Active strategy pickers`

Acceptance additions: the essentials option no longer errors; every option of the four pickers has a glossary definition; the glossary opens from the bar and is keyboard accessible.

### G3 - note: spending excludes mortgage and other modelled liabilities
Cory: "Also need a note on the spending area not to include mortgage payment or any other liability already automatically calculated in."
Add a short visible note (not only a tooltip) at the top of the Spending tab, in the What-if panel next to the annual spending field, and in the wizard's Spending step: "Don't include your mortgage payment or any other cost the plan already calculates (mortgage, property tax, rental expenses, health premiums, taxes). Enter only everyday living costs." Find which costs are really modelled separately by reading the engine/README/BRIEF (mortgage, property tax and assessed ratio, rental expenses, health coverage premiums/ACA/IRMAA/Part D, federal/state/local taxes, one-off items) and list exactly those; do not claim anything the model does not do. Also update the `help.ts` entries for annual spending (and its Plan-summary label hint if any) with the same sentence, and the glossary-free `Explainer` for Spending. Tests: the note text shows on the Spending tab, the What-if panel and the wizard step.
Commit: `feat(ui): note that spending excludes costs the plan already calculates`

## Also in this branch: Re-run action (approved by Cory)
### R1 - replace the Run projection button
Remove the primary "Run projection" button from the strategy bar; add a small "Re-run" action next to the "Updated" status in the overview header, shown ONLY when the last run errored or the result is stale (inputs changed and the debounced run has not returned or failed). Keep the strategy bar's other controls (Real toggle, Pin). Update tests minimally (tests that clicked Run projection now rely on the automatic run or the Re-run action). Do this BEFORE W1.
Commit: `feat(ui): Re-run action in the header replaces the Run projection button`
