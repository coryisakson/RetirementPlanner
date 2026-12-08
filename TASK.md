# TASK: UI rework phase 1, app shell: fixed top overview header + left sidebar navigation (tasks U1-U4)

Follow the repo's CLAUDE.md. ONE approved change (four tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Product scope: this is a retirement ESTIMATOR; keep things simple. Plan context: /opt/data/.hermes/plans/2026-12-08_ui-review-retirement-planner.md (read its DECISIONS, header placement and field-help sections).

## Current structure (read the code to confirm)
- `web/src/App.tsx` (routes by hash), `ProjectionPage.tsx` (the plan editor: `.projection` > `.toolbar` with `<h2 className="page-title">` + save form; the inputs area is `ScenarioForm.tsx` with `TabBar` "Plan inputs" over `INPUT_TABS`; results area has `TabBar` "Results" over `OUTPUT_TABS`; strategy bar; projection summary table), `Tabs.tsx` (`TabBar`, `TabPanel`, `useTabState` keep tab state in the URL hash `?in=..&out=..` and localStorage), `styles.css`.
- Tab state, deep links (`?in=`/`?out=`), tab panels, badges (error counts, running spinners, pinned counts) and ALL existing behaviour must keep working. Existing tests (e.g. `PlanTabs.test.tsx`) encode tab roles: update them deliberately; never delete or weaken a behavior test.

## Design (decided by Cory)
1. **Fixed overview header**: ABOVE the page title, pinned to the very top of the viewport (`position: sticky/fixed; top: 0`, high z-index), full width, NEVER scrolls away, on every PLAN page (inputs and results). Compact (about 48-56px), collapsible to a single line (state remembered via `useStoredFlag`), never hidden. Content (from the editor's EXISTING live projection result; no second API call): net to heirs (real if the page's real toggle is on, else nominal; label which), ending balance, lifetime federal tax, funded state ("Funded through <end>" or "Shortfall in N years" using the existing shortfall data), warnings/issues count (button that scrolls/opens the first issue tab or the recommendations tab, reuse existing validation counts), and a status chip: "Calculating..." while the projection runs, "Updated" otherwise, "Error" if the run failed; a "Saved"/"Unsaved changes" indicator. Each metric has a title/aria-label with its full name and units. Format with the existing `format.ts` helpers. If the projection result is not yet available show "-" placeholders (no layout jump: fixed widths).
2. **Left sidebar navigation** replacing BOTH horizontal TabBars: two groups, INPUTS (the 9 input tabs) and RESULTS (the 11 output tabs), each group heading collapsible, items with SHORT labels (add a `short` label to `INPUT_TABS`/`OUTPUT_TABS`; the long labels stay as the panel headings/tooltips and in tests where they are the accessible names, keep `role="tab"` semantics with `aria-controls` panels and arrow-key navigation, vertical orientation `aria-orientation="vertical"`), badges preserved, the active item highlighted, sidebar scrolls independently of the page (sticky below the header, `height: calc(100vh - header)`), collapsible to an icon-width rail with a toggle (state remembered). On narrow screens (< 900px) the sidebar becomes a top drawer opened by a "Menu" button in the header. Use text only (no icon library); a leading 1-2 letter monogram is acceptable.
3. **Layout**: header (full width, top) -> below it: sidebar (left) + main column (page title row with save form, then the active panel). Inputs and Results both live in the main column as today (the existing "inputs open/closed" flag becomes: selecting an INPUTS item shows the inputs panel for that tab; selecting a RESULTS item shows that results panel; both never shown at once. If the current page shows inputs above results on one screen, keep that arrangement but drive it from the sidebar so only the selected group's panel is expanded; use judgment, keep it simple, and note what you chose.)
4. Do not rename tab ids, URL params or panel ids. Do not merge tabs in this phase. No engine/API changes, no schema change.

## Verification the maintainers will do
The orchestrator will start the built app and look at screenshots in a real browser (1440x900 and 800x700). Make sure `npm run build` (via `make build`/`make check`) works and the layout is sane at both sizes: no horizontal scroll, header never overlaps content (reserve its height with padding-top or sticky flow), sidebar usable.

## Baseline
Branch `cc/ui-shell` from main (cbbe58e). Expected green: pytest 919, vitest 160, lint/types clean. Nothing deleted or weakened.

## Rules
- One task per commit, EXACT messages. Red first (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine.
- Out of scope: tab merging, RepeatingList/drawer, help tooltips, Overview page, wizard, any engine/api change, olares/, version bumps.

## Steps
### U1 - overview header component
`web/src/OverviewHeader.tsx` (+ test): props are the summary figures, status and warnings; renders fixed at top; collapse toggle; placeholders; formats; accessible names. Wire it into `ProjectionPage` above everything on plan pages (use a layout wrapper so it can span full width). Tests: renders the metrics for a synthetic result, shows "Calculating..." while pending, shows Shortfall text when shortfall years > 0, collapse persists.
Commit: `feat(ui): fixed overview header on plan pages`
### U2 - sidebar component and nav groups
`web/src/Sidebar.tsx` (+ test): generic grouped vertical tabs (role tablist/tab, arrow keys, collapse group, collapse rail), driven by the same `TabDef` lists; `short` labels added to `INPUT_TABS`/`OUTPUT_TABS`. Unit-test keyboard behavior and badges. Do not wire it yet if that makes the commit too big; keep tests green.
Commit: `feat(ui): grouped vertical sidebar navigation component`
### U3 - wire the shell
Replace both TabBars with the sidebar, restructure layout (header + sidebar + main), keep tab state/URL/localStorage behavior, panels and badges; responsive drawer under 900px; CSS in `styles.css` (use the existing variables/colors). Update `PlanTabs.test.tsx` and any test that queried the old tablists, keeping every behavioral assertion (URL hash round trip, badge counts, keep-mounted panels, running spinner).
Commit: `feat(ui): left sidebar replaces the tab strips`
### U4 - polish and docs
Collapsed states remembered, focus management (focus moves to the panel heading on selection via keyboard only if cheap), skip link "Skip to content", README/BRIEF short note on the new layout. Full `make check`.
Commit: `docs(ui): app shell layout`

## Acceptance
1. Header fixed at top on every plan page, with live figures and status. 2. Sidebar with INPUTS and RESULTS groups; tab URL/localStorage/deep links unchanged. 3. Narrow-screen drawer. 4. `make check` exit 0, counts at or above baseline (vitest may rise). 5. `git diff --name-only cbbe58e..HEAD` only under web/ and README/BRIEF (+TASK.md). 6. No push/deploy/restart/stash. 7. Final report: what you chose for the inputs/results arrangement, deviations, every existing test changed and why.
