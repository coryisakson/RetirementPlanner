# TASK: S6 — Rail clarity and nested scroll (RetirementPlanner web UI)

Branch `cc/ux-audit-s6`. Headless run; record assumptions in commit messages.
Scope fence: `web/src` and `docs/` only. No push, no deploy. Synthetic data only.
Audit targets: web/src/Sidebar.tsx, web/src/styles.css. Verify each item against the code first; skip and report anything already fixed.
1. A fresh profile (empty localStorage) shows labelled navigation (add a test if missing).
2. In icon-rail mode show a visible label flyout on hover AND keyboard focus instead of relying on `title`. It must not be clipped by the nav's scroll container and must keep the accessible name.
3. The active tab name is the content H2 (likely already done).
4. Nav scrollbar only appears when the list overflows.
5. The sidebar collapse toggle appears to do nothing at <=900px: check; fix or hide it there.
Gates: `make check` exit 0 (never pipe through tail/head); base CSS before @media; no new hex colours; never weaken assertions; update docs/USER_GUIDE.md if behaviour changes.
One commit per item. Clean tree. Short report.
