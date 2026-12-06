# TASK: Part C — per-side law flags in strategy compare + cap pct as a Headroom field (plan tasks C1, C2, C3)

Follow the repo's CLAUDE.md. This is ONE approved plan section (three tasks, one commit each) — do ONLY these tasks.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete any saved plans or versions. Do not touch the live app or database in any way.**

## Why
Run C (PR #25, merged as de75056) could not change the engine or API. Two gaps remain:
1. `ComparePage` merges BOTH presets' law flags into one law applied to both sides of a strategy compare, so the `aca_250_csr` preset (cost sharing on) leaks cost sharing onto the other side. It shows a notice, which is honest but coarse.
2. The web gets the ACA cap percentage by regex-parsing the human-readable headroom label ("ACA cap: 250% FPL…"). If the wording changes, it breaks silently.

## Source of truth
`/opt/data/.hermes/plans/2026-12-06_135818-idaho-property-tax-and-after-tax-roth-heirs.md`, section "Part C" (tasks C1, C2, C3). Where this brief and the plan disagree, the plan wins except the deviations listed below.

## Baseline
Branch `cc/part-c-compare-law-cap-pct`, from main at 5eea253 (code de75056). Expected green: pytest 736, vitest 123, lint and type checks clean. Nothing may be deleted or weakened.

## Scope
**Out of scope — do not touch:**
- Idaho property tax (Part A), the after-tax / 415(c) / B4–B8 work (Part B), the app icon. Plan sections other than Part C.
- Chart/values/manifest files under `olares/`. Version bumps. Deploys.
- Any change to engine math. C2 only ADDS an output field.

## Grounded facts (verified 2026-12-06 on main; re-verify with grep before relying)
- `api/planner_api/strategies.py`: `CompareBody` at ~:75 (`extra="forbid"`, fields `scenario`, `a`, `b`); `compare_strategies` at ~:132 projects the SAME scenario twice, swapping only `strategy`.
- `LawScenario` in `engine/planner_engine/projection/models.py` ~:222: `aca_subsidy_cliff: bool | None`, `aca_cost_sharing: bool | None` (both default None).
- `web/src/api.ts` ~:1189 `compareStrategies(scenario, a, b)`; `Headroom` interface at ~:598.
- `web/src/ComparePage.tsx` ~:242–295, `CapStrategyCompare`: line ~260 `const law = { ...scenario.law, ...preset(pickA)?.law, ...preset(pickB)?.law }`, line ~261 the `costSharing` notice flag, line ~264 the call to `compareStrategies({ ...scenario, law }, ...)`, notice rendered at ~:293.
- `engine/planner_engine/cliffs/common.py:28` `class Headroom(Frozen)`; helper `headroom()` at :47. `engine/planner_engine/cliffs/year.py` ~:203–210 builds the `aca_target` headroom with label `f"ACA cap: {pct}% FPL" + buffer suffix`; `pct` is in hand there.
- `web/src/YearTable.tsx` ~:62–84 `capStanding` parses `/(\d+)% FPL/` from `h.label` (~:68) and falls back to "ACA cap". That regex is the ONLY consumer of the label wording. CliffChart and ThresholdLine display the label as-is and stay unchanged.
- `Headroom` is output-only, not scenario input, so NO schema version bump (schema 12 stays).
- Reuse existing test helpers/fixtures for synthetic scenarios (look at `tests/` for compare and aca_target tests). Unify, don't duplicate.

## Deviations from plan (explicit)
- None intended. If a file listed in the plan lives elsewhere, modify only what is needed; say so in the report.

## Rules
- One task per commit with the EXACT messages below. Red first: write the failing test, run it, watch it fail, then implement. New fields/params fail naturally against current code, so no revert and NEVER `git stash`.
- Run the full gate (`make check`) green before each commit.
- Do NOT push, do NOT deploy, do NOT restart any app, do NOT run npm install.

## Steps
### C1 — per-side law flags in compare
API: add `law_a: LawScenario | None = None` and `law_b: LawScenario | None = None` to `CompareBody` (additive; old payloads must still validate under `extra="forbid"`). In `compare_strategies`, per side: build `s = body.scenario.model_copy(update={"strategy": strategy})`; if that side's override exists, merge ONLY its non-None fields onto `s.law` (`s.law.model_copy(update={k: v for k, v in override.model_dump().items() if v is not None})`), then project. Document the None-merge semantics in the docstring: an override can turn flags ON, never switch a base flag OFF with `None`.
Web: `compareStrategies(scenario, a, b, lawA?, lawB?)` includes `law_a`/`law_b` in the payload only when given. `CapStrategyCompare` computes each side's law from its own preset (merge onto `scenario.law`), drops the both-sides merge and the `costSharing` notice.
Tests (synthetic only):
- RED first: compare with `law_b={"aca_cost_sharing": true}` and `law_a=None` → side B's medical patient-share differs from side A's; side A's summary equals the same-strategy no-law baseline.
- Golden: no `law_a`/`law_b` → results identical to today's endpoint output (backward compat).
- A `{"aca_cost_sharing": null}` override must NOT clobber a base flag that is true.
- Web: picking `aca_250_csr` on side B sends `law_b.aca_cost_sharing === true` and no `law_a`; the both-sides notice no longer renders. Update existing tests that asserted the old behavior only where they encoded the both-sides merge.
Commit: `feat: per-side law flags in strategy compare`

### C2 — cap percentage as a Headroom field
Engine: add `target_fpl_pct: int | None = None` as the LAST field of `Headroom` (additive); extend the `headroom()` helper with an optional `target_fpl_pct: int | None = None` kwarg (all existing callers unchanged); pass `pct` in the `aca_target` branch of `cliffs/year.py`. If output-shape pin tests exist, extend them additively — never weaken.
Web: `target_fpl_pct?: number | null` on the `Headroom` interface in `api.ts`; `capStanding` uses `h.target_fpl_pct` → text "`${pct}% cap`"; DELETE the label regex; keep the "ACA cap" fallback when the field is absent. Update the `capHeadroom` fixture to carry `target_fpl_pct: 250`; add a regression case: label wording changed but field present → still "250% cap".
Tests: engine — a cap-250 run's `aca_target` headroom has `target_fpl_pct == 250` and other headroom kinds have `None`; web — capStanding reads the field, not the label.
Commit: `feat: expose ACA cap pct as a Headroom field`

### C3 — docs + full validation
`BRIEF.md`/README: compare accepts per-side law overrides (`law_a`/`law_b`, None-merge semantics); `Headroom` carries `target_fpl_pct`. Full `make check` (expect pytest 736 + the new tests, vitest 123 + new/updated, lint and type clean). Do not pipe `make check` through `tail` — check its exit code.
Commit: `docs: compare per-side law + cap pct field`

## Acceptance
1. `law_b`-only override changes side B only; side A equals its no-law baseline (test).
2. Payload without `law_a`/`law_b` returns the same results as before (golden test).
3. A `None` field in an override never turns off a base flag (test).
4. The web sends per-side law from each preset; the both-sides notice is gone; tests updated.
5. `Headroom.target_fpl_pct` is 250 for a cap-250 run, `None` for other kinds; web reads it; the label regex is deleted; wording-change regression test passes.
6. `make check` exit code 0; pytest and vitest counts at or above baseline.
7. `git diff --name-only 5eea253..HEAD` shows only api/, engine/planner_engine/cliffs/, engine/planner_engine/projection (only if needed), tests/, web/src/, BRIEF.md/README. No olares/ files.
8. No live data touched; no push, deploy, restart or stash.
9. Finish with a short report: what changed, what you verified, what is left, and any deviation from this brief.
