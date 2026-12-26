# TASK: phone layout, result summaries, job/load states, axe items

Branch `cc/ux-phone-summary`. Headless; record assumptions in commit messages. Scope: `web/src` and `docs/` only (no engine/api/rules/olares). No push/deploy. Synthetic data only. Product is a retirement ESTIMATOR: descriptive wording, never "you should" or recommendation language. Verify every claim below against code; skip and report what is wrong.
## Axe items
a. .helptip-btn: visible size >=24px (1.5rem), keep circle (global button min-height must stay reset).
b. Horizontally scrollable .table-wrap must be keyboard focusable with an accessible name.
c. heading-order: h4 in Locations and Estate panels.
d. Empty first th in the Inheritance waterfall table needs text (visually hidden is fine).
## 1 Phone (<=640px)
- .toolbar is position: static (only the header stays pinned). Hide the in-plan wordmark; keep "All plans" reachable. Fold note field / Save as new plan / Export into one disclosure, saved state visible. Strategy and Budget bars compact. Compact wordmark on pages outside the plan. Target: tab H2 at y<=250 on 390x844.
- No horizontal page overflow or controls past the right edge (Withdrawals selects, Location profiles inputs, Compare selects full width). Preset buttons secondary style. Scroll cue on wide tables; first column wraps.
- Wizard: intro paragraph only on step 1; compact stepper ("Step 3 of 6: Income" plus disclosure); long Spending warning behind a short summary; "Go to step" and stepper links >=32px.
## 2 Plain-language summary
- Overview, under the H2: 2-3 sentences from data ALREADY in the client (ProjectionResult.summary shortfall_years, net_to_heirs(_real), lifetime_federal_tax; end_year; shortfallLabel; issue count), respecting nominal/real and using the same formatted figures as the header. Handle funded and shortfall. Do NOT auto-run Levers or anything; only link to Levers (or quote a Levers result if one is already in client cache, worded "In your Levers run, ...").
- Optimizer result: lead with one plain sentence giving the trade (tax change and net-to-heirs change, correct signs, real/nominal); move the search trace behind a details. Monte Carlo result: lead with "X% of N simulated paths never ran short" plus median ending balance, state that the fixed-return projection is a different calculation, keep the assumptions-not-forecasts line. Check what success_rate actually means in code before wording it.
## 3 Job and load states
- A 404 plan shows promptly "This plan was not found. It may have been deleted." with an All plans link (no 404 retries); loading uses role=status.
- When a Monte Carlo or optimizer job finishes, bring the result heading into view and focus it (tabIndex -1), only if the user is still on that tab and has not moved focus elsewhere since starting.
- A "running" cue visible on phone without opening Menu.
Gates: `make check` exit 0 (never pipe through tail/head); never weaken assertions; base CSS before @media; no new hex colours; update docs/USER_GUIDE.md. Tests for each summary branch and for signs. One commit per item. Clean tree. Short report.
