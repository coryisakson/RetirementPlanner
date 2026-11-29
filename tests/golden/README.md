# Golden tests

Worked examples (`*.yaml`) with a cited source for each tax function, run by
`tests/test_tax_golden.py`. Added from build step 3.

Each file has:

- `source.kind`: `irs_example` (the IRS's own figures; `irs_figures` says which) or
  `hand_calculation`, plus `citations` (official URLs for the worksheet and rule values used).
- `hand_calculation`: the calculation written out line by line, including any assumption the
  source did not give (for example ages) and any deviation from the source.
- `input`: a `planner_engine.tax.TaxInput` (Form 2555 facts under `foreign_earned_income`).
- `expected`: dotted paths into `TaxResult` (`qdcg.lines.18`, `niit.tax`,
  `form_2555.taxpayer.lines.42`, ...) and the exact value.

| Case | Status | Source |
|---|---|---|
| g01 | single | Pub. 915 (2026) Example 1 (taxable SS); rest hand calc |
| g02 | mfj | Pub. 915 Example 2 (below the base amount); rest hand calc |
| g03 | mfj | Pub. 915 Example 3 (85% tier); rest hand calc |
| g04 | mfs, lived with spouse | Pub. 915 Example 4; rest hand calc |
| g05-g15 | all five statuses | hand calculations on the cited worksheets |
| g16 | single | Form 2555 (2026) instructions line 29b example (276 days, $30,147.48) and line 32 daily base; rest hand calc |
| g17 | single | Notice 2026-25 Stuttgart limit caps housing; hand calc |
| g18 | single | Pub. 54 example: $18,000 housing amount split 50/50 wages/self-employment -> $9,000 excluded; rest hand calc |
| g19 | single | self-employed housing deduction (Form 2555 Part IX) stacked on FEITW line 2a; hand calc |
| g20 | single | exclusion capped at foreign earned income; hand calc |
| g21a-c | single | physical presence 329 / 330 / 331 full days; hand calc |
| g22 | single | Form 2555 facts reproduce precomputed-exclusion case g10 |
| g23 | mfj | both spouses abroad, Munich housing on one spouse, Form 8960 vs Schedule 1-A MAGI; hand calc |
| g24 | mfj | one spouse abroad; hand calc |

A change to `rules/*.yaml` must not change any result here unless the case is updated in the same
commit with the reason (CLAUDE.md).
