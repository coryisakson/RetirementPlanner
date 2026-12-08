# TASK: UI round 4, remove the Spending and Assumptions input tabs (tasks X1-X3)

Follow the repo's CLAUDE.md. ONE approved change (three tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Cory: "we can remove spending and assumptions from inputs now because of the new what if panel we have for them."

Context: main aa82df3+ (chart 0.0.39). `INPUT_TABS` in `web/src/ScenarioForm.tsx` (~line 979) has `spending` ("Spending", section "Spending", legend at ~line 1140: Explainer "spending", `Annual spending (today's $)`, `Rise with inflation`, `OneOffSpendingFields`) and `assumptions` ("Assumptions and markets", section "Assumptions", ~line 1173: Explainer "assumptions", Inflation, Stocks/Bonds/Cash/Real estate return). The What-if panel (`web/src/WhatIfBar.tsx`) already edits annual spending, inflation switch, inflation and the four returns on every page and shows the spending note. What it does NOT hold: the one-off spending list (`OneOffSpendingFields`, a RepeatingList with drawer), the two Explainers, and the sections' validation/badge wiring.

## Tasks
### X1 - give the remaining content a home in the What-if panel
- Move the one-off spending list (`OneOffSpendingFields`, unchanged behaviour: summary rows, drawer, add/duplicate/delete) INTO the What-if panel, as a "One-off spending" subsection below the spending fields (replacing the read-only total + link). Keep the panel's collapsed one-line summary, and make the summary also mention the one-off count/total when present ("2 one-offs, $45,000 total").
- Move the two Explainers ("spending", "assumptions", their `id`s and content unchanged) into the panel (one "How this works" block per group, or one combined disclosure per group).
- The panel's open state must auto-open when it contains a field with a validation problem (so errors are never hidden in a collapsed panel), and the problem count must still feed the header issue count and the Plan summary. Fields stay mounted when collapsed (as now).
- Keep every field label and help id so existing tests still find them.
Commit: `feat(ui): one-off spending and the explainers live in the What-if panel`

### X2 - remove the two tabs
Remove `spending` and `assumptions` from `INPUT_TABS`/the sidebar Inputs group (and their icons from the map only if unused elsewhere: the icon file may keep them). The guided wizard (`Wizard.tsx` and its steps) still needs the Spending and Assumptions fields in its own steps: keep those sections renderable for the wizard (export the section components or render them from ScenarioForm with a prop) but NOT as navigation tabs. Handle stale state: `?in=spending`, `?in=assumptions` and a stored `rp.tab.in` of either must fall back to the default input tab (Household) without error; Plan summary section links that pointed to those tabs must now open/focus the What-if panel (expand it and scroll to it); any "Details"/link from the Overview to those tabs likewise; the spending note and its location in the panel stay. Update tests minimally (queries that opened the Spending or Assumptions tab now expand the What-if panel); keep every behavioural assertion; do NOT delete tests, move them.
Commit: `feat(ui): remove the Spending and Assumptions input tabs`

### X3 - docs and polish
README/BRIEF/help text: replace mentions of the Spending and Assumptions tabs with the What-if panel; the glossary or `help.ts` entries that name the tabs; the What-if panel on the Plans/Wizard pages unaffected. Full `make check`.
Commit: `docs(ui): spending and assumptions are edited in the What-if panel`

## Baseline
Branch `cc/ui-round4` from the current main. Expected green: pytest 994, vitest 342, lint/types clean.

## Rules
- One task per commit, EXACT messages. Red first where testable (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. No scheme-qualified URLs in web/. Base CSS before @media overrides.
- NEVER run `pkill -f` or kill processes. Out of scope: engine/api, olares/, version bumps.

## Acceptance
1. No Spending or Assumptions entry in the Inputs nav; stale URLs/stored tabs fall back cleanly. 2. Every former field (annual spending, rise with inflation, one-off items, inflation, four returns, both explainers) is reachable in the What-if panel, which opens itself when it holds an invalid field. 3. The wizard's Spending and Assumptions steps still work. 4. Plan summary and Overview links land on the panel. 5. `make check` exit 0, counts at or above baseline. 6. `git diff --name-only <base>..HEAD` only under web/ (+TASK.md, README/BRIEF). 7. No push/deploy/restart/stash. 8. Final report: tests changed and why, how invalid fields are surfaced, deviations.
