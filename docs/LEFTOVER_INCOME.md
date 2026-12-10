# Leftover income: spent unless you say otherwise

Where cash goes when income exceeds spending, and every place money moves into an account. Back to the [README](../README.md).

Nothing is invested implicitly. Every deposit into an account comes from a field you filled in, and
every one is reported (projection columns "Leftover spent", "Surplus spent" and "Reinvested", the
trace, and the summary totals `lifetime_leftover_spent`, `lifetime_surplus_spent` and
`lifetime_reinvested`).

- **While someone works**, the income left after tax, contributions and planned spending is
  *spent* and shown as extra spending ("Leftover spent"). The entered spending is a floor: when
  income after tax and contributions is below it, withdrawals cover the gap. To invest more, enter a
  yearly contribution on an account.
- **When nobody works**, a surplus (RMD, pension or bracket-fill cash above spending and tax) is
  spent ("Surplus spent") unless the plan setting **Reinvest surplus** is on, which deposits it in
  the brokerage (taxable) or cash account you pick.
- **Property and home sales**: the net proceeds are spendable cash in the sale year unless the sale
  names an account under **Reinvest proceeds in** (brokerage or cash only), optionally a share of
  the proceeds.
- **Social Security**: reinvested only with "Claim at 62 and invest" ticked.
- **Roth conversions**: **Pay the conversion tax from** the working-year leftover (default: while
  someone works, this year's leftover pays the tax first and withdrawals cover only what is
  short) or from withdrawals (choose it for years with no leftover). Years nobody works always
  use withdrawals.

## Worked example (the acceptance test, `tests/test_acceptance_leftover.py`)

One person working, a 100,000 brokerage balance (say inherited), planned spending 50,000, no
contributions, 2026 federal rules, single filer.

| Case | Wages | What happens |
| --- | --- | --- |
| A | 40,000 | Income after tax is below the budget: the brokerage pays the gap each year (about 10,000, tax included). Nothing is deposited or spent beyond the plan. |
| B | 60,000 | Income after tax (54,977 in year one) exceeds the budget: the leftover (4,977) is spent as "Leftover spent", nothing is deposited, and the brokerage only compounds from its own 100,000 start (at 5%: 105,000, 110,250, ...). |
| C | 60,000 and a 4,000 yearly brokerage contribution | The brokerage gains exactly 4,000 a year (a contribution; "Reinvested" counts only surplus, sale proceeds and Social Security) and the leftover spent falls by the same 4,000. |

(C uses 4,000 rather than 5,000 because the leftover at 60,000 of wages is about 4,977; a larger
contribution would be partly paid by withdrawals.)

## Implicit money movements (audit)

Read from `engine/planner_engine/step.py` (`step_year`, "7. end balances") and
`projection/run.py`. Each place the engine moves money into an account without it being a yearly
contribution, and what controls it now:

1. **Surplus after retirement** (`surplus_account_id`): spent and reported by default; deposited
   only with *Reinvest surplus* (plan switch, target taxable/cash). Working years never deposit.
2. **Property and home sale proceeds** (`sale_proceeds_to`, `sale_reinvest_pct`): spent by default;
   deposited only when the sale names an account (taxable/cash, validated). Previously defaulted to
   the first taxable account.
3. **Roth-conversion tax**: paid by the working-year leftover by default (`tax_paid_from: "leftover"`, schema 23);
   `"withdrawals"` (Strategy, "Pay the conversion tax from") draws extra withdrawals instead. Years
   nobody works always use withdrawals. The conversion amount
   itself is a visible strategy setting.
4. **Social Security reinvestment**: only with the "Claim at 62 and invest" switch; the net benefit
   goes to its own ring-fenced account and is reported under "Reinvested" (source Social Security).
5. **Bracket fill "past the need"** (`fill_beyond_need`): the excess pre-tax draw is deposited in the
   first brokerage account. This is the one deposit that stays tied to its own checkbox (its label
   now says where the extra goes) and is reported as a surplus reinvestment.

Not money movements without a field: employer match and every contribution are explicit fields;
gain harvesting only raises basis (no cash); contributions larger than the leftover are funded by
withdrawals and stated in their help text. Existing plans are migrated (schema 22): results change
by design because surplus and sale proceeds that used to be deposited are now spent.
