# TASK: put settings where they belong (tasks M1-M4), web only
Follow CLAUDE.md. One task per commit, red-first, `make check` green (check exit code, never pipe). No push/deploy/restart/stash/pkill/npm install. SYNTHETIC data only.

Cory: "the state of domicile should be set on the input location, individual location, rather than the household section. The other scenario switches belong with the Active strategy settings and would change the 1 line summary there. Any other settings scattered around that don't fit the focus of their main page?"

Current: `web/src/ScenarioSwitches.tsx` (card "Scenario switches" at the top of the Household panel in `ScenarioForm.tsx` ~line 1421; Wizard.tsx uses it with `socialSecurityOnly`) holds: never claim Social Security, claim at 62 and invest (+ reinvest asset mix), reinvest surplus (+ target account), state of domicile. The Active strategy bar is `StrategyBar.tsx` (expanded controls + one-line summary built near line 60-75: spending, withdrawal, conversion, SS ages, market model). The ACA 400% cliff "law scenario" select sits in Health > Advanced (ScenarioForm ~1014).

## M1 domicile -> Locations
Move the "State of domicile" select (same options, help id `domicile_state`, helper text) to the top of the Locations input tab (`LocationsSection`), with a one-line explanation. Remove it from the Household panel. Same stored field `domicile_state_id`; no engine change. Tests: appears on Locations, absent from Household, change persists into the scenario. Commit: `feat(ui): state of domicile lives on the Locations tab`

## M2 plan switches -> Active strategy
Move never-claim-SS, claim-at-62-and-invest (+ its asset-mix field), and reinvest surplus (+ target account, brokerage/cash only) into the expanded Active strategy bar as two labelled groups "Social Security" and "Surplus", same rules (the two SS switches stay exclusive; claim age locked messaging stays). Remove `ScenarioSwitches` from Household. The Wizard keeps its Social Security switches (keep the component or a smaller shared one). The one-line summary must reflect them: never claim -> "no Social Security" instead of ages; claim at 62 -> "SS 62, invested"; reinvest surplus on -> "surplus invested"; (off states add nothing, the surplus-spent default is stated in the expanded view). Keep the existing order: spending, withdrawal, conversion, Social Security, surplus, market. Make sure changing these still re-runs the projection exactly as before (they are scenario fields), the glossary ("What do these mean?") gets a short entry for each, and `help.ts` ids still resolve. Update tests that located the switches on Household. Commit: `feat(ui): move plan switches into the Active strategy bar and its summary`

## M3 law scenario
Move the ACA 400% FPL "law scenario" select from Health > Advanced into the Active strategy bar group "Tax law assumptions" (it changes the whole plan's law, not health data). Same field `law.aca_subsidy_cliff`. Summary adds "ACA cliff on/off" only when overridden. Commit: `feat(ui): law scenario switch in the Active strategy bar`

## M4 audit (report only, do NOT move anything beyond M1-M3)
Walk every input tab (Household, Income, Health, Locations, Housing, Accounts, Estate), the Budget and Market panel, and Monte Carlo/Roth/Recommendations panels and list each control that does not fit its page's focus, with file:line, what it does, where it would fit better, and your confidence. Examples to check: medical expenses on Health vs spending; survivor spending on Estate; market model and spending strategy settings in Monte Carlo panel vs the Active strategy bar; Roth conversion settings in two places; anything stored per-plan but edited in a per-account or per-person card. Write it to `docs/SETTINGS_PLACEMENT.md` (table). Commit: `docs: settings placement audit`

Final report: what moved, what the summary line now says for each case, tests, and the audit's top findings. State anything not verified in a browser.
