# TASK: UI rework phase 3, compact repeating lists with a side drawer (tasks R1-R5)

Follow the repo's CLAUDE.md. ONE approved change (five tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Product scope: a retirement ESTIMATOR; simple and readable. Plan context: /opt/data/.hermes/plans/2026-12-08_ui-review-retirement-planner.md (DECISIONS: side drawer for editing list items; UX research notes: simple topic tables, right-aligned numbers, units in headers, totals row, empty states that teach, inline validation). Phases 1-2 shipped (main ce172b7): fixed `OverviewHeader`, `Sidebar`, `OverviewPage`, `PlanSummary` (reuse its table styling/formatting for list rows where sensible). The projection reruns on every input change (debounced).

## Problem (Cory)
Repeating items (accounts, properties, one-off spending, heirs, location timeline, mortgage) render as stacked full-size forms with an "Add" field at the bottom, so tabs become very long.

## Design (decided)
1. A reusable `web/src/RepeatingList.tsx` (generic over item type), with:
   - A compact TABLE of summary rows (one row per item: columns defined by the caller, numbers right-aligned with units in the header, a totals row if the caller gives one), `role="table"` semantics, row actions: Edit, Duplicate, Delete (with a confirm via the existing pattern or an inline "Undo" toast for 5s; pick the simpler), Move up/down buttons (reorder only where order is meaningful: accounts and timeline entries; the caller opts in).
   - "Add" button (and an optional type picker when the caller supplies types, such as account types) that appends a NEW item with the caller's defaults and OPENS THE DRAWER on it.
   - Empty state: one-line explanation plus the Add button.
   - Inline row warnings (a small "!" with title text) from a caller-supplied `warn(item)` function.
2. A reusable `web/src/Drawer.tsx`: a right-side panel (about 28rem wide, full height below the fixed header, `role="dialog" aria-modal="false"` with a labelled heading, close button, Esc closes, focus moves into it when opened and returns to the row's Edit button when closed, backdrop optional/none so the live header and the page stay visible and the projection keeps updating as fields change). Edits apply LIVE to the scenario (no OK/Cancel); the drawer title shows the item name. On narrow screens (<900px) it becomes full width. CSS base rules BEFORE any @media overrides.
3. Apply to, in this order (one commit each where large): **Accounts** (the biggest win: summary columns name, type, owner, balance; totals by tax bucket stay as now if present; the drawer holds the existing per-account fields UNCHANGED, i.e. reuse the existing account editor component inside the drawer; account-type picker on Add), **Other properties** (name, location, market value, rented, sold year), **One-off spending**, **Heirs**, **Location timeline** entries, and the **Mortgage** if it is a list (otherwise leave). Do not change what any field means or how it is saved; only the container changes. Keep all existing field labels so the existing tests keep working inside the drawer (open the drawer in tests first).
4. Keep the tab panel keyed validation badges working (a field inside a closed drawer can be invalid: the list row shows the warning and the tab badge still counts it; validity counting for fields in a closed drawer may need those fields to stay mounted: if the form counts browser-rejected fields from mounted inputs, keep a hidden mounted copy OR count validity from the scenario model; choose the simplest correct way and explain).
5. Accessibility: drawer is a labelled region; list actions have accessible names that include the item name ("Edit Alex 401(k)").

## Baseline
Branch `cc/ui-lists` from main (ce172b7). Expected green: pytest 919, vitest 208, lint/types clean. Nothing deleted or weakened; update existing tests only to open the drawer first, keeping every behavioural assertion.

## Rules
- One task per commit, EXACT messages. Red first (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. New CSS: base rules before media overrides.
- Out of scope: tab merging, help tooltips, wizard, engine/api changes, olares/, version bumps.

## Steps
### R1 - Drawer and RepeatingList components
Components + tests (open/close, Esc, focus return, add opens drawer, delete/undo, move up/down, totals row, empty state, warnings).
Commit: `feat(ui): RepeatingList and side Drawer components`
### R2 - accounts
Commit: `feat(ui): accounts as a compact list with a drawer editor`
### R3 - properties and one-off spending
Commit: `feat(ui): properties and one-off spending as lists with drawers`
### R4 - heirs, timeline, mortgage
Commit: `feat(ui): heirs and location timeline as lists with drawers`
### R5 - polish, docs, validation
Badges/validation check, keyboard path, README/BRIEF short note. Full `make check`.
Commit: `docs(ui): repeating lists and the drawer`

## Acceptance
1. Accounts, properties, one-off spending, heirs, timeline use summary rows + drawer. 2. Add/Duplicate/Delete/Reorder work and the projection reruns live. 3. Validation badges still count issues in drawers. 4. Existing field labels/behaviours unchanged. 5. `make check` exit 0, counts at or above baseline. 6. `git diff --name-only ce172b7..HEAD` only under web/ and README/BRIEF (+TASK.md). 7. No push/deploy/restart/stash. 8. Final report: how validation counting in closed drawers works, deviations, existing tests changed and why.
