# TASK: UI rework phase 6, polish pass (tasks P1-P4)

Follow the repo's CLAUDE.md. ONE approved change (four tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Product scope: a retirement ESTIMATOR; keep it simple. Plan context: /opt/data/.hermes/plans/2026-12-08_ui-review-retirement-planner.md. Phases 1-5 shipped (main 3fed79f): fixed overview header + sidebar, Overview landing + Plan summary + change list, RepeatingList + side drawer, help registry + HelpTip + Explainer + Scenario switches + advanced fold, guided new-plan wizard. This is the FINAL phase: polish.

## Read first
`OverviewPage.tsx` (Kpi, Delta, the KPI grid, the issues card), `OverviewHeader.tsx`, `help.ts` (HELP, EXPLAINERS, HELP_SOURCES, sourceUrl, the help.test.ts patterns), `Explainer.tsx`, `HelpTip.tsx`, `styles.css` (note: base rules BEFORE @media overrides; `--overview-h` shared offset), `App.tsx` (routes, header/main/footer), `PlansPage.tsx`, `ComparePage.tsx`, `LocationsPage.tsx`, `Wizard.tsx`, `api.ts` (`YearRow`, `TraceEntry`, `CliffYear`, `ProjectionResult`), `OverviewPage.test.tsx`, `App.test.tsx`, `testServer.ts` (helpers: openDrawer, showHelp, legacyLanding).

## P1 - "Why this number?" on the Overview KPIs (help Tier 3)
Cory's decision (plan file, "Field help and explanations"): on Overview KPIs, a link opening the explainer for that number PLUS the plan's own trace lines (the engine emits trace steps per year).

1. **`WHY` registry in `help.ts`**: `export const WHY: Record<string, WhyEntry>` with `WhyEntry { body: string[]; sourceKey?: string }` (mirror `ExplainerEntry` style). Keys: `net_to_heirs`, `ending_balance`, `lifetime_tax`, `cliff_costs`, `social_security`, `first_rmd`. Two to four plain-English sentences each, high level, no formulas; `sourceKey` reuses an EXISTING `HELP_SOURCES` key (e.g. `estate_tax`/`step_up` for heirs, `tax_table` for lifetime tax, `aca_credit` for cliffs, `social_security_rules` for SS, `rmd` for the RMD year; omit when none fits).
2. **`why.ts`** (new): pure selector `whyTrace(result: ProjectionResult, kpi: string): { year: number; entries: TraceEntry[] } | null` picking the year most relevant to the KPI and up to 4 trace entries from that year's `row.trace`:
   - `first_rmd_year` -> the row whose year equals `summary.first_rmd_year` (null -> null).
   - `social_security` -> first row with Social Security income > 0 (use the same field OverviewPage already sums; fall back to the first claim year in `summary.social_security_start` if no row qualifies).
   - `lifetime_tax` -> the row with the highest `federal_tax` (ties: earliest year).
   - `cliff_costs` -> first row whose `cliffs` block shows a nonzero cliff loss or IRMAA surcharge (read the actual `CliffYear` fields in api.ts; fall back to the last row).
   - `ending_balance`, `net_to_heirs` -> the last row.
   Keep the rules simple and documented in a comment; no keyword filtering of trace text.
3. **`WhyPanel`** (new component, or inside OverviewPage if simpler): ONE shared panel rendered below the KPI grid, `role="region"` `aria-label="Why this number"`. Each `Kpi` gains an optional `why` prop (the registry key) rendering a small "Why?" button next to "Details" (`aria-expanded`, `aria-controls`). Clicking it sets the selected KPI; the panel shows: the KPI name as heading, the WHY body sentences, the Source link via `sourceUrl` when present (no scheme-qualified literals in TSX - use `sourceUrl`), and "From your plan:" lines `year - step: description` (truncate a description over ~140 chars with an ellipsis) from `whyTrace`. A Close button clears the selection. Clicking another KPI's "Why?" swaps the content. When `whyTrace` returns null, omit the trace section (still show the body).
4. Wire all six KPIs that exist (net to heirs, ending balance, lifetime tax, cliff costs, Social Security, first RMD year).
5. **Tests (red first)**: `whyTrace` per KPI on a fixture result with distinguishable years/taxes/cliffs (extend `testFixtures.ts` or build a small local fixture); panel opens on "Why?", shows body + source link + trace lines, closes, swaps between KPIs; a `help.test.ts`-style test that every `WHY` key has a non-empty body and every `sourceKey` exists in `HELP_SOURCES`. Never delete or weaken an existing assertion.

Commit: `feat(ui): why-this-number panels on overview KPIs`

## P2 - Density pass and design tokens (CSS-focused)
1. Add tokens to the `:root` block in `styles.css`: `--space-1: 0.25rem; --space-2: 0.5rem; --space-3: 0.75rem; --space-4: 1rem; --space-5: 1.5rem; --radius: 6px; --border: #d0d7de; --fg-muted: #59636e;` (keep existing values identical so nothing shifts unexpectedly).
2. Apply the tokens consistently: card-like surfaces (`.kpi`, `.ov-issues-card`, `.ov-chart`, explainer, drawer body), table cell padding (slightly tighter rows, e.g. 0.25rem 0.5rem), button padding, section spacing. Replace hardcoded `#59636e`/`#d0d7de`/repeated radii with the tokens where they mean the same thing. Do NOT redesign: same layout, same sizes unless a value is inconsistent today.
3. Base rules BEFORE any `@media` block (CSS appended after media queries silently overrides them - a known defect class in this repo).
4. No new tests required (CSS-only); `make check` must stay green and existing tests must not change. If you touch a TSX file for a class rename, update the tests that query that class deliberately.

Commit: `style(ui): density pass and design tokens`

## P3 - Accessibility pass
1. **Focus visibility**: extend the existing `button:focus-visible, input:focus-visible, select:focus-visible` rule to also cover `a:focus-visible`, `summary:focus-visible` and `[tabindex]:focus-visible` (same outline style).
2. **Skip links beyond the plan page**: the plan page already has one (ProjectionPage "Skip to content" -> `#main-content`). Add a skip link on the OTHER top-level routes (plans list, compare, locations, wizard): in `App.tsx` give `<main>` an id (e.g. `app-main`) + `tabIndex={-1}` and render a "Skip to content" button (className `skip-link`, same pattern as ProjectionPage's) only on those routes; clicking focuses `<main>` and must not touch the URL hash. Do NOT add a second skip link on plan routes (ProjectionPage keeps its own; avoid duplicate `main-content` ids).
3. **Contrast**: audit text colors used for meaning against WCAG AA 4.5:1 on white and fix the offenders with accessible values (e.g. the good/bad delta colors, `.ov-ok`, `.muted`, link color). Report which colors you changed.
4. **Landmarks/headings**: verify one `h1` (app header), page titles `h2`, sections `h3`+ on the pages you touched; fix any skipped levels you introduce. Ensure the WhyPanel button/region pairing is correct (aria-expanded/aria-controls).
5. **Tests (red first where behaviour)**: App-level skip link tests for at least the plans list and one other route (focus moves to main, hash unchanged, exactly one skip link per route); keep the existing PlanTabs skip test green. CSS-only items (focus-visible, contrast) need no jsdom test - say so in the report.

Commit: `feat(ui): accessibility pass`

## P4 - Narrow-width and mobile polish
1. Audit for horizontal overflow at 800px and 375px viewports by reading the CSS and component markup (you cannot run a browser; Hermes verifies after the run): every wide table must sit in `.table-wrap` (overflow-x auto); no fixed pixel width larger than ~360px on any element that appears at narrow widths; the KPI grid, toolbar/toolbar-actions, drawer (max-width 100vw), and the overview header must degrade gracefully.
2. Fix what you find with MINIMAL, conservative changes (add `min-width: 0` / `flex-wrap` / a small `@media (max-width: 480px)` tweak where justified). Place any new `@media` blocks AFTER the base rules. Do not restructure components.
3. List every change you made in the commit message body or the final report so Hermes can re-verify each one in a real browser.
4. No new tests required unless a behaviour change forces one.

Commit: `fix(ui): narrow-width and mobile overflow polish`

## Baseline
Branch `cc/ui-polish` from main (3fed79f). Expected green before you start: pytest 919 passed; vitest 43 files / 271 tests passed; ruff/mypy/eslint/tsc clean (`make check` exit 0). Counts must end at or above baseline; nothing deleted or weakened.

## Rules
- One task per commit, EXACT messages above. Red first for P1/P3 behaviour tests (write the failing test, see it fail, implement; never `git stash`). `make check` green before EACH commit; check its exit code, never pipe it through tail/head.
- Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install. `npm run build` is fine.
- Do NOT push, deploy or restart anything. Do not start dev servers on fixed ports.
- New CSS: base rules before `@media` overrides. `tests/test_no_external_origins.py` bans scheme-qualified URLs anywhere under web/: store host+path and build the scheme in code (`sourceUrl` does this).
- Out of scope: engine/api/schema changes, olares/, version bumps, the backlog (shortfall helper in retirement-planner-backlog.md), an unsaved-changes guard, tab merging, chart color/marker redesign, wizard steps (only its skip link), anything in retirement-planner-backlog.md.

## Acceptance
1. Every Overview KPI with a WHY entry has a "Why?" button opening the shared panel with body text, optional Source link, and up to 4 plan-trace lines from the relevant year; keyboard accessible; Close works; switching KPIs swaps content.
2. Design tokens defined in `:root` and applied; no visual redesign.
3. Skip link on plans/compare/locations/wizard routes focusing main without touching the hash; focus-visible covers links/summary/tabindex; contrast offenders fixed and reported.
4. Narrow-width audit done; every P4 change listed for re-verification.
5. `make check` exit 0 with counts at or above baseline (pytest 919, vitest 271).
6. `git diff --name-only 3fed79f..HEAD` only under web/ (+ TASK.md).
7. No push/deploy/restart/stash. Final report: what changed per task, deviations, existing tests changed and why, and anything you could NOT verify.