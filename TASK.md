# TASK: S8 — Plans page polish (RetirementPlanner web UI)

Branch `cc/ux-audit-s8`. Headless run; record assumptions in commit messages.
Scope fence: `web/src` and `docs/` only. Never touch engine/, api/, rules/, olares/, workflows or CI. Do not push or deploy.
Synthetic data only.

## Items (verify each against the code first; report anything already fixed or wrong instead of forcing it)
1. "New plan (guided)" is the primary button in both the empty and non-empty states; "New plan from sample" and Import are secondary.
2. Per plan row: keep the plan open action visible; move Rename, Archive, Duplicate and Export into a per-row `<details>` labelled "More". Delete stays confirmed (keep confirmDelete; it may live in More). The menu must be keyboard usable, not clipped by the table, and close after an action. Errors stay visible with role=alert.
3. Chat toggle (ChatAutosaveToggle / ChatNotice): hide it, or explain it in one plain line, unless Claude is connected. Check what the API actually reports; do not invent a status. If there is no way to know, explain rather than hide.
4. Bare `<a>` links use the app link colour (may already be done).
(The server health line is already footer-only: leave it.)

## Gates
- Row actions fit one line at 778px; no horizontal overflow at 778 and 1280.
- Update PlansPage.test.tsx / EmptyState.test.tsx for the new structure; never weaken an assertion.
- Update docs/USER_GUIDE.md where button locations or labels change.
- No new hex colours; base CSS before @media.
- `make check` exit 0 (do not pipe through tail/head).
One commit per item. Clean tree at the end. Short report: changed, skipped and why.
