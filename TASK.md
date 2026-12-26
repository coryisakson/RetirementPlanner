# TASK: AE-1 — calm the page shell, unify the two strategy bars (RetirementPlanner web UI)

You are working headless on branch `cc/ux-audit-ae1` (base: latest `main`). Record any assumption you had to make in the commit message or a note at the end of your summary — nobody will answer questions mid-run.

**Scope fence: `web/src` and `docs/` only.** Never touch `engine/`, `api/`, `rules/`, the `olares/` chart, workflows or CI. Do not `git push` (Hermes handles that). Do not deploy. Do not modify `TASK.md`.

## Background
The design re-evaluation after slices S1–S3 (Sally, UX Designer) verdict: the UI "reads as a competent generic admin dashboard"; the remaining hierarchy/polish gap is in the **page shell** and the metric tiles. This is slice AE-1 (shell + bars). AE-2 (metric tiles) comes later — do not do its work here.

## Items (in order, one commit each)
1. **Compact app wordmark.** The app H1 "Retirement & Tax Planner" renders ~40px bold with ~100px of vertical space above the plan title — the largest text on the page, carrying no plan information. While a plan is open, reduce it to a compact one-line wordmark (~1.1rem). Keep it prominent enough to brand the app; the plan title and header metrics must outrank it. Targets: `web/src/App.tsx`, `web/src/styles.css` (`.app h1` and surrounding rules).
2. **Server line to footer.** "Server: ok (engine 0.0.3)" floats at the top right of every page — developer noise. Move it to a page footer, and show it in the header only when the health state is NOT ok (e.g. degraded/unreachable), where it is actionable. Targets: `web/src/App.tsx`, `web/src/styles.css`.
3. **Unify the two strategy bars.** "Active strategy" (flat grey strip with a small "Change ▾" link) and "Budget and Market" (white card with heavy blue left rule, shadow, bold blue button text, 2-line wrapped summary) look like different components at the same level. Render both with ONE shared `.assumption-bar` style: same background, same 1px border, no shadow, one disclosure affordance (chevron button on the right), and a single-line summary with ellipsis + `title` attribute. This also fixes re-eval finding N2 (the Budget and Market summary wrapped to 2 lines ~60px tall at 1280 vs the ~40px Active strategy bar). Targets: `web/src/StrategyBar.tsx`, `web/src/BudgetMarketBar.tsx`, `web/src/ProjectionPage.tsx`, `web/src/styles.css`.
4. **Tab-name H2.** The generic "Strategy and results" H2 is the first heading on every tab and adds no information. Replace it with the active tab's name (e.g. "Overview", "Compare", "Monte Carlo"). Target: `web/src/ProjectionPage.tsx`.
5. **Overview accent calm-down.** On Overview, Start-here's blue-accent card + grey strip + blue-accent card give three competing accents before the first number. The unified bar style from item 3 should calm this automatically; do NOT redesign the Start-here card itself beyond that.

## Constraints
- Reuse the tokens AE-3 added (`--control-h`, `--control-radius`, `--color-action`, `--color-link`, `--font-xs/sm/md/lg`, `--shadow-1`). Do not introduce new one-off hex colors. Gate: `grep -c "#[0-9a-fA-F]\{6\}" web/src/styles.css` must stay **below 50** (currently 43).
- Base CSS rules come BEFORE `@media` overrides.
- If user-visible copy changes, update `docs/USER_GUIDE.md` to match.

## Gates (all must pass before you finish)
- `make check` exit 0 (pytest, vitest, build). Read the exit code via `echo EXIT=$?`; never pipe it through tail/head.
- At 1280×800 and 780px: the first tab heading sits ≤ 300px from the top of the plan content (Hermes will verify in a browser; you may assert via component tests).
- Both bars render at the same height (±2px) collapsed; summary single-line with ellipsis + `title`.
- `PlanTabs.test.tsx` and `Sidebar.test.tsx` pass; update and add tests for the new H2 text and the unified bars (mirror the assertion style already in the repo; never weaken an existing assertion to make a change pass).
- Hex-count gate above.

## Commit style
One commit per item, messages like `feat(web): compact app wordmark while a plan is open (AE-1)`. Keep the tree clean at the end (`git status --short` empty).