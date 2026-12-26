# TASK: S9 + S10 — design note and state coverage (RetirementPlanner web UI)

Branch `cc/ux-audit-s9-s10`. Headless run; record assumptions in commit messages.
Scope fence: `web/src` and `docs/` only. No push, no deploy. Synthetic data only.
S9: new docs/DESIGN_NOTES.md documenting what styles.css actually does (type scale, semantic colour tokens, button rule, breakpoints). Add missing semantic tokens only where they replace existing literals with identical values (no visual change). Link it from the docs index; keep tests/test_docs_links.py green.
S10: in MonteCarloPanel.tsx, OptimizerPanel.tsx, ProjectionStatus.tsx check the running, error and result states: add a unit test for each state not already tested; add aria-live="polite" where a status is not announced; make sure nothing is re-announced on every keystroke. Skip screenshots. List any defect you find but do not fix in the report.
Gates: `make check` exit 0 (never pipe through tail/head); never weaken assertions; base CSS before @media.
One commit per slice. Clean tree. Short report.
