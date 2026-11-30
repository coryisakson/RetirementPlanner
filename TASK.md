# Task: BRIEF.md section 12, step 8 (Cliffs)
Read BRIEF.md (sections on cliffs/MAGI/health coverage, acceptance 4, "near a cliff" warnings) and CLAUDE.md (engine/cliffs/, 2-year IRMAA lookback, tests at threshold -1/=/+1, rules are data, law scenario overrides). Existing: tax core, FEIE, accounts, projection engine, API, UI, persistence. rules/2026.yaml already has aca, irmaa, poverty_guidelines sections.
## Build
1. Engine `engine/planner_engine/cliffs/` (pure):
   - MAGI definitions per cliff, each its own function with a trace: ACA MAGI = AGI + excluded foreign earned income + tax-exempt interest + untaxed SS; Medicaid MAGI (same family, document differences); IRMAA MAGI = AGI + tax-exempt interest (document the source).
   - ACA premium tax credit: applicable-percentage table interpolation from rules (use the table as given, linear within bands per IRS Rev. Proc. method; cite), benchmark (SLCSP) premium is a user input per year, household size and FPL year rule (prior-year guidelines per rules), cliff on/off from rules or law scenario override; output credit, expected contribution, the dollars lost at/over the cliff, repayment-cap rules if present in rules (null-blocked otherwise).
   - Medicaid eligibility by FPL percentage (expansion vs non-expansion flag per state in the location profile data; Idaho is expansion, 138% FPL; read thresholds from rules, null + TODO if unverifiable), with the household-size FPL.
   - IRMAA: tier lookup from the 2-year-lookback MAGI (premium year Y uses MAGI of Y-2), Part B and Part D surcharges, per person, filing-status tables, monthly and annual cost; the "life-changing event" appeal is out of scope but note in trace.
   - Distance-to-threshold helper: for each cliff, the dollars of additional MAGI until the next worsening threshold and dollars of headroom, used for "near a cliff" warnings with a user-set margin.
2. Integrate into the one-year step/projection: each year row gets `cliffs` (ACA credit and loss, Medicaid status, IRMAA tier and surcharge, headroom to next threshold for each), health coverage by year as a scenario input (employer, ACA, Medicare, other, with Medicare from 65), the projection needs MAGI history so IRMAA uses lookback; years before the plan start take user-supplied prior-year MAGI inputs (add to scenario model + persistence schema_version bump with a migration hook test). Cliff costs (lost subsidy, IRMAA surcharges) summed into headline results and the version diff.
3. API/UI: extend run response; Projection page shows cliff columns, near-cliff warning badges with an adjustable dollar margin, and a "taxable income vs bracket and cliff lines" chart per BRIEF. Show the math expander for cliff rows. Add health coverage inputs to the form.
## Tests
- Boundary tests at threshold -1, =, +1 for: ACA cliff (400% FPL when on; off scenario continuous), Medicaid FPL line, every IRMAA tier edge (single and joint), including the lookback year mapping (age 63 income sets age 65 premiums).
- Golden hand-calc: at least 4 ACA households (with cited applicable-percentage interpolation example from the IRS Form 8962 instructions or Rev. Proc.), 3 IRMAA households, 2 Medicaid cases. MAGI add-back test (FEIE excluded income and untaxed SS raise ACA MAGI).
- Property tests: IRMAA tier non-decreasing in MAGI; ACA credit non-increasing in MAGI; headroom >= 0.
- Do not guess values: anything not verifiable from official sources (HealthCare.gov, IRS, CMS, Idaho Medicaid) stays null with TODO(verify) and blocks only runs needing it; update rules/PROVENANCE.md.
- `make check` passes; all existing tests unchanged unless justified in the commit. Run end to end locally (uvicorn, DATA_DIR temp) and report the sample plan's cliff summary.
## Out of scope
Strategies/Roth conversion policies (step 9), optimizer, locations beyond the US-resident flag, state tax, Monte Carlo, Olares chart, workflows.
Report: coverage, citations vs hand calcs, rules verified vs null, judgment calls, gaps.
