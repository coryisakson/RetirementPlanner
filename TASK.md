# Task: BRIEF.md section 12, step 3 (Federal tax core)
Read BRIEF.md (sections 6-7, 10 acceptance, 12) and CLAUDE.md. Do ONLY step 3: pure federal tax computation in `engine/planner_engine/tax/`.
## Scope
- Inputs: a typed `TaxInput` (filing status, ages, wages, interest, ordinary dividends, qualified dividends, ST/LT capital gains, pension/IRA/401k distributions, Roth conversions, SS benefits, tax-exempt interest, above-the-line adjustments, itemized deductions optional, FEIE exclusion amount optional) and a parsed `RulesYear` from the rules loader (already-parsed data only; no I/O).
- Outputs: `TaxResult` with AGI, taxable SS, deduction used (standard incl. 65+ additions and OBBBA senior deduction with its phase-out, vs itemized), taxable income, ordinary tax, LTCG/QD tax via proper stacking (qualified dividend and capital gains worksheet logic, 0/15/20 thresholds), NIIT, FEIE stacking effect (tax on remaining income as if excluded income were on top, per Form 2555/Foreign Earned Income Tax Worksheet), total federal tax, marginal bracket, and a `trace` list of rule firings with the rule values used and which thresholds are near (within a configurable margin).
- Functions: ordinary bracket tax, SS taxability (provisional income, 50%/85% tiers, per the Pub 915 worksheet incl. MFS-lived-with-spouse case), LTCG/QD stacking, NIIT, senior deduction, top-level `compute_federal_tax`.
- Money: Decimal; round per IRS rules (whole dollars where forms do) and say where in docstrings.
## Rules
- Never hard-code a dollar threshold; read rules/2026.yaml values via the loaded model. If a needed value is null, raise the loader's run-blocking error.
- Do not guess tax law. If a worksheet detail is unclear, check IRS publications/instructions online and cite them in the test.
## Tests (the point of this step)
- At least 12 golden households in `tests/golden/*.yaml` run by a parametrized pytest. Each with a cited source (IRS Pub 915, 2025/2026 Form 1040 instructions worksheets, IRS examples) or a hand calculation written out step by step in the file. Cover: single/MFJ/HoH/MFS/QSS; SS taxability at each tier edge; qualified dividends straddling the 0%/15% and 15%/20% thresholds; NIIT on and off the threshold; senior deduction phase-out; FEIE stacking; Roth conversion pushing SS taxability; itemized beats standard.
- Boundary tests at threshold -1, threshold, threshold +1 for: bracket edges, SS tiers, LTCG 0/15/20, NIIT, senior deduction phase-out.
- Property tests (hypothesis): tax is monotonic non-decreasing in income; total tax never negative; marginal rate within 0-37%; additional $1 ordinary income never reduces total tax by more than rounding.
- `make check` passes (ruff, mypy --strict on engine, pytest, vitest, eslint).
## Out of scope
State tax, ACA/IRMAA cliffs, AMT, credits beyond what is listed, the projection engine, UI, API, Olares chart, workflows.
Report: what is covered, which golden cases have outside citations vs hand calcs, any rules gaps or judgment calls.
