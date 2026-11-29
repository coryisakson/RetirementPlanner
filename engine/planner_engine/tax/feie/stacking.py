"""Foreign Earned Income Tax Worksheet (Form 1040 line 16 with Form 2555): exclusion stacking.

The excluded income is not taxed, but the remaining income is taxed at the rates that would apply
if the excluded income were still included: tax(taxable income + exclusion) - tax(exclusion).
The exclusion and housing amounts themselves come from Form 2555 (`form2555.py`).
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.tax.capital_gains import PreferentialTax, qdcg_worksheet
from planner_engine.tax.common import ZERO, Frozen, positive
from planner_engine.tax.ordinary import regular_tax


class FeieStacking(Frozen):
    lines: dict[str, Decimal]  # FEITW lines 1-6
    capital_gain_excess: Decimal
    qdcg: PreferentialTax | None  # the (modified) QDCG worksheet used for line 4
    tax: Decimal  # line 6, exact (cents kept)


def feie_stacked_tax(
    *,
    taxable_income: Decimal,
    form_2555_amounts: Decimal,
    disallowed: Decimal = ZERO,
    qualified_dividends: Decimal,
    net_capital_gain: Decimal,
    status: FilingStatus,
    rules: TaxRules,
) -> FeieStacking:
    """2025 Form 1040 instructions, Foreign Earned Income Tax Worksheet and its footnote.

    `form_2555_amounts` is line 2a (Form 2555 lines 45 and 50, both spouses); `disallowed` is line
    2b ("itemized deductions or exclusions you couldn't claim because they are related to excluded
    income"); line 2c = 2a - 2b, not below zero. With qualified dividends or net capital gain, line
    4 uses the QDCG worksheet with line 1 = FEITW line 3; if the QDCG line 4 exceeds Form 1040 line
    15 (a "capital gain excess"), line 3 and then line 2 of the QDCG worksheet are reduced by the
    excess before completing it.
    """
    ln: dict[str, Decimal] = {"1": taxable_income, "2a": form_2555_amounts, "2b": disallowed}
    ln["2c"] = positive(form_2555_amounts - disallowed)
    ln["3"] = ln["1"] + ln["2c"]
    if taxable_income <= 0:  # "If Form 1040 line 15 is zero, don't complete this worksheet."
        return FeieStacking(lines=ln, capital_gain_excess=ZERO, qdcg=None, tax=ZERO)
    excess = ZERO
    qdcg: PreferentialTax | None = None
    if qualified_dividends > 0 or net_capital_gain > 0:
        excess = positive(qualified_dividends + net_capital_gain - taxable_income)
        gain = positive(net_capital_gain - excess)
        dividends = positive(qualified_dividends - (excess - (net_capital_gain - gain)))
        qdcg = qdcg_worksheet(
            taxable_income=ln["3"],
            qualified_dividends=dividends,
            net_capital_gain=gain,
            status=status,
            rules=rules,
        )
        ln["4"] = qdcg.tax
    else:
        ln["4"] = regular_tax(ln["3"], status, rules)
    ln["5"] = regular_tax(ln["2c"], status, rules)
    ln["6"] = positive(ln["4"] - ln["5"])
    return FeieStacking(lines=ln, capital_gain_excess=excess, qdcg=qdcg, tax=ln["6"])
