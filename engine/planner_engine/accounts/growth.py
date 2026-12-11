"""One year of investment return on an account, applied to each sub-balance at the account's rate.

The rate is the year's total return, supplied by the caller (an `AccountReturns`). Flows are
treated as happening before growth, so the rate applies to the balance after the year's
contributions and withdrawals. Each sub-balance is rounded to the cent once a year.

Taxable side effects: cash growth is taxable interest; a brokerage account's `dividend_yield` of
that balance is paid as dividends (ordinary, of which `qualified_dividend_share` is qualified),
reinvested and added to basis; its `realized_gain_yield` is realized as long-term capital gain each
year (Schedule D line 15), likewise reinvested and added to basis; the rest of its return is
unrealized. Growth inside IRAs, plans and HSAs goes to earnings (Roth and after-tax) or to the
pre-tax balance.
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.accounts.models import (
    Account,
    AlternativeAccount,
    CashAccount,
    EmployerPlan,
    Hsa,
    RothIra,
    TaxableAccount,
    TraditionalIra,
)
from planner_engine.accounts.money import ZERO, Cents, cents
from planner_engine.tax.common import Frozen, TraceEntry


class GrowthRecord(Frozen):
    account_id: str
    rate: Decimal
    growth: Decimal  # change in value from investment return
    interest: Cents  # taxable interest (cash)
    dividends: Cents  # ordinary dividends (brokerage), qualified included
    qualified_dividends: Cents
    realized_gains: Cents  # long-term gains realized inside the account (Schedule D line 15)
    trace: TraceEntry


def grow(account: Account, rate: Decimal) -> tuple[Account, GrowthRecord]:
    if rate < -1:
        raise ValueError("a return below -100% is not possible")
    interest = dividends = qualified = realized = ZERO
    updated: Account
    if isinstance(account, CashAccount):
        interest = max(cents(account.balance * rate), -account.balance)
        updated = account.model_copy(update={"balance": account.balance + interest})
        interest = max(interest, ZERO)
    elif isinstance(account, TaxableAccount):
        g = max(cents(account.balance * rate), -account.balance)
        dividends = cents(account.balance * account.dividend_yield)
        qualified = cents(dividends * account.qualified_dividend_share)
        realized = cents(account.balance * account.realized_gain_yield)
        updated = account.model_copy(
            update={
                "balance": account.balance + g,
                "cost_basis": account.cost_basis + dividends + realized,
            }
        )
    elif isinstance(account, AlternativeAccount):
        # No dividends, interest or realized gains: all of the return is unrealized appreciation.
        g = max(cents(account.balance * rate), -account.balance)
        updated = account.model_copy(update={"balance": account.balance + g})
    elif isinstance(account, (TraditionalIra, Hsa)):
        g = max(cents(account.balance * rate), -account.balance)
        updated = account.model_copy(update={"balance": account.balance + g})
    elif isinstance(account, RothIra):
        g = max(cents(account.total * rate), -account.total)
        updated = account.model_copy(update={"earnings": account.earnings + g})
    else:
        assert isinstance(account, EmployerPlan)
        pre = max(cents(account.pre_tax * rate), -account.pre_tax)
        roth = max(cents(account.roth_total * rate), -account.roth_total)
        after = max(cents(account.after_tax_total * rate), -account.after_tax_total)
        updated = account.model_copy(
            update={
                "pre_tax": account.pre_tax + pre,
                "roth_earnings": account.roth_earnings + roth,
                "after_tax_earnings": account.after_tax_earnings + after,
            }
        )
    growth = updated.total - account.total
    # Built without re-validation: this runs for every account on every solver trial, and every
    # field is already a `Decimal` computed above (the cent amounts through `cents`, never negative
    # where `Cents` requires it), so validation could only copy the values.
    lines = {
        "rate": rate,
        "start": account.total,
        "growth": growth,
        "end": updated.total,
        "interest": interest,
        "dividends": dividends,
        "qualified_dividends": qualified,
        "realized_gains": realized,
    }
    if isinstance(account, AlternativeAccount):
        # Already inside `rate` (inflation + real return - holding cost); shown for the math.
        lines["holding_cost"] = cents(account.balance * account.holding_cost)
    record = GrowthRecord.model_construct(
        account_id=account.id,
        rate=rate,
        growth=growth,
        interest=interest,
        dividends=dividends,
        qualified_dividends=qualified,
        realized_gains=realized,
        trace=TraceEntry.model_construct(
            step=f"growth_{account.id}",
            description=f"{account.kind} {account.id}: balance after the year's flows x return",
            lines=lines,
        ),
    )
    return updated, record
