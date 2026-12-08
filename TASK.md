# TASK: UI rework follow-ups from Cory (tasks P1-P5)

Follow the repo's CLAUDE.md. ONE approved change (five tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Product scope: a retirement ESTIMATOR. Plan context: /opt/data/.hermes/plans/2026-12-08_ui-review-retirement-planner.md. Phases 1-6 shipped (main d740046): fixed `OverviewHeader`, `Sidebar`, Overview (with why-panels), Plan summary, RepeatingList + Drawer, `help.ts` + `HelpTip` + `Explainer`, wizard, density/a11y/mobile polish. Cory's feedback (verbatim):

1. "page loads under the header - fix it because I cant see the top of the page."
2. "header collapse makes no sense because the size doesnt change. Just remove that button, center the result text, and put the issue state and save status to the right"
3. "Active strategy sits fully expanded at the top of every page. Make it collapsed by default with the existing 1 line Active Strategy summary."
4. "Want helpers for the results fields: monte carlo, and recommend weights"
5. "2 character left nav menu side-mono are ugly and hard to read. Generate real icons or use a common library like font awesome"

## Tasks
### P1 - content is hidden under the fixed header
Find the cause (header is `position: fixed`, height `--overview-h`; check `.overview-spacer`, sticky `.toolbar` at `top: var(--overview-h)`, sidebar sticky offset, page title/h1, the plan page wrapper, scroll position/anchors, focus-moved headings, drawer top offset, tab switches and route changes that keep the old scroll offset). Fix at the cause so the first heading is fully visible below the header on EVERY page and tab on load and after switching tabs (scroll to top on tab/route change; `scroll-margin-top` / `scroll-padding-top` for anchors and focus). Add tests for what is testable in jsdom (spacer present and uses the same CSS variable; scroll reset on tab change) and a CSS comment explaining the cause. The assistant verifies visually afterwards.
Commit: `fix(ui): page content starts below the fixed header`

### P2 - simpler overview header
Remove the "Collapse overview" button and its state (stored flag, CSS, tests of the collapse behaviour; intended deletion, keep every other assertion). Layout: metrics CENTERED in the bar (net to heirs, ending balance, lifetime federal tax, funded through); the issues chip and the saved/updated status grouped at the RIGHT edge; the narrow-screen Menu button stays at the left. One line, fixed height at 800-1440px. Base CSS rules BEFORE @media overrides.
Commit: `feat(ui): simpler overview header without collapse, centered results, status at the right`

### P3 - Active strategy collapsed by default
The "Active strategy" panel (strategy bar at the top of every page) renders fully expanded. Make it collapsible, collapsed by default, showing only the existing one-line summary (reuse the exact text/component) with a "Change" toggle (`aria-expanded`, keyboard operable), expanded state remembered with `useStoredFlag`. Content stays mounted when collapsed (use `hidden`/`details`) so its fields remain validated; tests that need its controls expand it first (minimal edits, keep every assertion).
Commit: `feat(ui): active strategy collapsed to its summary by default`

### P4 - help for results fields
Add `HelpTip` and `help.ts` entries (short, plain, high level; links only from existing `HELP_SOURCES`, no new URL) for the **Monte Carlo** panel (trials, seed, volatility/standard deviation, correlations if present, success/ruin probability, percentile outputs and chart bands, every input and headline result) and the **Recommendations** panel (each weight/objective field, what raising it does, plus the score and ranking columns). Add an `Explainer` ("How this works", 3-5 sentences plus up to 4 simplifications) to each of the two panels. Keep labels unchanged ("?" is a sibling button with visually hidden text "Help: ..."). `help.test.ts` consistency (every id used and registered) must pass.
Commit: `feat(ui): help for Monte Carlo and recommendation weights`

### P5 - real icons in the sidebar
Replace the two-letter monograms with real icons. NO new dependency, NO CDN (`tests/test_no_external_origins.py` bans external URLs; no installs): create `web/src/icons.tsx` with inline SVG components in one consistent line style (24x24 viewBox, `stroke="currentColor"`, stroke-width 1.75, round caps/joins, `fill="none"`, `aria-hidden="true"`, `focusable="false"`), Lucide/Feather style. One per existing sidebar item id (Household: users; Accounts: wallet/landmark; Income and Social Security: banknote/dollar; Spending: receipt/shopping-cart; Health: heart-pulse; Locations: map-pin; Housing: home; Assumptions: sliders; Estate: gift/scale; Overview: layout-dashboard; Projection: table/trending-up; Strategies: git-branch/route; Monte Carlo: dice/bar-chart; Recommendations: lightbulb; Optimizer: target; Levers: sliders-horizontal; Summary: file-text; etc. Map every id present; generic dot fallback). 20px, readable, label next to icon; in the collapsed rail the icon alone with `title` and the accessible name stays the label. Test: every sidebar id has an icon, icons aria-hidden, button names unchanged. Also use an icon for the header Menu button if trivial.
Commit: `feat(ui): inline SVG icons in the sidebar`

## Baseline
Branch `cc/ui-followups` from main (d740046). Expected green: pytest 919, vitest 289, lint/types clean.

## Rules
- One task per commit, EXACT messages. Red first (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. No scheme-qualified URLs in web/ except via the existing host-and-path pattern in `help.ts`.
- NEVER run `pkill -f` or kill processes.
- Out of scope: engine/api, olares/, version bumps, new features.

## Acceptance
1. Top of every page visible below the header. 2. Header has no collapse button; centered metrics; issues and save status at the right. 3. Active strategy collapsed by default with the one-line summary. 4. Monte Carlo and Recommendations have field help and explainers. 5. Sidebar SVG icons, no monograms, no external assets. 6. `make check` exit 0, counts at or above baseline. 7. `git diff --name-only d740046..HEAD` only under web/ (+TASK.md, README/BRIEF). 8. No push/deploy/restart/stash. 9. Final report: root cause of the header overlap, tests changed and why.
