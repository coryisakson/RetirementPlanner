# TASK: First-run / getting-started UX (plan Parts 1–4)

**Privacy banner:** sample/synthetic data only. Never read, print, commit or screenshot live
plan figures. The sample household (MFJ couple, McCall, Idaho) is the only data used visually.

Follow the repo's CLAUDE.md. The full spec — component code, test code, exact copy, design
decisions — is in `/opt/data/.hermes/plans/2026-12-25_141628-first-run-ux.md`. **Read that file
first and follow it.** Line numbers may have drifted. This file is the scope summary.

## Do ONLY Parts 1–4 of the plan. Out of scope:

- The guided tour overlay (deferred to phase 2).
- Anything under `engine/` or `api/` — UI/docs only. If the diff touches them, stop and report.
- Auto-running the projection on first open (the Start-here card prompts the run instead).
- Do NOT push, open a PR, merge, deploy, restart anything, or start dev servers. Hermes runs
  the headless-browser verification afterwards and handles push/PR/merge.
- Do NOT `npm install` (`web/node_modules` exists), create a venv, or pip install.

## Environment

- Python: `.venv/bin/python -m pytest <paths>`; gate: `make check` (read the real exit status;
  never pipe through tail/head). Web tests: `cd web && npx vitest run <file>`.
- Prettier: `cd web && npx prettier --write <changed files>`. Format failures on files you did
  not touch go in their own `style:` commit.
- Test-first: write the failing tests from the plan, watch them fail, then implement.

## Part 1 — Rich empty state (PlansPage)

- New `web/src/EmptyState.tsx` + `web/src/EmptyState.test.tsx`. The plan's Task 1.1/1.2 has the
  full component code and tests — copy them, adapting to the existing test style in the repo.
- Wire into `web/src/PlansPage.tsx`: when the plan list is **confirmed empty**, render
  EmptyState in place of the actions row and the old "No plans yet…" line. Keep the existing
  mutations working: create-from-sample without a name, guided → `#/new`, import via the hidden
  file input (EmptyState's `onImport` clicks it). The actions row stays unchanged once plans
  exist or while loading.
- Add `.empty-state` styles beside the existing plans styles: max-width ~60ch, button row gap,
  details spacing, consistent with the existing muted/secondary classes. Base CSS before any
  `@media` blocks.
- One commit: `feat(web): rich first-run empty state on the plans page`.

## Part 2 — "Start here" card (ProjectionPage)

- New `web/src/StartHere.tsx` + `web/src/StartHere.test.tsx` (plan Task 2.1/2.2: props
  `{planId, hasVersions, onRun, onOpenTab}`, 3 steps, dismiss button, localStorage key
  `rp.startHere.dismissed.<planId>`).
- Show only when the plan has **no saved versions** AND the user has not dismissed it. Mount
  under the overview header, before the strategy bar.
- `onRun` → the page's existing run mutation (ProjectionPage.tsx, `run` around line 456); while
  pending, reuse the existing Calculating chip semantics — no second spinner.
- `onOpenTab` → reuse the page's existing tab-switch mechanism. If none is cleanly reachable,
  make step 2 plain guidance text and SAY SO in the report. Do not invent a new nav API.
- If the card mentions shortfall wording, reuse `web/src/shortfall.ts` semantics; do not
  re-implement.
- One commit: `feat(web): start-here card on a plan's first open`.

## Part 3 — Wizard expectations line

- One subtitle under the wizard title in `web/src/Wizard.tsx`, exact text in plan Task 3.2:
  about 5 minutes, filled with a sample household so every field is valid, edit anything later,
  nothing saved until you finish.
- No structural changes to the 6 steps; no new required-field markers.
- A test pins the subtitle text (plan Task 3.1).
- One commit: `feat(web): wizard expectations line (time, sample values, editable later)`.

## Part 4 — Docs: First 5 minutes

- `docs/USER_GUIDE.md`: new `## First 5 minutes` section at the very top (before **Pages.**),
  the five beats exactly as in plan Task 4.1 (create → run → read headline → make it yours →
  next steps with links to existing guide sections). Reference the existing intro for the
  estimator framing; do not repeat disclaimers.
- `README.md`: ONE pointer line, keep the README short:
  `New to the app? Read the [First 5 minutes](docs/USER_GUIDE.md#first-5-minutes) guide.`
  Place it after the install routes table or near the Quick start section — wherever it reads
  naturally. **Do NOT touch README §1 (Docker):** it was just rewritten on main (honest steps +
  a docker-run one-liner, PR #69). Keep `tests/test_docs_links.py` green.
- One commit: `docs: first-5-minutes guide and README pointer`.

## Acceptance (all must hold)

1. `make check` exit 0 (pytest + vitest + ruff + mypy + tsc). Report the counts.
2. New tests exist and pass: EmptyState, StartHere, wizard subtitle, docs links.
3. `git diff --name-only main..HEAD` contains ONLY: `web/src/EmptyState*`, `web/src/StartHere*`,
   `web/src/PlansPage*`, `web/src/ProjectionPage*`, `web/src/Wizard*`, a stylesheet,
   `docs/USER_GUIDE.md`, `README.md` — nothing under `engine/` or `api/`. Any extra file must be
   justified in the report.
4. Case-collision gate green (`tests/test_no_case_collisions.py`): the new component names must
   not collide case-insensitively (with extensions stripped) with existing modules in `web/src`.
5. Before finishing, restore TASK.md to main's version: `git checkout main -- TASK.md` and
   commit it as `chore: restore TASK.md` — sibling PRs must not carry this brief.

## Report

Short: files changed per part, test counts, any deviation from the plan (especially the Part 2
onOpenTab decision), and anything you could NOT verify (no browser checks — Hermes does those).