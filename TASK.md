# Task: BRIEF.md step 11 (Inheritance)
Read BRIEF.md (inheritance sections, heirs, 10-year rule, location inheritance-tax stubs) and CLAUDE.md. Existing: accounts, projection, strategies, locations (inheritance-tax stub per location, some tables empty/null), optimizer, comparison, persistence (schema v6), UI.

## Build
1. Engine `engine/planner_engine/inheritance/` (pure): after-tax value left to heirs at a given death year (user-chosen death year or ages, per spouse; the survivor continues the plan). For each account type compute what heirs net:
   - Pre-tax 401k/IRA to a non-spouse beneficiary: SECURE Act 10-year rule (plus the annual RMD requirement when the owner died on/after their required beginning date, per final regulations; eligible designated beneficiaries: spouse, minor child, disabled/chronically ill, not-more-than-10-years-younger) taxed at the heir's marginal tax situation (heir income and filing status as inputs, simple heir tax model using the existing federal tax core and a withdrawal schedule over the 10 years, with a policy: even, back-loaded, or tax-minimizing across the years via engine runs).
   - Spouse beneficiary: rollover/treat-as-own vs inherited IRA choice, the survivor's filing status change (MFJ to single, widow(er) year rules, QSS if applicable) hitting brackets/IRMAA/ACA/SS survivor benefit (survivor gets the larger benefit; implement the survivor-benefit rule from the rules/SS data or mark null if unverified).
   - Roth: 10-year rule for heirs, tax-free; Roth conversion benefit to heirs.
   - Taxable brokerage: step-up in basis at death; HSA to non-spouse taxable; cash.
   - Estate and inheritance tax: US federal estate tax (exemption and rates from rules for the year; verify from IRS sources, note OBBBA's exemption), and location-profile inheritance tax per the profiles (Italy, Germany; fill ONLY verified values, else null with TODO(verify) blocking only runs that need it; heir relationship classes and allowances as data).
   - Output: gross estate, taxes at each layer, net to heirs by heir, and a trace. Also the effect of Roth conversions and location choice on net-to-heirs.
2. Survivor years: close the earlier gap where both spouses stay in the household to the end: add optional death years per spouse; after the first death switch filing status, SS survivor benefit, drop the decedent's RMD table logic correctly, keep accounts per beneficiary designation (spouse default).
3. Integrate: headline results and scenario comparison gain "net to heirs (after all tax)" and "tax on heirs"; the optimizer objective can optionally weight net-to-heirs (existing weight mechanism); lever analysis includes "convert more now to cut heirs' 10-year tax".
4. API + UI: heirs list (name, relationship, age, income/filing status for tax), death year inputs, beneficiary designation per account, an Inheritance panel showing the layered waterfall (estate value -> taxes -> net to heirs per heir), 10-year withdrawal schedule per inherited account, show-the-math. Persistence schema bump + migration test (old plans load unchanged with no death = current behavior).

## Tests
Golden hand-calcs: 10-year rule schedule (with and without the annual-RMD requirement, cite Treas. Reg. 1.401(a)(9)-5 / final regs and Pub 590-B), spouse rollover vs inherited, step-up basis example, estate tax over the exemption (cite IRS tables), Roth to heir, survivor filing-status switch year (single brackets next year, MFJ in the year of death), one non-US inheritance tax example only if values are verified. Property tests: net to heirs <= gross estate; taxes non-negative; conservation (gross = net to heirs + all taxes); no-death plans reproduce pre-11 results exactly (regression vs current sample). `make check` passes; existing tests unchanged unless justified. Run the app locally (make run on a temp DATA_DIR) and report sample results (net to heirs for the sample plan with deaths in 2050/2055, and with conversions).
Do not guess tax numbers: unverified -> null with TODO(verify), update provenance docs.

## Out of scope
Monte Carlo/historical/withdrawal library/recommendation engine (step 12), Olares chart, workflows.
Report: coverage, verified vs null values, judgment calls, gaps.
