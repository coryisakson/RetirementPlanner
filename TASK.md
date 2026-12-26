# TASK: AE-2 — metric-tile hierarchy and in-body dedupe (RetirementPlanner web UI)

Drafted 2026-12-26 from Sally's re-evaluation (slice AE-2). NOT YET STARTED — use only after AE-1 is merged. Work headless on branch `cc/ux-audit-ae2` (base: latest `main`). Record assumptions in commit messages; nobody answers questions mid-run.

**Scope fence: `web/src` and `docs/` only.** Never touch `engine/`, `api/`, `rules/`, the `olares/` chart, workflows or CI. Do not `git push`. Do not deploy. Do not modify `TASK.md`.

## Background
Sally's re-evaluation verdict: the UI "reads as a competent generic admin dashboard"; after AE-1 calms the shell, the remaining gap is the metric tiles. Evidence: on Projection, 15 same-size tiles place "Strategy score", "Roth conversions" and "Years over the ACA cliff" at the same weight as "Net to heirs"; tile text wraps unevenly ("$574 (lost ACA subsidy $574, IRMAA $0)" is four lines in a 188px tile); the same figure appears three times in the Projection body ("After-tax ending balance $766,515", "Ending balance (2065) $766,515", "Net to heirs (after all tax) $766,515"); Overview shows identical "Net to heirs" and "Ending balance" tiles. F2 was only deduped at the header surface.

## Items (one commit each)
1. **Locate the tile components** first: `grep -n "Ending balance (" web/src/*.tsx` — expect `web/src/ProjectionPage.tsx` and/or an `OverviewTiles` / `SummaryTiles` component. Confirm before editing.
2. **Hero row.** Promote Net to heirs, Lifetime federal tax and the funded verdict to a "hero" row with larger numerals (~2rem), visually distinct from the detail tiles.
3. **Group the rest.** Put the remaining tiles under small subheads (e.g. "Tax", "Cliffs", "Timing") with a quieter tile style. Choose subheads that fit the tiles that actually exist on each surface; document the grouping in the commit message.
4. **In-body dedupe.** Show After-tax ending balance, Ending balance and Net to heirs only when they differ, using the SAME equality rule as the header (see `OverviewHeader.test.tsx:158-173`); otherwise show one tile labelled "(= ending balance)". Apply on both Overview and Projection.
5. **Long values.** Give values like "$574 (lost ACA subsidy $574, IRMAA $0)" a primary value plus a secondary muted line, so tiles stop wrapping to four lines.

## Constraints
- Reuse AE-3 tokens (`--font-xs/sm/md/lg`, `--color-action`, `--color-link`, `--shadow-1`, `--control-h`, `--control-radius`). No new one-off hex colors. Gate: `grep -c "#[0-9a-fA-F]\{6\}" web/src/styles.css` stays **below 50**.
- Base CSS rules BEFORE `@media` overrides.
- If user-visible copy changes, update `docs/USER_GUIDE.md`.

## Gates (all must pass)
- `make check` exit 0 (`echo EXIT=$?`; never pipe through tail/head).
- At 1280×800, Projection shows ≤ 3 hero tiles plus grouped details.
- No two tiles show the same figure unless labelled as equal.
- A unit test mirrors `OverviewHeader.test.tsx:158` for the new equality rule.
- `PlanTabs.test.tsx` and the tile tests pass; never weaken an existing assertion to make a change pass.
- Hex-count gate above.

## Commit style
One commit per item, `feat(web):` / `fix(web):` prefixes. Clean tree at the end.