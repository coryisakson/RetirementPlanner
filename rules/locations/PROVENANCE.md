# Location profile provenance (step 9b)

Seed profiles in this folder are starting points the user copies into a plan and edits. Each
value is `{value, source, verified}` read from the cited official page on 2026-11-30, or `null`
with a `TODO(verify)` note. A null blocks only a run that reaches it (the 409 error names
`location:<id>.<path>`). Treatments marked `assumption` are modelling choices, not rules.

Not tax advice: these are parameter models, not the Italian or German tax codes (BRIEF section 4).

## McCall, Idaho (`us-id-mccall.yaml`)

| Value | Status | Source |
|---|---|---|
| Idaho rate 5.3%, 2025 zero-rate thresholds $4,811 single / $9,622 married | verified | tax.idaho.gov rate schedule (updated 2025-12-29); Idaho Code 63-3024(2) |
| 2026 thresholds | **projected** from 2025 (indexed by 63-3024(3)); no 2026 schedule published | |
| Social Security exempt | verified | Idaho Code 63-3022(l) |
| Base = federal taxable income less taxable SS | assumption | 63-3022 lead-in and (j); other Idaho adjustments and OBBBA senior-deduction conformity not modelled |
| Valley County property tax 0.470% (urban average, 2025) | verified | Idaho STC report EPB00129 (2025 Average Property Tax Rates) |
| Homeowner's exemption 50%, max $125,000 | verified (2021-2025 row; carried to 2026+) | tax.idaho.gov homeowners exemption page |
| Medicaid expansion | verified (step 8) | Idaho DHW |
| Inheritance tax | **null** | not checked (step 11) |

## Stuttgart, Germany (`de-stuttgart.yaml`)

| Value | Status | Source |
|---|---|---|
| Section 32a EStG tariff, VZ 2026 (zones, Grundfreibetrag 12,348) and splitting 32a(5) | verified | gesetze-im-internet.de/estg/__32a.html |
| Abgeltungsteuer 25% (32d(1)), Sparer-Pauschbetrag 1,000/2,000 (20(9)) | verified | gesetze-im-internet.de |
| Solidaritaetszuschlag 5.5%, Freigrenze 20,350/40,700, 11.9% phase-in | verified (statute pages show no Stand date) | SolzG sections 3-4 |
| Besteuerungsanteil table for social security by start year (50% ... 100% in 2058) | verified | section 22 Nr. 1 Satz 3 a aa EStG |
| US SS taxable only in Germany, also for US citizens | verified | 2006 Protocol art. VIII (new 18(5)) and saving-clause exception art. 1(5)(a) |
| 401(k)/IRA and pensions: taxable only in Germany (art. 18(1)), US taxes citizens anyway | verified (treaty); German taxable share is an **assumption** (100%) | IRS germany.pdf, germanprot06.pdf |
| Roth distributions | **assumption**: fully taxable (Protocol para. 16(b)(aa) excludes Roth IRAs from recognized plans; distribution treatment not verified) | |
| Roth conversions | **assumption**: not taxed | |
| GKV general rate 14.6% | verified | section 241 SGB V |
| Average additional rate 3.13% (charged average, 1 April 2026) | verified (BMG statement; not the announced durchschnittlicher Zusatzbeitragssatz) | BMG Finanzierung GKV |
| Beitragsbemessungsgrenze 2026: 69,750/year | verified | BMG Finanzierung GKV |
| Pflegeversicherung rate | **null** (section 55(1) text reads 3.4% but may be changed by ordinance; current rate not confirmed) — blocks Stuttgart runs until entered | |
| Grundsteuer on a home in Stuttgart | **null** (only needed if the home is there) | |
| Inheritance tax exemptions (16(1)) and rate table (19(1)) | verified (stub, used in step 11) | ErbStG |
| Not modelled | Werbungskosten-Pauschbetrag, Sonderausgaben (contributions deductible), Kirchensteuer, Progressionsvorbehalt, KVdR eligibility | |

## Sulmona, Italy (`it-sulmona.yaml`)

| Value | Status | Source |
|---|---|---|
| 7% substitute tax on foreign income of any category | verified | Agenzia Entrate Risposta 559/2020 quoting art. 24-ter c. 1 TUIR |
| Duration: year of transfer + 9 (10 years) | verified | same, commi 4-5 |
| Conditions (foreign pension, 5 years non-resident, cooperation country, town <= 20,000 in listed regions, option in the return) | verified as **checklist items** (unticked by default) | same |
| Sulmona's population vs the 20,000 limit | **not verified** (ISTAT data only in a ZIP); a reported raise to 30,000 from 2026 not verified. BRIEF says Sulmona qualifies: tick the item once confirmed | |
| IVIE/IVAFE waived under the regime | from BRIEF 3.2c; comma not read verbatim (TODO) | |
| IRPEF 2026 brackets | **null**: only the 35% -> 33% change (L. 199/2025 art. 1 c. 3) was read; 23%/43% and 28k/50k not read verbatim | |
| Regional (Abruzzo) and municipal (Sulmona) IRPEF surcharges | **null** (MEF pages 404) | |
| 26% on financial income | verified (DL 66/2014 art. 3 c. 1); applying it to foreign interest/dividends is an **assumption** | normattiva |
| IVIE / IVAFE rates | **null**: DL 201/2011 art. 19 c. 13 and 20 are marked abrogated (moved); current text not read | |
| SSN voluntary registration 2,000 EUR/year per person | verified | L. 213/2023 art. 1 c. 240 (Gazzetta Ufficiale) |
| Treaty: art. 18(1) private pensions and 18(2) social security taxable only in Italy; US still taxes citizens (saving-clause exceptions 1(3)(a) list only 18(5)-(6)) | verified | US-Italy convention 1999 (treasury.gov PDF) |
| Roth distributions / conversions | **assumption** (taxable like a pension / not taxed) | |
| D.Lgs. 117/2026 new TUIR (applies from 2027) | flagged: article numbers change; re-check the regime text | normattiva |
| Inheritance tax | **null** (step 11) | |

## Shared assumptions

- FX: EUR/USD 1.0957 is the ECB reference rate of 2026-11-27 (eurofxref-daily.xml), entered in
  the sample scenario's assumptions; it is the user's assumption, held fixed (FixedFxPath).
- Foreign tax credit: simplified (one pro-rata limit on US income tax, no baskets or carryover,
  re-sourcing assumed for income the US taxes by citizenship). Flagged in every trace.
- The 2026 SALT limit ($40,400 reported) is null in rules/2026.yaml; it blocks only plans whose
  state and local taxes exceed the $10,000 floor and that itemize.
