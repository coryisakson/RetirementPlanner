"""Net investment income tax (IRC 1411, Form 8960)."""

from __future__ import annotations

from decimal import Decimal

from planner_engine.rules.models import FilingStatus, TaxRules
from planner_engine.tax.common import ZERO, Frozen, need, positive, show, whole_dollars


class NiitResult(Frozen):
    net_investment_income: Decimal  # Form 8960 line 12 (not below zero)
    magi: Decimal  # line 13
    threshold: Decimal  # line 14
    excess_magi: Decimal  # line 15 (not below zero)
    rate: Decimal
    tax: Decimal  # line 17, rounded half up to whole dollars
    rules: dict[str, str]


def net_investment_income_tax(
    *, net_investment_income: Decimal, magi: Decimal, status: FilingStatus, rules: TaxRules
) -> NiitResult:
    """Rate x the smaller of net investment income or MAGI over the threshold (Form 8960 line 17).

    MAGI is AGI plus the foreign earned income exclusion. There is no tax at MAGI equal to the
    threshold: only the amount over it counts.
    """
    niit = rules.federal.niit
    rate = need(niit.rate, "federal.niit.rate", rules.tax_year, "niit")
    threshold = need(niit.threshold, "federal.niit.threshold", rules.tax_year, "niit").get(status)
    nii = positive(net_investment_income)
    excess = positive(magi - threshold)
    return NiitResult(
        net_investment_income=nii,
        magi=magi,
        threshold=threshold,
        excess_magi=excess,
        rate=rate,
        tax=whole_dollars(min(nii, excess) * rate) if excess > 0 else ZERO,
        rules={"federal.niit.rate": show(rate), "federal.niit.threshold": show(threshold)},
    )
