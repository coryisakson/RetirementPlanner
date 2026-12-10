# Claim at 62 and reinvest

How the plan-level "Claim as early as possible (Age 62) and invest 100%" setting works, what it compares, and what it does not model. Back to the [README](../README.md).

Plan checkbox (plan checkbox `ss_claim_early_reinvest`, schema 16, exclusive with
never-claim; no brokerage or cash account needed): everyone with a PIA
is projected as claiming at 62y0m (the saved claim ages are kept and shown locked in the form;
a benefit already being received is unchanged). The benefit is taxed as usual but not spent. The
amount invested each year is the benefit paid (after the earnings test) minus the tax it causes:
the year's federal and local income tax with the benefit in income, minus the same year's taxes
with it left out (same other income and withdrawals). That net is deposited at year end in its
**own taxable account**, `ss-reinvest` ("Social Security reinvestment"), which the projection adds
(the saved plan does not change; the account shows in the balances and year table). Basis rises
by the deposit; growth, yields and tax drag are those of a taxable account. **Ring-fence:** every
withdrawal policy (baseline, pre-tax first, proportional, bracket fill, ACA cap fill) draws it
after every other account, penalized pre-tax and Roth money included, and only for what they
cannot cover (the last resort); it is never a bracket-fill, gain-harvest or Roth-conversion
source, and surplus cash never goes into it. A last-resort sale realizes gain or loss on the
average-cost basis like any taxable account. It is part of the gross estate and gets the normal
step-up at death. Without the ring-fence the default order (taxable first) sold the whole
balance every year once the household's own brokerage was gone, so the money never compounded.
**Asset mix** (`ss_reinvest_asset_mix`, schema 17, form field shown while the box is ticked): blank
mirrors the plan's first taxable account (its mix and its yields), or 60% stocks / 40% bonds if
the plan has none; otherwise stocks % with the rest in bonds. The spending need is met from the
other accounts by the normal withdrawal order.
The year's trace has an `ss_reinvest` step: gross benefit, earnings-test withheld, tax caused,
net reinvested. The **earnings test** applies only while this is on: under full retirement age
$1 is withheld per $2 of wages over the annual exempt amount; in the year FRA is reached $1 per
$3 over the higher amount, counting wages before the FRA month (the year's wages prorated by the
months before it). Amounts come from `rules/<year>.yaml` (`social_security.earnings_test_exempt`).
The Strategies output has a **comparison** against the baseline (the plan's own claim ages, the
benefit spent): total portfolio at your age 75, 85 and 95 (n/a past the plan's end), year by
year, lifetime federal tax and shortfall years, and "of which reinvested Social Security" (the
`ss-reinvest` balance at 75/85/95, inside the totals). The **breakeven age** is the first age at which
claiming at 62 and reinvesting is at or ahead of the baseline, counted from the first year the two
plans differ; the age at which the baseline overtakes it is shown beside it.
Limits: withheld benefits are lost (the recalculation at FRA that credits them is not modelled,
so the early claim is conservative); the deposit lands at year end, so it earns no growth in
the year it is paid; spousal and family-maximum benefits are not modelled; a survivor's own-benefit
withholding is taken off the survivor benefit they receive; no stored-version variant of
the comparison.
While the setting is on, claiming is locked to 62, so every claim-age tool is not applicable
with the reason "claim age is locked to 62 by the early-claim setting" (as with never-claim):
the claiming-age lever, the claiming comparison and cumulative series (no rows), the
recommender's Social Security candidates, and the Roth optimizer (`optimize_claiming` is
ignored and the reason is shown). The comparison chart plots three series: the two totals and a
dashed "of which reinvested Social Security" line (the `ss-reinvest` balance, 0 when absent).
