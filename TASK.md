# TASK: leftover income is spent, not silently invested (tasks S1-S4)
Follow CLAUDE.md. One task per commit, red-first, `make check` green (check exit code, never pipe). No push/deploy/restart/stash/pkill. SYNTHETIC data only; never touch live plans/DB.

## Why (Cory)
Today surplus cash (income minus taxes, contributions and spending) is silently deposited at year end into the first cash/taxable account (step.py ~1250-1325, `surplus_account_id`), and nothing in the UI says so. The brokerage's "Yearly contribution while working: 0" implies nothing goes in. Decision: "spend, all plans. No switch: the brokerage already has a field for extra investment while working. Spending rises to income minus taxes and contributions, the full leftover. It must be explicit, not implied. That lets me see real numbers if I put more toward investments."

## Cory's rules (final, supersede anything above)
1. The entered spending budget applies to NON-working years; while working it is the floor: when the year's income after tax and contributions is below it, withdrawals cover the gap as today.
2. While working, the leftover (income after tax, contributions, planned spending) is SPENT, shown as extra spending. Investing more = a yearly contribution on an account. Nothing is invested implicitly.
3. After retirement, surplus (RMD/pension/bracket-fill excess above spending) is SPENT by default, not deposited.
4. Property/home sale proceeds are spendable cash in the year of sale by default (no auto-deposit, no target default). An explicit per-sale option "Reinvest proceeds in: [account]" (the existing `sale_proceeds_to`, now None = spend) and optionally a percentage or amount to reinvest.
5. Roth conversions get an explicit option "Pay the conversion tax from: withdrawals (today) | this year's spending leftover while working" (extend `ConversionSpec`; while working the leftover pays the tax before anything is spent; if short, withdrawals cover the rest).
6. EVERY reinvestment is explicit like Social Security reinvestment: a plan-level setting "Reinvest surplus" (default off) with a target account, applying to non-working years (and working years only through contributions), plus per-sale and SS options. Anything that moves money into an account because of one of these options must be reported.
7. Outputs: projection table columns "Leftover spent", "Surplus spent (retired)", "Reinvested" (with source labels: surplus / sale proceeds / Social Security / conversion-tax savings) and totals in the summary; trace lines name each movement. Overview/Plan summary state the rule and yearly amounts. Every UI control for these options has a plain label and help text; nothing implied.
8. Retired-year surplus spent by default is reported as extra spending, the same "Surplus spent" figure as working-year leftover (one concept: "Extra spending from surplus").
9. Target accounts for sale-proceeds reinvestment (home and properties) and for "Reinvest surplus" are LIMITED to brokerage (taxable) and cash accounts; the UI lists only those and the model rejects others (red-first validation test).
10. ACCEPTANCE SCENARIO (must be an automated engine test AND a documented example in README): synthetic household, one person working on 40k wages, a 100k brokerage balance (e.g. inherited), planned spending 50k, no contributions. Expect: the brokerage covers the 10k gap each year (declining by the gap plus nothing added). Variant B: wages rise to 60k: brokerage balance then GROWS but only from its own 100k start through market growth, with NO deposits (assert deposits == 0 and balance == compounded start, within tax effects), and extra spending equals income minus tax minus planned spending. Variant C: same as B with a yearly contribution to the brokerage (e.g. 5k) or "Reinvest surplus" on: the brokerage shows exactly that added, in the Reinvested column, and extra spending falls by the same amount. Assert A, B, C numbers.

Apply to ALL plans (schema bump + migration: existing sale_proceeds_to None now means spend, surplus_account_id kept only when the user had set it, mapping it to the new explicit "Reinvest surplus" setting). Results change by design; note it.

## S1 engine
While a person is working (use the existing working-year logic), the year's leftover after tax, contributions (incl. brokerage/cash contributions from pay) and the planned spending is NOT deposited: it is reported as extra spending ("discretionary leftover spent") in that year. Spending shown/used in the row = planned spending + leftover. Contributions the user enters (any account, incl. taxable "Yearly contribution while working") still reduce the leftover. Non-working surplus follows rules 3 and 6 above. Apply to ALL plans (schema bump, migration: none needed beyond a version bump; results change by design). Add row field `leftover_spent`. Do not change other engine behaviour. Withdrawals unaffected. Red-first tests: a synthetic working household with leftover >0 has leftover_spent == old surplus, surplus_deposited 0 while working, balances lower than before by the deposit; a taxable contribution of X reduces leftover_spent by X and raises that account by X; retired year unchanged. Update `scripts/equiv_hashes.py` expectations only if it hardcodes anything; document intentional hash change in docs/PERFORMANCE.md note. Commit: `feat(engine): spend leftover income while working instead of depositing it`

## S2 API/outputs
Expose `leftover_spent` and `surplus_deposited` in projection rows, summary totals (`lifetime_leftover_spent`), recommend/levers unaffected except they run the new engine. Commit: `feat(api): report leftover spent and deposited surplus`

## S3 UI, explicit everywhere
- Projection table: columns "Leftover spent" (working years) and "Surplus invested" with plain tooltips.
- Overview/Plan summary line: "While working, income left after tax, contributions and planned spending (about $X a year) is spent. To invest more, enter a yearly contribution on an account."
- Account form: under taxable/cash "Yearly contribution while working" help text: "This is the only way money from your pay is invested. Anything not contributed here or to another account is spent." Do the same in help.ts for every contribution field.
- Budget and Market spending note: say planned spending is a floor and leftover while working is added automatically.
- Anywhere text says surplus/leftover goes to an account, state it plainly (search web/src for surplus, deposit, reinvest). Commit: `feat(ui): state plainly where leftover income goes`

## S1b options (engine+api+ui, one commit each: `feat(engine): explicit reinvest options for surplus, sales and conversion tax`, `feat(ui): reinvest and conversion-tax options`)
Implement rules 3-6 with red-first tests (retired surplus spent; reinvest setting deposits and reports; sale spends by default and reinvests when set; conversion tax paid from working leftover; everything appears in rows/summary).

## S4 docs + audit
README/BRIEF: the rule, and an "Implicit money movements" audit section listing every place money is deposited or moved without a user field: (1) post-retirement surplus to first cash/taxable (`surplus_account_id`), (2) property sale proceeds to `sale_proceeds_to` default first taxable, (3) Roth-conversion tax paid from withdrawals, (4) SS reinvest only when the checkbox is on, (5) bracket-fill `fill_beyond_need` excess. Verify each by reading step.py and correct the list. Surface each one in the UI near its control if not already. Commit: `docs: leftover rule and implicit money movements`
Final report: files, what changed, how results move on a synthetic plan, anything unverified.
