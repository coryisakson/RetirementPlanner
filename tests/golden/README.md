# Golden tests

Worked examples (`*.yaml`) with a cited source for each tax function, run by
`tests/test_tax_golden.py`. Added from build step 3.

Each file has:

- `source.kind`: `irs_example` (the IRS's own figures; `irs_figures` says which) or
  `hand_calculation`, plus `citations` (official URLs for the worksheet and rule values used).
- `hand_calculation`: the calculation written out line by line, including any assumption the
  source did not give (for example ages) and any deviation from the source.
- `input`: a `planner_engine.tax.TaxInput`.
- `expected`: dotted paths into `TaxResult` (`qdcg.lines.18`, `niit.tax`, ...) and the exact value.

| Case | Status | Source |
|---|---|---|
| g01 | single | Pub. 915 (2026) Example 1 (taxable SS); rest hand calc |
| g02 | mfj | Pub. 915 Example 2 (below the base amount); rest hand calc |
| g03 | mfj | Pub. 915 Example 3 (85% tier); rest hand calc |
| g04 | mfs, lived with spouse | Pub. 915 Example 4; rest hand calc |
| g05-g15 | all five statuses | hand calculations on the cited worksheets |

A change to `rules/*.yaml` must not change any result here unless the case is updated in the same
commit with the reason (CLAUDE.md).
