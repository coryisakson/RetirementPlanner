# TASK: UI round 5 (tasks N1-N4): rename, header alignment, issues fly-out

Follow the repo's CLAUDE.md. ONE approved change (four tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Context: round 4 (spending and assumptions input tabs removed, panel `WhatIfBar.tsx` holds them) is on this branch's base. Cory's words follow.

### N1 - rename the What-if panel to "Budget and Market"
"how about the Budget and Market" (final name). User-facing title becomes "Budget and Market" (was "What if: spending and investments"), plus its toggle text, aria labels/regions, nudge labels that say "what if", `help.ts`/README/BRIEF text, and the print CSS comment. Rename the component/files/classes to `BudgetMarketBar` / `.budget-market` (git mv the files and tests; update imports; keep the localStorage key reading BOTH the old `whatIfOpen.<planId>` and the new `budgetMarketOpen.<planId>` so remembered state survives). Update tests (queries by the old title) minimally.
Commit: `refactor(ui): rename the What-if panel to Budget and Market`

### N2 - header alignment
"The items I asked you to left align in the header are still not on the left. I want those far left just like the save state is far right." Net to heirs, Ending balance and Lifetime federal tax sit FAR LEFT (flush with the header's left padding, after the menu button on narrow screens), the funded/shortfall text ("Funded through ..." / "Shortfall in N years") is centered in the remaining space between them and the right group, and the issues chip / saved status / cached stay far right. CSS: `.ov-metrics` `justify-content: flex-start` (a wrapper `display: contents` or split the three metrics and the funded block into siblings if easier so the funded block can use `margin-inline: auto`), funded `flex: 1 1 auto; text-align: center; min-width: 0` so it has the whole middle and does not truncate when there is room. One line, 52px, no overflow at 800/1100/1440/1920. Base rules BEFORE @media. Add a DOM-structure test where possible; the assistant verifies positions in a browser.
Commit: `fix(ui): header metrics flush left, funded text centered in the middle`

### N3 - issues fly-out panel
Cory: "why do the error show on the Assumptions menu Tab? We also show an indicator in the header, so put the actual errors in a side fly out panel so I can actually read them."
- Remove the error/issue count badges from the Inputs sidebar tabs (`inputTabs` badge in `ScenarioForm.tsx` ~line 1053-1067 and `ProjectionPage.tsx` ~line 562 as applicable). The sidebar shows no error text or badges.
- Clicking the header issues chip ("N issues" / "No issues") opens a right-side fly-out (reuse `Drawer`, title "Issues") that lists EVERY issue in readable form: validation errors from the server 422 (parse the "path: message; path: message" string into one row per error with the field's human label, the message in plain words, and a "Go to field" link that opens the right input tab/panel (Budget and Market panel for spending/assumption fields), expands and focuses the field), browser-rejected field problems, and the projection warnings the chip already counts (with their severity). Group as "Fix these first" (errors) and "Heads up" (warnings), each row full-width wrapping text, no truncation. Empty state "No issues" (+ link to Recommendations as the chip does now). Esc/Close returns focus to the chip. The drawer must not block the page (non-modal, as the other drawers).
- The count in the chip must equal the number of rows in the fly-out (test). Keep the chip's `aria-label`.
- Keep behaviour: errors still auto-open the Budget and Market panel when it holds an invalid field.
Tests: chip opens the fly-out; a synthetic 422 produces readable rows; "Go to field" navigates; sidebar has no badges; count parity; Esc closes and returns focus.
Commit: `feat(ui): issues fly-out panel replaces tab error badges`

### N4 - docs
README/BRIEF note for the fly-out and the panel name. Full `make check`.
Commit: `docs(ui): Budget and Market panel and the issues fly-out`

## Baseline
Branch `cc/ui-round5` from `cc/ui-round4` (not yet on main): expected green pytest 994, vitest at or above whatever round 4 ended with.

## Rules
- One task per commit, EXACT messages. Red first where testable (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. No scheme-qualified URLs in web/. NEVER run `pkill -f` or kill processes. Out of scope: engine/api, olares/, version bumps.

## Acceptance
1. Panel named Budget and Market everywhere user-facing. 2. Header metrics flush left, funded centered, status far right. 3. Issue details only in the fly-out; no tab badges. 4. `make check` exit 0. 5. `git diff --name-only <base>..HEAD` only under web/ (+TASK.md, README/BRIEF). 6. No push/deploy/restart/stash. 7. Final report: deviations and tests changed.
