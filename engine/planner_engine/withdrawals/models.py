"""Spending-strategy settings, saved with the plan (`SpendingPlan.strategy`, schema 8).

All amounts are start-year dollars (indexed by inflation), all rates fractions. Every value is
a user assumption; the defaults are the usual published versions of each rule where one exists
(the 4% rule, Guyton-Klinger's 20% guardrails and 10% adjustments) and otherwise illustrative.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.money import Cents, Share
from planner_engine.tax.common import Frozen

SpendingKind = Literal[
    "fixed",  # the plan's spending, indexed (before step 12; the default)
    "fixed_real",  # 4% rule: rate x the first year's portfolio, then inflation-adjusted
    "constant_percent",
    "buckets",
    "guardrails",
    "floor_ceiling",
    "vpw",
    "rmd",
    "essentials",
]
SPENDING_KINDS: tuple[SpendingKind, ...] = (
    "fixed",
    "fixed_real",
    "constant_percent",
    "buckets",
    "guardrails",
    "floor_ceiling",
    "vpw",
    "rmd",
    "essentials",
)

Pct = Annotated[Decimal, Field(ge=0, le=1)]


class SpendingStrategy(Frozen):
    kind: SpendingKind = "fixed"
    # First year the strategy sets spending; before it the plan's fixed spending applies.
    # None: the first year nobody in the household works.
    start_year: int | None = None
    # fixed_real, buckets, guardrails: first-year rate of the portfolio (or `initial_amount`);
    # constant_percent and floor_ceiling: the rate each year.
    rate: Annotated[Decimal, Field(gt=0, le=1)] = Decimal("0.04")
    initial_amount: Cents | None = None  # start-year dollars, instead of rate x portfolio
    # Guardrails (Guyton-Klinger): cut when the current rate is above the initial rate by more
    # than `upper_guardrail` (as a share of it), raise when below by more than `lower_guardrail`.
    upper_guardrail: Pct = Decimal("0.20")
    lower_guardrail: Pct = Decimal("0.20")
    cut: Pct = Decimal("0.10")
    raise_by: Pct = Decimal("0.10")
    skip_inflation_after_loss: bool = True
    no_cut_final_years: Annotated[int, Field(ge=0, le=60)] = 15
    # Floor and ceiling on the rate x portfolio amount (start-year dollars; None: no bound).
    floor: Cents | None = None
    ceiling: Cents | None = None
    # VPW: annuity payment over the years to `final_age` at the mix's expected real return.
    stock_return: Annotated[Decimal, Field(ge=-0.5, le=0.5)] = Decimal("0.05")
    bond_return: Annotated[Decimal, Field(ge=-0.5, le=0.5)] = Decimal("0.019")
    final_age: Annotated[int, Field(ge=60, le=120)] = 100
    stock_share: Share | None = None  # None: the portfolio's stock share that year
    # Buckets: cash and bond buckets hold this many years of spending; the rest is growth.
    cash_years: Annotated[Decimal, Field(ge=0, le=20)] = Decimal(2)
    bond_years: Annotated[Decimal, Field(ge=0, le=30)] = Decimal(6)
    refill: Literal["after_up_years", "annual"] = "after_up_years"
    # Essentials vs discretionary (start-year dollars). Discretionary spending is cut by
    # `discretionary_cut` in a year the portfolio (real) is below `threshold` x its real value
    # when the strategy started.
    essentials: Cents = Decimal(0)
    discretionary: Cents = Decimal(0)
    threshold: Pct = Decimal("0.75")
    discretionary_cut: Pct = Decimal("0.50")

    @model_validator(mode="after")
    def _bounds(self) -> Self:
        if self.floor is not None and self.ceiling is not None and self.floor > self.ceiling:
            raise ValueError("the spending floor is above the ceiling")
        if self.kind == "essentials" and not (self.essentials or self.discretionary):
            raise ValueError("enter essential and discretionary spending")
        return self

    def describe(self) -> str:
        k = self.kind
        if k == "fixed":
            return "fixed spending (the plan's amount, indexed)"
        if k == "fixed_real":
            first = f"${self.initial_amount:,.0f}" if self.initial_amount else f"{self.rate:.2%}"
            return f"fixed real ({first} of the first year's portfolio, then inflation-adjusted)"
        if k == "constant_percent":
            return f"constant {self.rate:.2%} of each year's portfolio"
        if k == "buckets":
            return (
                f"buckets ({self.cash_years} years cash, {self.bond_years} years bonds, refill "
                f"{'after up years' if self.refill == 'after_up_years' else 'every year'})"
            )
        if k == "guardrails":
            return (
                f"guardrails (initial {self.rate:.2%}, cut {self.cut:.0%} above "
                f"+{self.upper_guardrail:.0%}, raise {self.raise_by:.0%} below "
                f"-{self.lower_guardrail:.0%})"
            )
        if k == "floor_ceiling":
            return f"{self.rate:.2%} of the portfolio between a floor and a ceiling"
        if k == "vpw":
            return f"VPW to age {self.final_age}"
        if k == "rmd":
            return "RMD-based (portfolio / IRS life-expectancy divisor)"
        return "essentials vs discretionary"
