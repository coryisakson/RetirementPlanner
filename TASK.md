# TASK — UX audit slices S1–S3 (tab content leads, header metrics, truthful wizard copy)

## Privacy banner
UI and docs changes only. NEVER touch `engine/`, `api/`, `rules/`, the chart, or workflows. Any manual check uses synthetic/sample data only — never read, copy or print live plan figures. Do NOT push, do NOT deploy, do NOT restart or start any long-running server on fixed ports (Hermes does the browser verification afterwards). Commit your work in logical commits on this branch; the wrapper must not push.

## Why
A BMAD ux-audit of this app (2026-12-25) scored plan-page chrome as Friction: every plan tab opens beneath ~470px of persistent chrome (Start-here card + two strategy bars), the header shows two metrics with the same number, and the wizard intro copy contradicts its own blank-draft screens. This task implements the audit's three high-priority remediation slices exactly. The audit's finding ids (F1, F2, F3, F8, F9, F13, R1, R5) are cited below; the audit document is not in the repo, so this brief is self-contained.

## Base commit
`d5dbbb1` (main). Your PR diff must be measured against it.

## Scope — exactly three slices

### S1 — Let the tab content lead (audit F1, F8, R5, F13)
Files: `web/src/ProjectionPage.tsx` (the Start-here + strategy-bars stack, around lines 946–970), `web/src/StartHere.tsx`, `web/src/StrategyBar.tsx`, `web/src/BudgetMarketBar.tsx`, `web/src/styles.css` (around 563–592).

1. Start-here card: render it on the **Overview tab only** (today it renders on every tab). Keep the existing hide rules intact (per-plan localStorage dismissal; hidden once `plan.versions.length > 1`). Additionally stop showing it once the user has edited anything (audit F13): reuse the cheapest EXISTING "user has edits" signal the page already tracks (e.g. an unsaved draft / draft-change state). Do not invent new storage; if no suitable signal exists, keep dismiss+version rules and say so in your report.
2. The "Active strategy" bar and the "Budget and Market" bar: collapse each to a single summary row by default. Expansion state remembered with the existing `useStoredFlag` hook. The collapsed row must still convey the active strategy name and budget/market status at a glance; when expanded, every existing control must work exactly as before.
3. Keep the card's 60ch cap consistent with the bars' width logic so the right edge is not ragged (audit R5) — pick one width rule for the stack.

Goal (Hermes measures this in a real browser afterwards): at 1280×800 the first content heading of the Projection, Comparison, Recommendations and Monte Carlo tabs starts within ~400px of the top of the page content area.

Tests: component tests asserting (a) Start-here is absent on non-Overview tabs and present on Overview under the existing rules, (b) bars default collapsed and persist expansion via `useStoredFlag`. Update `web/src/StartHere.test.tsx` and any ProjectionPage tests that pin the old always-on behavior.

### S2 — Fix the header metrics (audit F2, F9, R1)
Files: `web/src/OverviewHeader.tsx`, `web/src/OverviewHeader.test.tsx`, `web/src/styles.css` (around 1385–1400, 1708–1750, 1975–2000; also the fixed metric-slot widths around 1318–1333).

1. Dedupe: show "Ending balance" ONLY when its value differs from "Net to heirs (nominal)". When equal, omit the metric entirely (do not render a "same" placeholder). Unit-test both directions (equal → one metric rendered; different → both).
2. Narrow-width hide order: at the ≤980px breakpoint the hidden metric must be chosen duplicates-first, lifetime-tax-last (today lifetime tax hides first while the duplicate stays).
3. Sizes: `.ov-label` from 0.68rem to ≥0.75rem; the cached chip from 0.58rem to ≥0.7rem. Widen or relax the fixed metric slots so no label clips at 778px viewport width (Hermes re-measures; keep the dark sticky band look).
4. "Funded through <year>": give it a visible or `aria-describedby` explanation derived from what the code actually computes — read the calculation first and describe it neutrally (e.g. if it is the last year the plan stays fully funded, say that; do not invent financial claims).
5. "N issues" chip: make it self-explanatory in visible text or accessible name (e.g. "2 issues to review"); keep the existing click behavior. Today it relies on a `title` attribute only (around lines 105–108).
6. Every header metric must have an accessible name (visible label or `aria-label`).

### S3 — Make wizard copy truthful (audit F3)
Files: `web/src/Wizard.tsx` (around 346–352 intro copy; 286–295 and 326–330 draft handling), `web/src/wizardDraft.ts` (around 9–27 `blankDraft`), `web/src/Wizard.test.tsx`, `docs/USER_GUIDE.md` (first-5-minutes section).

1. Reword the intro to match reality: "About 5 minutes. Your answers stay in this browser until you finish; then the plan is saved on your server. Returns and inflation start from sample assumptions; household and accounts start empty." (`blankDraft` clears accounts, spouse and properties; returns/inflation keep sample defaults — verify against the code and keep the copy honest.)
2. `blankDraft` scenario name: never "Sample: MFJ, one still working" for a fresh blank draft. Use "My plan" — unless you verify the API accepts a blank name and blanking is cleaner (check `POST /api/plans` name handling by reading `api/` code read-only; if unsure, "My plan").
3. Restored-draft notice: when the wizard opens and finds a stored browser draft, show "Continuing your unfinished plan" with a "Start over" control that clears the draft and resets to a fresh blank draft. Today the draft silently restores and only Cancel clears it.
4. `docs/USER_GUIDE.md` first-5-minutes wording must match the new copy (answers stay in the browser until finish; sample assumptions for returns/inflation; household/accounts start empty).
5. Tests in `Wizard.test.tsx`: assert the new intro text, a blank-draft name that is not "Sample:…", and that Start over clears the stored draft and resets the fields.

## Out of scope (do NOT do — separate PRs)
- Audit slices S4–S10: wizard step-list CSS repair, disabled/small-text contrast, rail clarity + nested scroll, help-button target size, plans-page polish, DESIGN notes/token consolidation, extra state evidence.
- Any visual redesign beyond these slices; keep the existing look and feel.
- No changes outside `web/src/` and `docs/USER_GUIDE.md` (plus tests inside `web/src`).

## Environment
- Repo venv: `/opt/data/repos/RetirementPlanner/.venv/bin/python` (editable install of this checkout). Gate command: `make check` — it runs ruff, mypy, pytest, `lint-web` (prettier --check), `tsc -b`, vitest and the web build. Never create a venv, never pip install, never `npm install` in the repo.
- Run prettier on every web file you edit (`npx prettier --write <files>`) BEFORE the final `make check` — `lint-web` fails on formatting alone.
- Read the real exit code of `make check`; never judge by a success string mid-log (it stops at the first failing step but earlier steps may have printed "All checks passed").
- No Docker daemon on this host; CI image builds are not part of this task.
- Do not start dev servers. Component/unit tests only; Hermes verifies in a real browser afterwards.

## Acceptance criteria
1. `make check` exits 0. Report the pytest count and vitest count (passed/files).
2. Start-here renders on Overview only; existing dismiss/version rules intact; tests cover it.
3. Strategy bars collapsed by default to a summary row; expansion persisted with `useStoredFlag`; expanded controls unchanged.
4. Header: Ending balance hidden when equal to Net to heirs (both directions unit-tested); labels ≥0.75rem (chip ≥0.7rem); narrow-width order duplicates-first; "N issues" and "Funded through" self-explanatory; all metrics have accessible names.
5. Wizard: new truthful intro; blank draft named "My plan" (or verified-blank); restored-draft notice with working Start over; USER_GUIDE matches; tests cover all three.
6. `git diff --name-only d5dbbb1..HEAD` lists only files under `web/src/` and `docs/USER_GUIDE.md` (and this TASK.md).
7. One commit per slice (S1, S2, S3) plus any test-only commits, with logical messages.

## Report
Finish with a short report: what changed per slice, test counts, anything you could not verify, and every place where the audit's suggested fix did not match the code reality (say so plainly — do not force the audit's wording).