# TASK: job-panel defects and phone layout (RetirementPlanner web)

Branch `cc/ux-mobile-jobs`. Headless; record assumptions in commit messages. Scope: `web/src` and `docs/` only. No push/deploy. Synthetic data only.
## A. Job panels (MonteCarloPanel.tsx, OptimizerPanel.tsx) — write a failing test first for each; if it cannot be reproduced, say so and change nothing.
1. CONFIRMED by reading code: a finished optimizer job belongs to job.version. If saved.version differs (user saved since), "Apply to plan" saves a new version built from the OLD version (api/planner_api apply_optimizer_job), dropping the newer saved changes. Show a clear note and require an explicit confirmation before applying (window.confirm is used elsewhere). Also show a "these results are for version N; you are on version M" note on both panels, running and done.
2. Suspected: start error persisting over a later job failure (react-query mutate() resets error, so probably not real).
3. Suspected: a poll/refetch error showing beside stale done results (done jobs need no refetch).
## B. Phone, 390x844 and 375 (measured in a real browser)
1. Plan header (OverviewHeader.tsx, styles.css): `.ov-end` extends to x=511 on a 390px screen, so the status chip and part of "2 issues" are off screen; metric labels are squeezed into 72px and overlap/truncate; check that "Funded through" is visible. Everything shown must fit: wrap to two rows if needed, keep the metric values labelled. Account for any fixed header height the content offsets by.
2. Plans table: row actions start at x=475 (off screen). At <=640px lay each plan row out as a stacked card (or otherwise) so Open and More are visible without horizontal scrolling; keep table semantics/accessible names.
3. Tap targets: at <=640px make standalone link buttons (All plans, nav links, wizard step buttons, "How this works", "Source", "Details", "Why?", "Show math") at least 32px tall; radios get a larger label hit area. Do not inflate inline links inside sentences.
4. Inputs/selects 16px font at <=640px (15.2px and 13.3px cause iOS zoom).
Data tables already scroll inside .table-wrap: leave them.
Gates: `make check` exit 0 (never pipe through tail/head); never weaken assertions; base CSS before @media, phone rules after base rules; no new hex colours. One commit per item. Clean tree. Short report.
