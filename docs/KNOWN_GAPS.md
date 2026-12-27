# Known gaps

Open items. None of them is silently assumed; each is flagged in the trace, blocked by a null, or listed here. Back to the [README](../README.md).

Open items collected from steps 2-12. None of them is silently assumed; each is flagged in the
trace, blocked by a null, or listed here.

- **Rules (null or to re-check):** the RMD applicable age for owners born in 1959 (final regs
  reserve it); the 2026 SALT limit; the SEPP fixed-annuitization mortality table; the Tax Table uses
  the 2025 layout until the 2026 Pub. 1040 is out; FEIE housing limits hold only the German rows.
- **Tax core not modelled:** the OBBBA IRC 68 itemized limit (flagged only), capital loss carryover,
  the dependent standard deduction, Form 8606 nondeductible IRA basis, Roth IRA income and IRA
  deduction phase-outs, the Joint and Last Survivor table, the April-1 first-RMD delay and the
  missed-RMD excise, SEPP recapture interest, the SS earnings test and family maximum.
- **Health costs (schema 26, [HEALTH_COSTS.md](HEALTH_COSTS.md)):** the ACA premium less the credit,
  Medicare Part B and IRMAA are charged to cash; employer and extra premiums and out-of-pocket are
  entered by phase. Open: the Part D plan premium has no rule value (enter it as the 65+ extra
  premium; only its IRMAA adjustment is computed); an HSA does not pay premiums (it may pay Medicare
  Parts A/B/C/D premiums after 65, not Medigap, ACA or employer premiums: IRC 223(d)(2)(C), IRS Pub.
  969; the circular ACA/withdrawal loop is why it is left out); a year with a location health cost
  (percent of income, fixed, by age) skips the computed ACA and Medicare charges instead of netting
  them; the phase is by calendar age (65 and over from the year of the 65th birthday, not the
  Medicare month); location health estimates are rough national or state averages with gaps (no US out-of-pocket figure).
  Plans saved before schema 26 project with the new charge (a dismissible notice says so), and the
  sample plan, whose 105,000 of spending was set before it, now runs short in its last years.
- **Cliffs:** cliff costs (the subsidy the cliff takes, IRMAA surcharges) are reported, and the
  premiums behind them are charged (see Health costs); IRMAA MAGI adds Form 2555 line 45
  but not line 50; a missing prior-year IRMAA MAGI is assumed tier 0 (flagged); Medicaid
  non-expansion parent groups and work requirements are not modelled.
- **Locations:** the Abruzzo and Sulmona surcharges are user-provided flat rates that disagree with
  the MEF tables (kept, marked TODO(verify)); Sulmona's population vs the 7% regime limit, Roth
  treatment abroad and the 2027 TUIR recodification are open; the Italian succession tax is null;
  the foreign tax credit is one pro-rata limit.
- **Tax home and housing costs:** a plan's `location` covers the years before the first timeline
  entry (with no timeline it is one entry with no end), so its state income tax and the home's
  property tax are charged there. Two entries starting in the same year are rejected (entries run
  until the next one starts, so that is the only possible overlap). This was already rejected
  before (only the message is new), so no saved plan can hold an overlap. The home's property tax is charged every
  owned year at its own location; while living elsewhere there is no homeowner exemption, and a
  profile with no rate leaves it unknown, not zero. An escrow property tax (with a home) replaces
  the calculated one. After payoff the escrow's tax and insurance continue as ownership costs
  (nothing new: they never stopped). Still open: escrow and payments after a home sale are
  unchanged (Ho3b), insurance outside escrow, HOA and upkeep have no field, and an escrow without
  a home is not tied to any location.
- **Properties at death:** every property owned at a death (not sold on or before that year;
  rented ones count) is in the estate at its indexed MARKET value (never the assessed value), like
  the home: half to the surviving spouse at a first death (marital deduction), all to the heirs at
  the last. Real estate gets a step-up in basis (IRC 1014), so heirs owe no income tax on the
  gain; each death event notes "Properties: ... passes with step-up". A property sold before the
  death is out of the estate; its net proceeds are in the receiving account instead (see Property
  sale). Values are USD as entered (no FX).
- **Property sale (schema 19):** with a `sold_year` the home or property is sold that year at its
  indexed value. Selling costs (`selling_cost_pct`, default 6%) come off the price; the gain is
  price - costs - cost basis (`purchase_basis`, today's dollars and NOT indexed; blank = the start
  value, so only growth is gain). The taxable gain is long-term capital gain through the year's
  ordinary federal computation (stacked on ordinary income, 0/15/20%, NIIT, state tax, ACA/IRMAA/
  Social Security MAGI), exactly like gains realized in a brokerage account. The net proceeds
  (price - costs - the tax the gain causes, i.e. the year's tax with the sale minus without it)
  are deposited at year end into `sale_proceeds_to` (default: the first taxable, else the first
  cash account; a plan with neither and a sale year is rejected) with basis equal to the amount.
  The sale price is not available to that year's spending (like reinvested Social Security).
  Existing plans with a `sold_year` and no sale settings therefore now receive the proceeds (they
  used to vanish). Simplifications: a loss is not deductible and is not carried over; the IRC 121
  exclusion ($250,000, $500,000 joint, `rules/2026.yaml` `federal.home_sale_exclusion`) applies to
  a home whose `primary_residence` is on, with no 2-of-5-year test, no partial exclusion and no
  surviving-spouse 2-year rule (QSS uses $250,000); a property never gets the exclusion and IRC
  1031 exchanges are not modelled; a foreign-located property is kept in USD and foreign tax on
  the gain is NOT modelled (a note line says so); a sold home leaves the household with nowhere to
  live in the model (no replacement housing cost). Trace step `property_sale:<id>`.
- **Rental income (schema 19):** a property with `rented` on and `monthly_rent` above 0 (and not
  sold) is rented: rent x 12 (indexed with `rent_growth`, default inflation) less vacancy
  (`vacancy_pct`, default 5%), less `rental_expenses_annual` (indexed with inflation), less its
  property tax (now charged, and a Schedule E expense instead of Schedule A) and less
  depreciation, is the net rental income (trace `rental:<id>`). With `monthly_rent` 0 the old
  behaviour stays: no income, no expenses and no property tax. The net is ordinary income
  (Schedule E, not earned income: no payroll tax, no IRA/401(k) wage base) and net investment
  income for NIIT (passive owner, no real-estate-professional exception). The cash (rent less
  vacancy and expenses; property tax comes in as a local cost, depreciation is not cash) is
  household income that reduces withdrawals, and any surplus follows the usual surplus rule.
  Depreciation: straight line over 27.5 years (`federal.rental_recovery_years`) on
  `depreciable_basis` (default 80% of the purchase basis or value, the building share), FULL-YEAR
  convention (a whole year in every rented year, no mid-month proration; the last year takes what
  is left); the clock starts in the plan's start year, depreciation taken before is unknown.
  Passive losses (IRC 469(i), `federal.passive_loss`): all rentals are one activity; a net loss is
  allowed up to $25,000, less 50% of MAGI over $100,000 (the PRIOR year's MAGI from the
  projection; the first year uses the entered prior MAGI, else the year's wages and pensions);
  the rest is suspended in one running balance, used against later net rental income and released
  in full in the year the last rented property is sold (trace `rental_passive`). At sale the
  depreciation taken lowers the basis and that much of the gain (unrecaptured section 1250 gain)
  is taxed as ORDINARY income: the engine has no 25% preferential slice, so the tax is overstated
  where the 25% cap would bind. State and local tax sees positive rental income and the recapture
  as interest and dividends (the profiles have no rental type). Foreign-located rentals are taxed
  US-only (a note says foreign tax is not modelled). The estate is unchanged: market value with a
  step-up, which wipes the depreciation. Home depreciation (home office, etc.) is not modelled.
- **Assessed ratio:** `assessed_ratio` (schema 18, default 1, 0 < ratio <= 1.5) scales the tax base
  of a property (rate x value x ratio, no exemption) and of the home. On the home the ratio comes
  first, then the homeowner exemption (Idaho: 50% of the assessed value, capped) and the
  foreign-property (IVIE) rate; a Messbetrag-based tax (Grundsteuer) does not read the value.
- **Inheritance:** heirs' state tax, estate tax treaties and 691(c) relief are not modelled;
  overlapping inheritance events are taxed per heir independently.
- **Optimizer and comparison:** objectives are in nominal dollars (no discounting); the joint search
  seeds other settings with uniform levels only; there is no "cancel job" endpoint for the
  optimizer, Monte Carlo or recommendation runs.
- **Monte Carlo:** tax rules stay indexed at the inflation assumption, not each path's inflation;
  FX before 1951 is flat; VPW defaults are unverified assumptions; the MC parameter matrix has no UI
  editor (API only); a full result is about 3 MB.
- **Recommendations (12b):** coordinate search can miss interactions between decisions (more passes
  help); for plans with the in-plan Roth conversion box ticked, after-tax 401(k) money is assumed
  converted to Roth every year (after the year's contributions and required distributions, before
  growth; basis tax-free, earnings ordinary income that year; the result is designated Roth, so
  RMD-exempt), with no separate in-service rollover event, no plan-specific conversion limits, and
  no row in the Show-math table for a year without contributions; unticked plans keep the money
  taxable on withdrawal (the plan card warns when after-tax money is on but conversion is off, with
  a one-click enable; the default stays off, and saved plans are never changed); the card also
  says when the contribution limits (415(c) cuts after-tax money first, then the match) applied
  less than you entered in the last run; after-tax contributions are paid from household cash
  flow, and in a year with no surplus the default withdrawal order sells brokerage to cover
  them; traditional IRA contributions are not offered (deduction limits
  are not modelled); one allocation and one spending strategy apply to the whole plan (the spending
  settings are shown per location in its currency); per-location conversion candidates use bracket
  fill levels only, and the optimizer is not run inside the search (refine with it afterwards);
  success rate on 100 paths has a sampling error of a few points, which is why close calls are
  flagged.
- **Deploy:** the Docker image build is checked by CI, not in every development session.
- **Alternative holdings (schema 24):** see [Alternative holdings](ALTERNATIVE_HOLDINGS.md). Not
  modelled: staking and mining income; wash-sale rules for crypto (not applied today, and the law
  may change); the personal-use loss rules; short-term holding periods (every sale is long-term);
  metals inside IRAs; crypto ETFs and funds (spot Bitcoin and the like); valuation uncertainty (the
  value is your own estimate and a sale may bring in less); history for these assets (the bundled
  data has none, so every run uses assumptions); and the fat-tail crash risk, which a single
  volatility number understates. With the foreign earned income exclusion a collectibles gain loses
  its 28% cap.
