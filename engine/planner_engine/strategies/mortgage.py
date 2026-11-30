"""Mortgage: monthly amortization and the payoff policies (BRIEF 3.3 item 3).

The schedule is monthly: interest = balance x annual rate / 12, rounded to the cent; principal =
payment - interest (the last payment clears the balance). Policies:
- keep: the contract payment until the remaining term ends;
- accelerate: the contract payment plus `extra_monthly` towards principal every month;
- payoff: as "keep" until January 1 of `payoff_year`, when the remaining balance is paid in one
  sum from `payoff_account_id` (a strategy withdrawal, so its tax and penalties apply).

Escrow (property tax and insurance collected with the payment) is a housing cost that continues
after the loan is gone; it is paid every year, start-year dollars, inflation-indexed. The
mortgage payment and escrow are added to the year's spending: the spending plan excludes them.

The projection deducts the year's interest on Schedule A (with the property tax in the SALT
limit), up to the acquisition-debt limit from the rules; the federal tax core keeps the larger of
the standard and itemized deductions, so the deduction only counts when itemizing wins.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from planner_engine.accounts.money import ZERO, Cents, cents
from planner_engine.tax.common import Frozen

MortgagePolicy = Literal["keep", "accelerate", "payoff"]
MORTGAGE_LABELS: dict[MortgagePolicy, str] = {
    "keep": "Keep the mortgage (contract payments)",
    "accelerate": "Accelerate: extra principal every month",
    "payoff": "Pay off in one sum in a chosen year",
}


class MortgagePlan(Frozen):
    balance: Cents  # principal owed on December 31 before the scenario's start year
    annual_rate: Annotated[Decimal, Field(ge=0, le=Decimal("0.3"))]
    monthly_payment: Cents  # principal and interest
    remaining_months: Annotated[int, Field(ge=1, le=600)]
    escrow_annual: Cents = ZERO  # property tax + insurance with the payment, start-year dollars
    escrow_property_tax: Cents = ZERO  # part of the escrow that is property tax (SALT)
    escrow_indexed: bool = True
    # Interest is deductible on Schedule A (a qualified residence loan, IRC 163(h)(3)).
    deductible: bool = True
    policy: MortgagePolicy = "keep"
    extra_monthly: Cents = ZERO
    payoff_year: int | None = None
    payoff_account_id: str | None = None

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.escrow_property_tax > self.escrow_annual:
            raise ValueError("escrow property tax is part of, so cannot exceed, the escrow")
        if self.policy == "accelerate" and self.extra_monthly <= 0:
            raise ValueError("accelerating needs a positive extra monthly payment")
        if self.policy == "payoff" and (self.payoff_year is None or not self.payoff_account_id):
            raise ValueError("a payoff needs the year and the account it is paid from")
        first = cents(self.balance * self.annual_rate / 12)
        if self.balance > 0 and self.monthly_payment <= first:
            raise ValueError("the monthly payment does not cover the first month's interest")
        return self


class MortgageYear(Frozen):
    year: int
    start_balance: Cents
    interest: Cents
    principal: Cents  # scheduled and extra principal from payments
    extra_principal: Cents
    payments: Cents  # interest + principal paid with monthly payments
    payoff: Cents  # lump sum paid on January 1 (policy "payoff")
    end_balance: Cents
    months_paid: int
    average_balance: Cents  # average month-start balance in the year (debt-limit test)


def amortize(plan: MortgagePlan, start_year: int, end_year: int) -> tuple[MortgageYear, ...]:
    """The yearly totals of the monthly schedule, from `start_year` to `end_year`."""
    balance = plan.balance
    months_left = plan.remaining_months
    rate = plan.annual_rate / 12
    out: list[MortgageYear] = []
    for year in range(start_year, end_year + 1):
        start = balance
        payoff = ZERO
        if plan.policy == "payoff" and plan.payoff_year == year and balance > 0:
            payoff, balance = balance, ZERO
        interest = principal = extra = ZERO
        months = 0
        balances: list[Decimal] = []
        for _ in range(12):
            if balance <= 0 or months_left <= 0:
                break
            balances.append(balance)
            i = cents(balance * rate)
            p = min(plan.monthly_payment - i, balance)
            if months_left == 1:
                p = balance  # the final payment clears what is left
            e = min(plan.extra_monthly, balance - p) if plan.policy == "accelerate" else ZERO
            interest += i
            principal += p + e
            extra += e
            balance -= p + e
            months_left -= 1
            months += 1
        out.append(
            MortgageYear(
                year=year,
                start_balance=start,
                interest=interest,
                principal=principal,
                extra_principal=extra,
                payments=interest + principal,
                payoff=payoff,
                end_balance=balance,
                months_paid=months,
                average_balance=cents(sum(balances, ZERO) / 12) if balances else ZERO,
            )
        )
    return tuple(out)


__all__ = ["MORTGAGE_LABELS", "MortgagePlan", "MortgagePolicy", "MortgageYear", "amortize"]
