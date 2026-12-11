# Rule provenance

What each table in `rules/<year>.yaml` holds, where it came from and whether it is verified.
"Verified" means the number was read from the official page or PDF on the date shown, not taken from
a secondary site. A `null` value blocks only the runs that need it (`planner_engine.rules.check_runnable`).

## 2026 (verified 2026-11-29)

OBBBA (P.L. 119-21, enacted 2025-07-04) is reflected: TCJA rate tables made permanent, standard
deduction base raised, $6,000 enhanced senior deduction for 2025-2028, premium tax credit limited to
100-400% FPL with no excess-APTC repayment cap from 2026.

| Table (YAML path) | Status | Source |
|---|---|---|
| Ordinary brackets, 5 filing statuses (`federal.ordinary_brackets`) | Verified | [Rev. Proc. 2025-32](https://www.irs.gov/pub/irs-drop/rp-25-32.pdf) §4.01 Tables 1-4 |
| Tax Table layout: used below $100,000; rows 0-5, 5-15, 15-25, $25 rows to 3,000, $50 rows to 100,000 (`federal.tax_table`) | Verified (2025 layout) | [2025 Tax Table, Pub. 1040](https://www.irs.gov/pub/irs-pdf/i1040tt.pdf); cut-off from the [2025 Form 1040 instructions](https://www.irs.gov/instructions/i1040gi) line 16. The 2026 table was not yet published on 2026-11-29. Midpoint method checked against printed 2025 rows. |
| Capital loss limit $3,000 / $1,500 MFS (`federal.capital_loss_limit`) | Verified | [IRS Topic 409](https://www.irs.gov/taxtopics/tc409) |
| Home sale exclusion $250,000 / $500,000 (`federal.home_sale_exclusion`) | Verified 2026-12-08 against the IRS page | [IRS Topic 701](https://www.irs.gov/taxtopics/tc701), [IRC 121](https://www.law.cornell.edu/uscode/text/26/121) |
| Passive loss allowance $25,000 / $12,500 MFS, MAGI phase-out from $100,000 / $50,000 at 50% (`federal.passive_loss`) | Verified 2026-12-08 against the IRS page | [Pub. 925](https://www.irs.gov/publications/p925), IRC 469(i) |
| Residential rental recovery period 27.5 years (`federal.rental_recovery_years`) | Verified 2026-12-08 against the IRS page | [Pub. 527](https://www.irs.gov/publications/p527), IRC 168(c) |
| Standard deduction, aged/blind additions, dependent (`federal.standard_deduction`) | Verified | Rev. Proc. 2025-32 §4.14 |
| Additional standard deduction age 65 (`federal.standard_deduction.additional_aged_minimum_age`) | Verified | 2025 Form 1040 instructions line 12d ("born before January 2, 1961") |
| Enhanced senior deduction: $6,000, $75k/$150k MAGI, years, joint-filing and SSN rules (`federal.senior_deduction`) | Verified | [IRS OBBBA deductions page](https://www.irs.gov/newsroom/one-big-beautiful-bill-act-tax-deductions-for-working-americans-and-seniors), [Pub. 554](https://www.irs.gov/publications/p554) |
| Senior deduction phase-out rate 6% (`federal.senior_deduction.phaseout_rate`) | Verified | [2025 Schedule 1-A](https://www.irs.gov/pub/irs-pdf/f1040s1a.pdf) Part V line 34 |
| LTCG/QD 0%/15%/20% thresholds (`federal.ltcg_qd_brackets`) | Verified | Rev. Proc. 2025-32 §4.03 |
| NIIT rate and thresholds, not indexed (`federal.niit`) | Verified | [IRS NIIT page](https://www.irs.gov/individuals/net-investment-income-tax), [NIIT Q&A](https://www.irs.gov/newsroom/questions-and-answers-on-the-net-investment-income-tax) |
| Collectibles gain maximum rate 28% (`federal.collectibles_max_rate`); verified 2026-12-11. Collectible = IRC 408(m) without (m)(3): metal, art, rug or antique, stamp or coin, alcoholic beverage; the 408(m) list was read from a summary of the page, the 1(h) text verbatim | Verified | [IRC 1(h)(1)(F), (h)(4), (h)(5)](https://www.law.cornell.edu/uscode/text/26/1), [IRC 408(m)](https://www.law.cornell.edu/uscode/text/26/408), [2025 Schedule D instructions](https://www.irs.gov/instructions/i1040sd) (28% Rate Gain Worksheet, line 18); metals grantor-trust shares: [SPDR Gold Trust prospectus](https://files.spdrgoldshares.com/spdr-cms/2025-10/GLD_Prospectus_10042022_as_filed.pdf) tax section. Crypto is property: [Notice 2014-21](https://www.irs.gov/pub/irs-drop/n-14-21.pdf) Q-1, [IRS digital assets](https://www.irs.gov/filing/digital-assets) |
| SS benefit taxability base and adjusted base amounts, 50%/85% (`federal.ss_taxability`) | Verified | [Pub. 915 (2026)](https://www.irs.gov/publications/p915) |
| FEIE $132,900 (`federal.feie.max_exclusion`) | Verified | Rev. Proc. 2025-32 §4.39; [Form 2555 instructions (2026)](https://www.irs.gov/instructions/i2555) |
| Housing base 16% / general limit 30% (`federal.feie.housing_*`) | Verified | [IRS foreign housing page](https://www.irs.gov/individuals/international-taxpayers/foreign-housing-exclusion-or-deduction); i2555 ("$39,870 (30% of $132,900)") |
| Physical presence test 330 full days (`federal.feie.physical_presence_min_full_days`) | Verified | i2555 (2026): "at least 330 full days during any period of 12 months in a row" (IRC 911(d)(1)(B)) |
| Location housing limits, all German rows: Berlin; Boeblingen, Ludwigsburg, Nellingen, and Stuttgart (46,100 / 126.30 a day); Bonn and Wahn; Cologne; Garmisch-Partenkirchen and Oberammergau; Gelnhausen and Hanau; Ingolstadt and Munich; Kaiserslautern, Landkreis, Pirmasens, Sembach, and Zweibrucken; Mainz and Wiesbaden (`federal.feie.housing_limits`) | Verified | [Notice 2026-25](https://www.irs.gov/pub/irs-drop/n-26-25.pdf) sec. 3 (IRB 2026-17), full-year and daily columns read from the PDF text. Other countries are not entered yet; they will be added, from the same notice, when a location profile needs them. |
| 2026 poverty guidelines: 48 states + DC, Alaska, Hawaii (`poverty_guidelines`) | Verified | [91 FR 1797, 2026-01-15](https://www.govinfo.gov/content/pkg/FR-2026-01-15/html/2026-00755.htm) |
| 2025 poverty guidelines used for 2026 ACA coverage (`aca.poverty_guidelines_used`) | Verified | [90 FR 5917, 2025-01-17](https://www.govinfo.gov/content/pkg/FR-2025-01-17/html/2025-01377.htm); prior-year rule from [IRS PTC Q&A](https://www.irs.gov/affordable-care-act/individuals-and-families/questions-and-answers-on-the-premium-tax-credit) Q7 |
| ACA applicable-percentage table 2.10%-9.96%, required contribution 9.96% (`aca.applicable_percentage`, `aca.required_contribution_pct`) | Verified | [Rev. Proc. 2025-25](https://www.irs.gov/pub/irs-drop/rp-25-25.pdf) §3.01-3.02 (read via [IRB 2025-32](https://www.irs.gov/irb/2025-32_IRB)) |
| ACA cliff on at 400% FPL, lower limit 100%, no repayment cap (`aca.subsidy_cliff`, `aca.*_limit_fpl`, `aca.excess_aptc_repayment_capped`) | Verified | IRS PTC Q&A (Q1, Q4, Q7); no extension of the enhanced credits had been enacted as of 2026-11-29 |
| ACA cost-sharing-reduction silver tiers: 94% AV to 150% FPL, 87% to 200%, 73% to 250%, none above (`aca.cost_sharing_reduction_tiers`; out-of-pocket maxima deliberately not encoded) | Verified 2026-12-05 | [healthcare.gov CSR page](https://www.healthcare.gov/lower-costs/save-on-out-of-pocket-costs/); Urban Institute "Health Reform Beyond the Basics" CSR FAQ (rev. July 2026), Table 1 |
| ACA patient cost share by CSR tier, 6% / 13% / 27% and 30% for the standard silver plan (`aca.cost_sharing_patient_share`): 1 - the silver AV above; a first-order approximation of out-of-pocket cost, used only when the law scenario turns on `aca_cost_sharing` | Derived 2026-12-06 | Same AV tiers as the row above ([healthcare.gov CSR page](https://www.healthcare.gov/lower-costs/save-on-out-of-pocket-costs/)); 45 CFR 156.420 and 156.140 (CSR plan variations, actuarial value); arithmetic only, not a claims model |
| Medicaid adult group 133% FPL, ages 19 to under 65 (`medicaid.adult_group_fpl`, `medicaid.adult_group_min_age`, `medicaid.adult_group_age_under`) | Verified 2026-11-30 | [42 CFR 435.119(b)](https://www.govinfo.gov/content/pkg/CFR-2024-title42-vol4/xml/CFR-2024-title42-vol4-sec435-119.xml) (2024 edition) |
| Medicaid 5-percentage-point FPL disregard, giving the 138% line (`medicaid.income_disregard_fpl`) | Verified 2026-11-30 | [42 CFR 435.603(d)(4)](https://www.govinfo.gov/content/pkg/CFR-2024-title42-vol4/xml/CFR-2024-title42-vol4-sec435-603.xml) (2024 edition) |
| Part B premium $202.90, deductible $283, IRMAA tiers for Part B and Part D (individual, joint, MFS) (`irmaa`) | Verified | [CMS 2026 premiums fact sheet](https://www.cms.gov/newsroom/fact-sheets/2026-medicare-parts-b-premiums-deductibles) |
| IRMAA 2-year MAGI lookback (`irmaa.magi_lookback_years`) | Verified | [CMS Marketplace-to-Medicare webinar](https://www.cms.gov/marketplace/agents-brokers/files/marketplace-medicare-webinar.pdf), slide 7 |
| RMD Uniform Lifetime Table (`rmd.uniform_lifetime_table`) | Verified | [Pub. 590-B](https://www.irs.gov/publications/p590b) Appendix B, Table III |
| RMD applicable age: 70½ / 72 / 73 / 75 by birth date (`rmd.applicable_age_by_birth_date`) | Verified | [T.D. 10001 final regulations, 2024-07-19](https://www.govinfo.gov/content/pkg/FR-2024-07-19/html/2024-14542.htm), Treas. Reg. 1.401(a)(9)-2(b)(2) |
| **RMD applicable age for owners born in 1959** (`rmd.applicable_age_by_birth_date[3]`) | **Null, TODO(verify)** | The final regulations leave this paragraph reserved. [Proposed REG-103529-23](https://www.govinfo.gov/content/pkg/FR-2024-07-19/html/2024-14543.htm) would set age 73, but I could not confirm it was finalized. Blocks RMD runs only for owners born in 1959. |
| 401(k) $24,500, catch-up $8,000, ages 60-63 $11,250, Roth catch-up wage threshold $150,000, 415(c) $72,000, 401(a)(17) $360,000, IRA $7,500 + $1,100 (`contributions`) | Verified | [Notice 2025-67](https://www.irs.gov/pub/irs-drop/n-25-67.pdf) |
| HSA $4,400 / $8,750 (`contributions.hsa_*`) | Verified | [Rev. Proc. 2025-19](https://www.irs.gov/pub/irs-drop/rp-25-19.pdf) §2.01 |
| HSA age-55 catch-up $1,000 (`contributions.hsa_catch_up_55_plus`) | Verified | [Pub. 969](https://www.irs.gov/publications/p969) |
| 10% additional tax on early distributions (`distributions.early.additional_tax_rate`) | Verified | [Notice 2022-6](https://www.irs.gov/pub/irs-drop/n-22-06.pdf) sec. 2.02 quoting IRC 72(t)(1) |
| Penalty-free age 59½ (`distributions.early.penalty_free_age`) | Verified | [Pub. 590-B (2025)](https://www.irs.gov/pub/irs-pdf/p590b.pdf) ch. 1 |
| Separation from service at 55; public safety 50 or 25 years of service (`distributions.early.*separation*`, `public_safety_years_of_service`) | Verified | [Pub. 575 (2025)](https://www.irs.gov/pub/irs-pdf/p575.pdf), "Additional exceptions for qualified retirement plans" |
| Roth qualified distribution age 59½ and 5-year period (`distributions.roth`) | Verified | Pub. 590-B ch. 2 "What Are Qualified Distributions?" and conversion 5-year period; Pub. 575 designated Roth "5-tax-year period of participation" |
| QCD minimum age 70½ (`distributions.qcd.minimum_age`) | Verified | Pub. 590-B ch. 1 "Qualified charitable distributions (QCDs)" |
| QCD annual limit $111,000 (`distributions.qcd.annual_limit`) | Verified | [Notice 2025-67](https://www.irs.gov/pub/irs-drop/n-25-67.pdf): 408(d)(8)(A) "increased from $108,000 to $111,000" |
| SEPP interest rate: greater of 5% or 120% of the federal mid-term rate; 5-year minimum (`distributions.sepp.*`) | Verified | Notice 2022-6 sec. 3.02(c) and sec. 2.04 |
| SEPP Uniform Lifetime Table, ages 10-120 (`distributions.sepp.uniform_lifetime_table`) | Verified | Notice 2022-6 Appendix A |
| SEPP Single Life Table, ages 0-120 (`distributions.sepp.single_life_table`) | Verified | Pub. 590-B Appendix B Table I, cross-checked with [26 CFR 1.401(a)(9)-9(b)](https://www.law.cornell.edu/cfr/text/26/1.401(a)(9)-9) |
| **SEPP fixed annuitization mortality rates** (`distributions.sepp.mortality_rates`) | **Null, TODO(verify)** | Treas. Reg. 1.401(a)(9)-9(e). The eCFR fetch was blocked and the LII copy could not be read verbatim past paragraph (d). Blocks only the fixed annuitization method. |
| SS COLA 2.8%, wage base $184,500, PIA bend points $1,286/$7,749 at 90/32/15%, family-max bend points, quarter of coverage, earnings test (`social_security`) | Verified | [SSA 2026 determinations, 90 FR 49047](https://www.govinfo.gov/content/pkg/FR-2025-11-03/html/2025-19763.htm) |
| SS claiming-age adjustment: earliest age 62, full retirement age by birth date, early reduction 5/9% then 5/12% per month, delayed credits by birth date (2/3% per month from 1943) to age 70 (`social_security.claiming`) | Verified | [20 CFR 404.409](https://www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-409.xml), [404.410](https://www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-410.xml), [404.313](https://www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-313.xml) (2024 edition); delayed-credit rows for births before 1939-01-02 omitted |

### Notes on checking
- ssa.gov and aspe.hhs.gov refuse automated fetches. The SSA and HHS figures were taken from the
  agencies' own Federal Register notices on govinfo.gov, which is the official publication.
- IRS PDFs were read from their extracted text. The bracket tables were cross-checked against each
  table's "plus X% of the excess" column.
- FEIE daily amounts are not stored: Form 2555 line 32's $58.26 and the general $109.23 daily limit
  are derived as the annual amount / 365 rounded to the cent, which matches the 2026 form and its
  instructions (tested). Location daily limits are stored as printed in the notice.
- Form 2555 (2026) and its instructions were published when this was checked; the Form 1040
  worksheets (FEITW, QDCG) and Form 8960 instructions used are the 2025 editions.
- Not in this file: state or local tax, which comes from location profiles.

### Cliff methods (engine code, checked 2026-11-30)
These are definitions and form methods, not rule values, so they live in `engine/planner_engine/cliffs/`
with the citation in the docstring:
- ACA MAGI: [Form 8962 instructions (2025)](https://www.irs.gov/pub/irs-pdf/i8962.pdf) Worksheet 1-1
  (AGI + line 2a tax-exempt interest + Form 2555 lines 45 and 50 + line 6a minus 6b). Line 5 drops the
  decimals and enters 401 above 400%; line 8a/8b round to whole dollars; Table 2 applicable figures are
  reproduced by linear interpolation rounded half up to 4 decimals (tested against printed 2025 rows).
  The 2026 edition of the instructions was not yet published on 2026-11-30.
- Medicaid MAGI: 42 CFR 435.603(e) (the 36B MAGI with exceptions) and (h) (monthly budget period).
- IRMAA MAGI: [20 CFR 418.1010(b)(6)](https://www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec418-1010.xml)
  (AGI + tax-exempt interest + education savings-bond interest + foreign earned income + territory income).
  Judgment call: "foreign earned income" is read as the Form 2555 line 45 exclusion; the line 50 housing
  deduction is not added back. Re-check against SSA POMS HI 01101.010 (ssa.gov refuses automated fetches).
- PTC and Medicaid: someone eligible for Medicaid is not in the coverage family (26 CFR 1.36B-2(c)(2)).

### Location profile data (seeded in `api/planner_api/sample.py`, user-editable)
| Value | Status | Source |
|---|---|---|
| Idaho covers the Medicaid adult group (expansion, from January 2020, up to 138% FPL) | Verified 2026-11-30 | [Idaho DHW Medicaid Expansion](https://healthandwelfare.idaho.gov/services-programs/medicaid-health/medicaid-expansion) (page updated 2026-11-16). It also says work requirements under P.L. 119-21 are reviewed for coverage periods ending on or after 2027-01-01; they are not modelled. |

Step 9b seed profiles (McCall, Sulmona, Stuttgart) live in `rules/locations/*.yaml`; their verified and
null values are listed in [`rules/locations/PROVENANCE.md`](locations/PROVENANCE.md).

### Schedule A (step 9b, `federal.itemized`)
| Value | Status | Source |
|---|---|---|
| Mortgage acquisition debt limit $750,000 ($375,000 MFS), permanent after 2025 | Verified 2026-11-30 | Schedule A (2025) instructions (i1040sca.pdf); P.L. 119-21 sec. 70108 strikes the sunset |
| SALT phasedown threshold $505,000 (2026), rate 30%, floor $10,000 | Verified 2026-11-30 | P.L. 119-21 sec. 70120 (govinfo) |
| SALT limit $40,400 for 2026 (`federal.itemized.salt.limit`) | Verified 2026-12-05 | [IRC 164(b)(7)(A)(ii)](https://www.law.cornell.edu/uscode/text/26/164) read verbatim: "in the case of any taxable year beginning in calendar year 2026, $40,400" ((i) 2025: $40,000, which matches the Schedule A (2025) instructions "limited to $40,000 ($20,000 if married filing separately)"). MFS: half of the limit after the phasedown (164(b)(6)(B)); the Schedule A worksheet halves after the $10,000 floor. |
| SALT schedule after 2026: +1% a year (`statutory_increase` 0.01), limit $10,000 with no phasedown from 2030 (`reverts_in_year` 2030, `reverted_limit` 10000) | Verified 2026-12-05 | [IRC 164(b)(7)](https://www.law.cornell.edu/uscode/text/26/164) (A)(iii) "after calendar year 2026 and before 2030, 101 percent of the dollar amount in effect ... for ... the preceding calendar year"; (A)(iv) "after calendar year 2029, $10,000"; (B)(i) phasedown only "before January 1, 2030"; (B)(ii)(III) threshold 101% of the year before (no end year). Projected years apply this schedule (`rules/projection.py` `salt_schedule`), not the inflation assumption: limit 2027 $40,804.00, 2028 $41,212.04, 2029 $41,624.16; threshold $510,050.00, $515,150.50, $520,302.01. The statute sets no rounding, so cents are kept; IRS-published amounts, if rounded, may differ by cents. |

### Inheritance and survivor years (step 11, verified 2026-11-30)
| Value (YAML path) | Status | Source |
|---|---|---|
| Basic exclusion amount $15,000,000 for 2026, indexed after 2026 (`federal.estate_tax.basic_exclusion_amount`) | Verified | [IRS "What's new - Estate and gift tax"](https://www.irs.gov/businesses/small-businesses-self-employed/whats-new-estate-and-gift-tax): "WFTC amends § 2010(c)(3) by increasing the basic exclusion amount to $15,000,000 for calendar year 2026" (P.L. 119-21, OBBBA, called the Working Families Tax Cuts Bill on that page); indexing wording from [IRC 2010(c)(3)(B)](https://www.law.cornell.edu/uscode/text/26/2010). The projection scales it by the inflation assumption without the statutory rounding to $10,000. |
| Estate tax rate schedule 18% ... 40% over $1,000,000 (`federal.estate_tax.rate_schedule`) | Verified | [IRC 2001(c)](https://www.law.cornell.edu/uscode/text/26/2001), every row read; each "plus" amount checked against the marginal sum. Not indexed. |
| Qualifying surviving spouse: 2 years after the year of death (`federal.qualifying_surviving_spouse_years`) | Verified | [IRC 2(a)(1)(A)](https://www.law.cornell.edu/uscode/text/26/2) "either of his two taxable years immediately preceding"; joint return in the year of death: IRC 6013(a)(2)-(3). Pub. 501 could not be read verbatim. |
| 10-year rule (10), EDB "not more than 10 years younger" (10), age of majority 21 (`rmd.beneficiaries`) | Verified | T.D. 10001 ([FR 2024-07-19](https://www.govinfo.gov/content/pkg/FR-2024-07-19/html/2024-14542.htm)) 1.401(a)(9)-3(c)(3); [LII 1.401(a)(9)-4](https://www.law.cornell.edu/cfr/text/26/1.401(a)(9)-4) (e)(1)(v), (e)(3) |
| Widow(er)'s benefit: earliest age 60, 100% of the PIA, 82 1/2% floor when the insured claimed early, .285 maximum reduction, widow(er) FRA table (`social_security.survivor`) | Verified | 20 CFR [404.335(c)](https://www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-335.xml), [404.338](https://www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-338.xml), [404.409(b)](https://www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-409.xml), [404.410(c)(1)](https://www.govinfo.gov/content/pkg/CFR-2024-title20-vol2/xml/CFR-2024-title20-vol2-sec404-410.xml) (2024 edition) |

Methods (engine code with the citation in the docstring, not rule values):
- Payout rules after death: annual RMD when the owner died on or after the required beginning date,
  denominator the greater of the beneficiary's and the owner's remaining life expectancy (Single Life
  Table, `distributions.sepp.single_life_table`), 1.401(a)(9)-5(d)(1)-(3) and (e)(2)-(4) as read on
  [LII](https://www.law.cornell.edu/cfr/text/26/1.401(a)(9)-5); surviving spouse delay to the
  deceased's applicable age, 1.401(a)(9)-3(d) (FR); Roth IRA as if the owner died before the RBD,
  [1.408A-6 Q&A-14(b)](https://www.law.cornell.edu/cfr/text/26/1.408A-6) (the LII text still says
  "fifth calendar year" and "70 1/2"; only its first sentence is relied on).
- Marital deduction [IRC 2056(a)](https://www.law.cornell.edu/uscode/text/26/2056) (a US-citizen spouse
  is assumed; 2056(d) is not modelled); unified credit and DSUE IRC 2010(a), (c)(2); step-up
  [IRC 1014(a)(1)](https://www.law.cornell.edu/uscode/text/26/1014) and no step-up for IRD, 1014(c).
- HSA to a non-spouse beneficiary: value is the beneficiary's income in the year of death (IRC
  223(f)(8)(B)). The LII page was truncated before (f)(8), so this was read only from a summary:
  **re-check the wording**.
- Survivor years: the decedent's spouse treats inherited accounts as their own by default (RMDs on
  the survivor's age); the "inherited IRA" election uses the survivor's Single Life Table entry,
  recalculated yearly. The SECURE 2.0 sec. 327 election (Uniform table) is not modelled.

## Future years
Years after the last verified year are produced by `planner_engine.rules.project_rules`. Leaves flagged
`indexed: true` are scaled by the user's inflation assumption. Everything else is carried unchanged.
Every leaf is marked `projected_from`, and the rule set has `status: projected`. Projection does not
apply IRS rounding rules, sunsets such as the senior deduction ending after 2028, or statutory caps, so
treat projected values as rough estimates.
