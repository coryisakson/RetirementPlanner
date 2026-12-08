# TASK: UI rework phase 2, Overview page, plan summary, change-since-last-version (tasks O1-O4)

Follow the repo's CLAUDE.md. ONE approved change (four tasks, one commit each). UI ONLY (web/). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not touch the live app or database.**

Product scope: a retirement ESTIMATOR; keep it simple and readable; no deep tax detail. Plan context: /opt/data/.hermes/plans/2026-12-08_ui-review-retirement-planner.md (DECISIONS, header placement, field-help and UX research notes). Phase 1 (shipped, main 8d30426) added the fixed `OverviewHeader` and the `Sidebar` (Inputs / Results groups). Read `ProjectionPage.tsx`, `OverviewHeader.tsx`, `Sidebar.tsx`, `Tabs.tsx`, `api.ts` first. The projection now runs on open and re-runs (debounced) on every input change; reuse that result (`result`/`run`), do NOT add a second projection call.

## Design (decided by Cory: Overview first)
1. **Overview** becomes the FIRST item of the RESULTS group (`id: "overview"`, label "Overview") and the DEFAULT page when a plan opens (the default for the `out` tab fallback and the initial shown group is Results/Overview; a saved `?in=`/`?out=`/localStorage choice still wins; keep every existing tab id and URL param).
   Content, top to bottom (cards in a responsive grid, plain CSS in styles.css, existing colors):
   - **Funded banner**: one sentence, large: "Funded through <year>" (green) or "Shortfall in N years, first in <year>" (red), plus the plan name and the nominal/real toggle already on the page (reuse the same `real` state).
   - **KPI cards** (each with label, big number, unit, and a small "Details" link that opens the relevant tab via the existing tab setters): Net to heirs; Ending balance; Lifetime federal tax; Lifetime ACA/IRMAA cliff costs (use `lifetime_cliff_costs`); Social Security start and total (if present in the result); first RMD year. Use what the result summary already exposes; omit a card if its datum is absent. Each number has a `title`/aria-label with its full name and units.
   - **One chart**: the existing balance-by-account chart component (`BalanceChart`) at a compact height, reused as is.
   - **Top issues**: up to 3 items drawn from existing data: validation/browser issues (the header's issue counts), shortfall years, near-cliff years, notes/warnings already in the result; each links to its tab. If none: "No issues found" with a check mark (text).
   - **Delta vs saved version**: when the inputs are dirty (unsaved), show next to Net to heirs, Ending balance and Lifetime tax the change versus the last SAVED version's result (green up / red down arrows with the amount). Compute it from a run of the saved version that the page already has or can fetch with the EXISTING `runVersion` endpoint once per opened version (react-query cached, `staleTime: Infinity`); if that is not cheap, show the deltas only in the Overview and not the header.
   - "Why this number?": a single collapsible `<details>` panel "How these numbers are calculated" with 4-6 short plain sentences (projection runs year by year; taxes; withdrawals order; heirs figure after estate/inheritance/heirs' tax; real vs nominal) with NO formulas and NO tax-code detail; link "Source and rules" to the existing Locations/Rules page if there is one, else omit the link.
2. **Plan summary** (RESULTS group, id `summary`, label "Plan summary", short "Summary"): a read-only, printable one-page summary of all inputs from the CURRENT scenario: household (names, ages, filing status), accounts table (name, type, owner, balance, bucket totals), income (wages/SS per person, claim ages), spending, health/cliffs, locations timeline, housing (mortgage, home, properties with sale/rental flags), assumptions (returns, inflation), estate/heirs; each section heading links to its input tab. Tables with right-aligned numbers and units in headers. Add print CSS (`@media print`: hide header, sidebar, buttons; black on white; page breaks avoid splitting tables). A "Print" button calls `window.print()`.
3. **Change since last version** (inside Plan summary at the top, collapsible, default open only when dirty): a list of changed fields versus the saved version, using the existing diff (`FieldChange`, the plans/versions diff API if present, else a client-side path diff of the two scenarios) rendered as "Field path: old -> new" with readable labels where a label map exists (`labels.ts`), else the path.
4. Do not change engine/API. Keep panels' keep-mounted logic consistent with `KEEP_MOUNTED`. No schema change.

## Baseline
Branch `cc/ui-overview` from main (8d30426). Expected green: pytest 919, vitest 178, lint/types clean. Nothing deleted or weakened; update existing tests only where the default landing page changed, keeping every behavioural assertion.

## Rules
- One task per commit, EXACT messages. Red first (failing test, see it fail, implement; never `git stash`). `make check` green before each commit; check its exit code, never pipe it. Python is `/opt/data/repos/RetirementPlanner/.venv/bin/python`; never create a venv, never pip/npm install.
- Do NOT push, deploy or restart anything. `npm run build` is fine. Put ALL new CSS where the cascade is right: base rules BEFORE any @media overrides (Phase 1 had a bug from appending base rules after media blocks).
- Out of scope: tab merging, RepeatingList/drawer, help tooltips registry, wizard, any engine/api change, olares/, version bumps.

## Steps
### O1 - Overview page
`web/src/OverviewPage.tsx` (+ test), tab registered, default landing, KPI cards, banner, chart, issues, "how calculated" panel. Tests: renders KPI numbers from a synthetic result; shortfall state shows the red banner text; "Details" link switches tab; default landing is Overview and a saved tab choice still wins; no extra projection call (count requests).
Commit: `feat(ui): Overview page as the default results view`
### O2 - delta vs saved version
Deltas on the Overview for unsaved edits. Tests: dirty vs clean; the deltas equal result differences; no extra calls beyond one saved-version run.
Commit: `feat(ui): overview shows the change versus the saved version`
### O3 - Plan summary
`web/src/PlanSummary.tsx` (+ test) with the sections, print CSS and Print button. Tests: key values appear (account balance, claim age, property flags), section links open the input tab.
Commit: `feat(ui): printable plan summary`
### O4 - change list + docs
Change list in the summary, README/BRIEF short note, full `make check`.
Commit: `feat(ui): list the changes since the saved version`

## Acceptance
1. Overview is the default landing with KPIs, banner, chart, issues, how-calculated panel. 2. Deltas for unsaved edits. 3. Plan summary page with print CSS and links. 4. Change list. 5. `make check` exit 0, counts at or above baseline. 6. `git diff --name-only 8d30426..HEAD` only under web/ and README/BRIEF (+TASK.md). 7. No push/deploy/restart/stash. 8. Final report: what each card uses as its data source, deviations, existing tests changed and why.
