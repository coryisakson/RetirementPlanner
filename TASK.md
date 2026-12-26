# TASK: UX audit AE-3 (+ N1, F3 residual) — first-run craft pass, design tokens, two small nits

Follow the repo's CLAUDE.md. This is a MULTI-TASK run from an approved plan — do ONLY the tasks
listed below, in order, one task per commit.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or
screenshot live plan data or database contents. Do not touch the live app or database.**

**Scope fence: `web/src` and `docs/` only. Never touch `engine/`, `api/`, `rules/`, the `olares/`
chart, workflows, or CI files.**

**Context:** the UX audit slices S1–S3 merged as PR #71. This run implements the auditor's
recommended next slice (AE-3) plus two small nits she flagged (N1, F3 residual). You are running
HEADLESS (no human present): record every judgment call in an Assumptions note in your final report.

**Iteration cap:** if a task cannot be completed without visual regressions you cannot verify
(jsdom does no layout), do the safest partial version, mark the rest UNVERIFIED in your report,
and stop — do not loop on fixes endlessly.

## Task 1 — AE-3: first-run craft pass + design tokens

**Target:** `web/src/styles.css` (`:root`, `button:disabled`, bare `a`, `.wizard-steps`, control
heights), `web/src/Wizard.tsx` (step list markup), related tests.

**Fixes (from the audit's AE-3 slice):**
1. **Wizard stepper** currently renders run-together ("1. About you2. Accounts3. …") — the most
   visible craft flaw on the first-run path (audit F11/S4/N7). Render it as a proper numbered
   list: `list-style: none`, real gaps between steps (flex or `::before` counters), and a visited
   state for completed steps. Steps must be individually readable.
2. **Disabled buttons** use ~60% opacity → ~2.4:1 contrast (audit F10/A3/S5). Give disabled
   buttons explicit colors (muted bg + muted text) that pass 4.5:1 for the label.
3. **Design tokens:** define in `:root`: `--color-action`, `--color-link`, `--font-xs/sm/md/lg`,
   `--shadow-1`. Collapse the three distinct blues to one action color; style bare `<a>` with the
   link color; replace hard-coded hex values with tokens where the token maps 1:1.
   **Verification target:** `grep -c "#[0-9a-fA-F]\{6\}" web/src/styles.css` falls below 50
   (baseline 88). If reaching <50 would force visual changes beyond the intended blue collapse,
   consolidate the most-used colors instead and report the honest count — do not force it.
4. **Control consistency:** one control height and radius shared by `button`, `select` and `input`
   (native grey selects currently sit beside custom cards).

**Constraints:** preserve all existing rendered behavior except the intended changes (blue
collapse, disabled colors, stepper layout, control sizing). Document every intentional color or
size change in your report. Do not restructure components — CSS + minimal markup only.

**Tests:** update/add vitest assertions for the stepper structure (separated step labels, visited
state) and disabled-button styling; keep `make check` green. CSS-rule tests must assert computed
class structure, not snapshots.

**Commit:** `feat(web): first-run craft pass — wizard stepper, disabled states, design tokens`

## Task 2 — N1: no ~240px content jump when the first edit happens

**Target:** `web/src/ProjectionPage.tsx` (Start-here gate, ~line 947: `!inputsShown && tab === "overview" && !dirty`), `web/src/StartHere.tsx`, `web/src/styles.css`.

**Problem:** the Start-here card unmounts the moment the plan becomes dirty, shifting content
under the cursor by ~240px (audit N1, medium).

**Fix:** choose the smallest diff that removes the jump — either (a) collapse the card to a slim
dismissible summary row instead of unmounting it (height transition), or (b) keep it mounted while
editing and hide it on navigation instead. Document which you chose and why. Do not change the
F13 semantics (card must not remain after the user navigates away or dismisses it).

**Tests:** a component test asserting the chosen behavior (no unmount-on-dirty, or the collapse
state). `make check` green.

**Commit:** `fix(web): Start-here collapses instead of vanishing on first edit (audit N1)`

## Task 3 — F3 residual: wizard intro copy mentions spending

**Target:** `web/src/Wizard.tsx` intro copy, `docs/USER_GUIDE.md`, `web/src/Wizard.test.tsx`.

**Problem:** the blank draft's spending also starts from sample values (`wizardDraft.ts:22` clones
the sample scenario's spending, $105k/yr), but the intro copy lists only "Returns, inflation and
your personal details". Update the copy to include spending, e.g. "Returns, inflation, spending and
your personal details start from sample values to replace; accounts and spouse start empty."
Keep it truthful and concise. `docs/USER_GUIDE.md` must match. Update the copy tests.

**Commit:** `fix(web): wizard intro mentions spending sample values (audit F3 residual)`

## Done criteria

- `make check` exit 0 (ruff, pytest, vitest).
- One commit per task on this branch; clean working tree at the end (`git status`).
- Final report: per task — what changed, deviations from this brief, and everything UNVERIFIED
  (pixel goals, hover/focus, contrast ratios are for the Hermes browser pass; jsdom does no
  layout). Print the hex count from Task 1's verification target.
- Do not bump versions, do not deploy, do not push, do not touch `olares/`.