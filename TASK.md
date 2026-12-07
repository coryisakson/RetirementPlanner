# TASK: "Never claim Social Security" switch (plan tasks F1, F2, F3)

Follow the repo's CLAUDE.md. ONE approved feature (three tasks, one commit each). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete saved plans or versions. Do not touch the live app or database. Invented figures only.**

## Why
Cory wants to model retirement without Social Security, because its future is not guaranteed. He wants a switch that says "never claim", so a plan runs as if no Social Security benefit is ever paid, while the PIA and claim ages he entered stay saved (so he can switch it back on). Today the only way is to delete the Social Security entries or set the PIA to 0, which loses his inputs.

## Design (decided)
- ONE plan-level flag: `Scenario.never_claim_social_security: bool = False`. When true, NO Social Security benefit of any kind is paid to anyone in any year: own retired-worker benefits, spousal benefits, and survivor benefits (a survivor benefit derives from the deceased's record, so it is zero too). Entered PIAs / claim ages / current benefits are kept untouched in the scenario, they are just ignored.
- Everything downstream follows from zero benefits and must not break: taxable-Social-Security math, Medicare/IRMAA MAGI, ACA/cliff headroom, the year table, `ss_start`/`social_security_start`.
- Claiming-age search must not run or mislead when the flag is on (see F2).
- No haircut/percentage option in this task (out of scope; a possible follow-up).

## Baseline
Branch `cc/never-claim-ss` from main (chart 0.0.21, 5926c0e). Expected green: pytest 793, vitest 138, lint/types clean. Nothing deleted or weakened.

## Scope
**Out of scope:** benefit haircut percentage, anything not listed, `olares/`, version bumps, deploys, other tabs' UI. No change to results for scenarios where the flag is false (prove with a dual-run).

## Grounded facts (verify by reading; do not trust blindly)
- `engine/planner_engine/projection/models.py`: `SocialSecurityPlan` (~:38: `pia_monthly`, `claim_age_years`, `claim_age_months`, `current_monthly_benefit`), `PersonPlan.social_security` (~:70), `Scenario` fields.
- `engine/planner_engine/projection/run.py` ~:1034-1095: per owner `benefit_for_year(... pia_monthly=plan.pia_monthly ...)` when `p.social_security is not None`; `survivor_benefit_for_year` uses the DECEASED person's `social_security`; `ss_start[owner]` set when `ss` is nonzero (~:1088); `social_security_benefits=ss` goes into the person-year (~:1138). The cleanest choke point is to treat every person's `social_security` as None when the flag is set (one place), rather than patching each consumer; verify with `grep -rn "social_security" engine/ api/ web/src` that no other consumer reads `person.social_security` directly (recommend/candidates, levers, optimize).
- Claiming-age features: `engine/planner_engine/recommend/levers.py`, `recommend/candidates.py`, `optimize/models.py` (`optimize_claiming`, `claim_ages`), `optimize/roth.py`. With the flag on these claim-age options must be NOT APPLICABLE (skipped with an explicit reason, in the style the repo already uses for "n/a" candidates), never silently evaluated against benefits that are not paid.
- Web: `web/src/ScenarioForm.tsx` ~:182-240 per-person wages and Social Security fields; INPUT_TABS ~:992 "Income and Social Security" tab; API types in `web/src/api.ts`.
- `api/planner_api/scenario_schema.py`: SCHEMA_VERSION 14. READ its module docstring and follow the repo's rule for additive Scenario fields with defaults (bump + migration setting the default). State the decision in the report.
- Reuse existing synthetic fixtures/builders in `tests/` for a Social Security scenario (couple, with PIAs). Unify, don't duplicate.

## Rules
- One task per commit, EXACT messages below. Red first: write the failing test, run it, see it fail, then implement (new fields fail naturally; never `git stash`). `make check` green before each commit; check its exit code, never pipe it.
- Do NOT push, deploy or restart anything; no `npm install`.

## Steps
### F1 — model, schema, engine
Add `never_claim_social_security: bool = False` to `Scenario`; bump SCHEMA_VERSION to 15 with `_v14_to_v15` (`setdefault(..., False)`), per the module docstring. Engine: when set, no benefits for anyone, including survivor benefits; add a visible trace entry once per year (or once per projection, following repo style) saying Social Security is switched off by the plan setting; keep the entered inputs untouched.
Tests (synthetic): couple with PIAs: flag true gives social_security_benefits == 0 every year for both people and zero survivor benefit after a death; flag false results identical to today; taxable SS and `social_security_start` follow (None); lifetime federal tax differs sensibly (flag on => no SS income); migration from a v14 dict; the entered PIA is still in the scenario after a run.
Commit: `feat: never_claim_social_security plan setting`

### F2 — claiming-age features are not applicable
With the flag on: the recommendation candidates/levers for claim age report "not applicable: Social Security is switched off" (use the repo's existing n/a mechanism), and `optimize_claiming` is ignored with a reason (surface it in the result notes) rather than running a pointless search. Tests for both, and a test that flag off behaves as before.
Commit: `feat: skip claiming-age search when Social Security is switched off`

### F3 — UI + docs + validation
`web/src/ScenarioForm.tsx` (Income and Social Security tab): a plan-level checkbox "Never claim Social Security (model retirement without it)" with help text: "No Social Security is paid to anyone, including spouse and survivor benefits. Your PIA and claim ages stay saved; untick to use them again." While ticked, the per-person PIA/claim-age fields stay visible but disabled with a muted note. Add `never_claim_social_security?: boolean` to the `Scenario` type in `api.ts`. Component tests: checkbox round-trips; fields disabled when ticked and enabled when unticked. Update README/BRIEF (one paragraph; mention the haircut idea as not built). Full `make check`.
Commit: `feat: never-claim Social Security switch in the plan form`

## Dual-run proof (required)
`git worktree add` the base commit (5926c0e) into scratch (never stash). Run the same synthetic couple-with-PIAs scenario (flag absent/false) on base and branch from separate trees; compare the full result dump hash and byte length. Report the method and result; remove the worktree.

## Acceptance
1. Flag on: zero benefits for both people and for survivors in every year; inputs preserved.
2. Flag off: identical dump to base.
3. Claiming-age candidates/optimizer report n/a when on.
4. Schema 15 migration works.
5. UI checkbox round-trips and disables the per-person fields.
6. `make check` exit 0, counts above baseline.
7. `git diff --name-only 5926c0e..HEAD` shows only engine projection/recommend/optimize, api scenario_schema, web ScenarioForm/api/tests, tests/, README/BRIEF (+ TASK.md). No olares/ files.
8. No live data touched; no push, deploy, restart or stash.
9. Final report: what changed, verified, left, deviations.
