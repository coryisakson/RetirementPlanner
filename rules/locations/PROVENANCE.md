# Location profile provenance (step 9b)

Seed profiles in this folder are starting points the user copies into a plan and edits. Each
value is `{value, source, verified}` read from the cited official page on 2026-11-30, or `null`
with a `TODO(verify)` note. A null blocks only a run that reaches it (the 409 error names
`location:<id>.<path>`). Treatments marked `assumption` are modelling choices, not rules.

Not tax advice: these are parameter models, not the Italian or German tax codes (BRIEF section 4).

## User-provided values (2026-11-30)

Cory Isakson supplied these values on 2026-11-30. Each one is stored with
`source: "Provided by Cory Isakson 2026-11-30 (not independently verified)"`, `verified: 2026-11-30`,
a `cross_check` note and a `cross_check_url`. `estimate: true` marks an editable default. Where an
official page disagrees, the user's value is **kept** (it runs) and the leaf carries a
`todo: "TODO(verify) official source says ..."`; the API lists such values as `disputed` and the
UI shows them with a warning badge.

| Profile | Value (path) | Loaded | Cross-check (2026-11-30) |
|---|---|---|---|
| Sulmona | IRPEF 2026 (`local_tax.tables[0].schedule`) | 23% to 28,000; 33% to 50,000; 43% above | **Partly confirmed**: the 35% -> 33% change is read in L. 199/2025 art. 1 c. 3 (normattiva); 23% / 43% and the thresholds agree with secondary sources (ecnews.it, fiscomania.com, diritto.it); the consolidated art. 11 TUIR was not read on an official page |
| Sulmona | Addizionale regionale (`local_tax.surcharges[0].rate`) | 1.7% flat, **estimate** | **DISAGREES**: MEF table for Regione Abruzzo (published 28-GEN-26; L.R. 9/2025) is progressive: 1.67% to 28,000, 2.87% to 50,000, 3.33% above. TODO(verify) note on the leaf |
| Sulmona | Addizionale comunale (`local_tax.surcharges[1].rate`) | 0.8%, **estimate** | **DISAGREES**: MEF table for Sulmona (I804), 2025: 0.5% single rate, exempt up to 4,000 EUR of taxable income (entered "d'ufficio", not sent by the comune); no 2026 entry. TODO(verify) note on the leaf |
| Sulmona | IVAFE (`asset_taxes.financial_assets_rate`) | 0.2% | Agrees with secondary sources (2 per mille ordinary rate); the official text (DL 201/2011 art. 19 c. 20, since moved) was not read. Not modelled: 4 per mille for privileged-tax states |
| Sulmona | IVIE (`asset_taxes.foreign_property_rate`) | 1.06% | Agrees with secondary sources (0.76% -> 1.06% from 2024); official text (art. 19 c. 13, since moved) not read. Not modelled: the reduced main-home rate |
| Stuttgart | Pflegeversicherung (`health.components[2].rate`) | 3.6% | **Confirmed**: BMG (Stand 14 Sep 2026) "Seit dem 1. Januar 2025 betraegt der Beitragssatz 3,6 Prozent" |
| Stuttgart | Childless rate and age (`.childless_rate`, `.childless_from_age`) | 4.2% from age 23 | **Confirmed**: same BMG page (4,2 Prozent for Kinderlose; exempt "bis zur Vollendung des 23. Lebensjahres") |
| Stuttgart | Grundsteuer Hebesatz B (`asset_taxes.home_multiplier`) | 160% (1.60) | **Confirmed**: stuttgart.de FAQ (Stand 17.06.2026) "Seit 2025 gilt der neue Hebesatz von 160 Prozent" |

Model changes that came with these values:

- **Care insurance**: the profile's health section has a `childless` flag (a household fact the user
  ticks); a component's `childless_rate` replaces its rate for each person from
  `childless_from_age`.
- **Grundsteuer** is modelled the German way, not as a percentage of the value:
  tax = `home_base_amount` (the Grundsteuermessbetrag from the Finanzamt's Grundsteuermessbescheid,
  Grundsteuerwert x Steuermesszahl, EUR a year) x `home_multiplier` (Hebesatz). The Messbetrag is a
  user input per home; blank leaves the property tax **unknown**: the year row lists it in
  `unknown_costs` and it is left out of costs (never silently zero).
- Scenario `schema_version` 6: all new fields are optional; v5 plans read and project unchanged
  (their old Stuttgart copies keep the null care rate and still block until edited).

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
| Pflegeversicherung rate 3.6% / childless 4.2% from 23 | **user-provided** 2026-11-30, confirmed by BMG (see above); was null and blocked every Stuttgart run | BMG |
| Grundsteuer on a home in Stuttgart | **user-provided** Hebesatz 160% (confirmed, stuttgart.de) x the user's Messbetrag; blank Messbetrag = unknown, flagged | stuttgart.de |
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
| IRPEF 2026 brackets | **user-provided** 2026-11-30 (23/33/43%, 28k/50k); 33% read in L. 199/2025 art. 1 c. 3 | see above |
| Regional (Abruzzo) and municipal (Sulmona) IRPEF surcharges | **user-provided estimates** 1.7% / 0.8%; **official MEF tables disagree** (Abruzzo 1.67/2.87/3.33% by bracket; Sulmona 0.5% with 4,000 EUR exemption) | MEF fiscalita locale |
| 26% on financial income | verified (DL 66/2014 art. 3 c. 1); applying it to foreign interest/dividends is an **assumption** | normattiva |
| IVIE 1.06% / IVAFE 0.2% | **user-provided** 2026-11-30; agree with secondary sources; DL 201/2011 art. 19 c. 13 and 20 are marked abrogated (moved), current text not read | see above |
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
