# TASK: Sale of property and rental income (plan tasks K1-K5)

Follow the repo's CLAUDE.md. ONE approved change (five tasks, one commit each). Do ONLY these.

**PRIVACY: all tests and fixtures use SYNTHETIC scenarios only. Never read, copy, print or screenshot Cory's live plan data or database contents. Do not modify or delete saved plans or versions. Do not touch the live app or database. Invented figures only.**

## Why
`PropertyPlan.sold_year` / `HomePlan.sold_year` only stop property tax and drop the value from the estate; the sale itself (proceeds, capital-gains tax, where the cash goes) is not modelled, so selling a property makes its value vanish. `PropertyPlan.rented` is only a flag: no rental income, expenses or tax. Cory explicitly asked for both now.

## Design (decided; read the code for plumbing, follow existing patterns for one-time inflows, income streams, tax lines, trace steps)
### Sale (K1, K2)
- Fields on `PropertyPlan` and `HomePlan`: `purchase_basis: Cents | None` (cost basis in start-year dollars; None = the start `value`, i.e. no gain at start), `selling_cost_pct: Decimal 0..0.2 = 0.06` (agent/closing costs % of sale price), `sale_proceeds_to: str | None` (account id receiving net proceeds; None = the plan's first taxable account, else the synthetic ring-fence is NOT used; if no taxable/cash account exists, create nothing and fail validation with a clear message). Home only: `primary_residence: bool = True` for sec.121 exclusion (`exclusion` 250k single / 500k joint filers, simplest correct rule: exclusion applies if the home is the primary residence; do not model the 2-of-5-year test; document it). Properties are never excluded (sec.121 not applied; sec.1031 not modelled, say so).
- In the sale year (value indexed to the sale year as the existing value series does): price = indexed value; costs = price x selling_cost_pct; gain = price - costs - basis (basis NOT indexed; if gain < 0 no tax and no loss carryover, document); taxable gain after the sec.121 exclusion for the home. Long-term capital gain taxed through the SAME federal LTCG machinery as brokerage gains (stack on ordinary income, 0/15/20% brackets, NIIT, state tax on gains per the existing state rules; find how realized brokerage gains flow into tax and reuse that path, do not duplicate bracket math); it also raises MAGI (ACA/IRMAA/SS taxability) exactly like other realized gains. Unrecaptured sec.1250 gain / depreciation recapture: if rental depreciation is modelled (see below) the depreciation taken is taxed at a flat 25% max rate: implement as ordinary-rate-capped 25% on min(gain, depreciation taken) if the engine supports a preferential slice cheaply, else treat it as ordinary income and document the simplification.
- Net proceeds (price - costs - tax) go into `sale_proceeds_to` as a contribution in the sale year with basis = the net proceeds (cash/taxable). After the sale: no property tax, no rent, value 0 in the estate (already so). A sale year trace step `property_sale:<id>` lists price, costs, basis, exclusion, gain, tax, net proceeds, destination.
- Foreign properties (location profile with a different currency/country): keep USD as entered; foreign tax on the gain is NOT modelled; add a note line saying so.
- Home sold: the household needs somewhere to live is NOT modelled (document).

### Rental income (K3, K4)
- Fields on `PropertyPlan`: `monthly_rent: Cents = 0` (start-year dollars, indexed with `rent_growth: Decimal | None = None` None = inflation), `vacancy_pct: 0..1 = 0.05`, `rental_expenses_annual: Cents = 0` (maintenance, insurance, management; indexed with inflation; property tax is added automatically and is deductible), `depreciate: bool = True`, `depreciable_basis: Cents | None` (None = 0.8 x purchase_basis-or-value, i.e. building share), 27.5-year straight line (annual = basis/27.5, first and last years prorated by a simple full-year convention: state what you chose; stop when fully depreciated or sold). Rental only applies while `rented` is true and the property is not sold; rented=True with monthly_rent=0 behaves as before (no income, property tax now charged? CAREFUL: current behaviour is that a rented property is NOT charged property tax; KEEP that exact behaviour only when monthly_rent == 0 so old plans do not change; when monthly_rent > 0 property tax is charged and deducted as an expense).
- Net rental income = rent x 12 x (1-vacancy) - expenses - property tax - depreciation. Positive: ordinary income (Schedule E), it is NOT earned income (no payroll tax, no IRA/401k wage base) but is subject to NIIT for the passive owner (reuse the existing NIIT investment-income inclusion if there is one; document otherwise). Negative (loss): passive loss rules: allowed up to 25,000 against other income phasing out between MAGI 100k and 150k (use the existing MAGI of the prior year or current-year approximation the engine uses elsewhere; state which), the rest suspended and carried forward, released against future rental income or in the year of sale. Implement suspended-loss carryforward as a simple per-plan running balance. Keep it simple and documented; no real-estate-professional exception.
- The cash (rent minus expenses minus property tax, BEFORE depreciation which is non-cash) is household income in the cash-flow like other income: it reduces what must be withdrawn, and surplus follows the existing surplus rule. Rental income taxes are paid through the normal tax computation.
- Foreign-located rentals: income taxed US-only here, note line "foreign tax not modelled".
- Estate unchanged (market value, step-up wipes depreciation).

### UI and API (K5)
- `web/src/LocationPanel.tsx` (`PropertiesBlock` and the Home section): fields for the new settings in a collapsible "Sale" and "Rental" subsection per property (home: Sale only), with help text for each; `api.ts` types; the schema moves to 19 with `_v18_to_v19` per the module docstring (all new fields default so old plans are unchanged).
- Results: year table/trace shows sale and rental lines; notes explain simplifications. Add rental income and sale gain rows to the existing income/tax breakdown only if an obvious place exists; otherwise the trace is enough.

## Baseline
Branch `cc/property-sale-rental` from main (16d82c8, chart 0.0.26). Expected green: pytest 880, vitest 156, lint/types clean. Nothing deleted or weakened.

## Rules
- One task per commit, EXACT messages. Red first (failing test, run it, see it fail, implement; never `git stash`). Use `/opt/data/repos/RetirementPlanner/.venv/bin/python -m pytest` and `make check` (the repo `.venv` exists: never create a venv or pip install; never bare python). `make check` green before each commit; check its exit code, never pipe it. If the unified-diff context grows large, keep commits small.
- Do NOT push, deploy or restart anything; no `npm install`. Out of scope: sec.1031, depreciation of the home, Airbnb/short-term rental rules, foreign tax, olares/, version bumps.

## Steps
### K1 - model + schema 19
Fields, validation, `_v18_to_v19`, pinned schema tests relaxed to `>=` style. Commit: `feat: property sale and rental settings (schema 19)`
### K2 - sale
Implement the sale, tax and proceeds. Tests (synthetic): hand-computed gain/costs/tax (use a simple filer with known ordinary income and the real bracket tables, state the arithmetic), home with sec.121 exclusion (gain below exclusion = no tax; above = excess taxed), loss = no tax, proceeds land in the destination with basis, property tax stops, estate excludes it, MAGI effect appears in the sale year, no destination account = validation error, flag/unchanged: properties without sale fields give identical results. Commit: `feat: sale of property and home with capital-gains tax and proceeds`
### K3 - rental income
Implement rent, vacancy, expenses, property tax, depreciation, passive loss limit with carryforward and release on sale, depreciation-recapture rule at sale (K2 hook). Tests: hand-computed net rent/depreciation/tax year, loss limited and carried then released, depreciation stops at fully depreciated or sale, recapture at sale, rented with monthly_rent=0 identical to base (no property tax, no income), cash flow reduces withdrawals. Commit: `feat: rental income with depreciation and passive-loss limits`
### K4 - results/trace/notes
Trace lines, notes, API fields for sale and rental if the response models need them. Tests. Commit: `feat: show sale and rental lines in the results`
### K5 - UI + docs + validation
UI fields, api.ts, component tests; README/BRIEF (document every simplification above). Full `make check`. Commit: `feat: property sale and rental fields in the location panel`

## Dual-run proof (required)
`git worktree add` base 16d82c8 into scratch (never stash). Same synthetic scenarios WITHOUT any new fields set (one home+timeline, one no-home, one with a rented property at rent 0 and a sold_year property): base vs branch full dump hash/length. Report the method; remove the worktree. NOTE: a property with `sold_year` and no proceeds config now sells at its indexed value into the first taxable account: this is an intended change, so for the dual-run use only scenarios WITHOUT sold_year, and list in the report exactly how existing sold_year plans change (they now receive proceeds; confirm with one example).

## Acceptance
1. Sale: price, costs, gain, sec.121, LTCG tax via the existing machinery, proceeds into the account with basis. 2. Rental: net income taxed, depreciation, passive loss limit + carryforward, recapture. 3. Old plans unchanged except sold_year plans (documented). 4. Schema 19 migration. 5. UI fields. 6. `make check` exit 0, counts at or above baseline. 7. Diff only in engine, api scenario_schema, web LocationPanel/api/tests, tests/, README/BRIEF (+TASK.md); no olares/. 8. No live data touched; no push/deploy/restart/stash. 9. Final report incl. every simplification and every existing test changed.
