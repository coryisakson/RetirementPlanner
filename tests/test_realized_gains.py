"""Brokerage `realized_gain_yield`: annual long-term gains on Schedule D line 15, into basis."""

from __future__ import annotations

from decimal import Decimal as D

import pytest
from tests.test_step import NO_GROWTH, ROOT, single

from planner_engine.accounts import TaxableAccount
from planner_engine.markets.returns import FixedReturns
from planner_engine.rules import TaxRules, load_rules_file
from planner_engine.step import YearInput, step_year


@pytest.fixture(scope="module")
def rules() -> TaxRules:
    return load_rules_file(ROOT / "rules" / "2026.yaml")


def test_realized_gain_yield_feeds_schedule_d_and_basis(rules) -> None:  # type: ignore[no-untyped-def]
    """Brokerage 100,000 (basis 50,000), 7% return, no dividends, 1.5% realized gain yield ->
    1,500 long-term gain on Schedule D line 15, reinvested: balance 107,000, basis 51,500. It is
    in AGI (1,500, under the standard deduction so no tax)."""
    acct = TaxableAccount(
        id="t", balance=D(100000), cost_basis=D(50000), realized_gain_yield=D("0.015")
    )
    res = step_year(
        YearInput(year=2026, household=single(), accounts=(acct,)),
        rules,
        FixedReturns(default=D("0.07")),
    )
    (t,) = res.accounts
    assert isinstance(t, TaxableAccount) and (t.balance, t.cost_basis) == (D(107000), D(51500))
    assert res.tax_input.long_term_capital_gain == D(1500)
    assert res.tax.agi == D(1500)


def test_realized_gains_add_to_withdrawal_gains(rules) -> None:  # type: ignore[no-untyped-def]
    """Withdrawal gains and annual realized gains are separate events that sum on line 15."""
    base = TaxableAccount(id="t", balance=D(100000), cost_basis=D(50000))
    with_yield = base.model_copy(update={"realized_gain_yield": D("0.01")})

    def run(a: TaxableAccount):  # type: ignore[no-untyped-def]
        return step_year(
            YearInput(year=2026, household=single(), accounts=(a,), spending=D(20000)),
            rules,
            NO_GROWTH,
        )

    without, withy = run(base), run(with_yield)
    assert without.tax_input.long_term_capital_gain > 0
    assert withy.tax_input.long_term_capital_gain > without.tax_input.long_term_capital_gain
    assert withy.tax.agi > without.tax.agi


def test_zero_yield_identical_to_default(rules) -> None:  # type: ignore[no-untyped-def]
    a = TaxableAccount(id="t", balance=D(100000), cost_basis=D(50000), dividend_yield=D("0.02"))
    b = a.model_copy(update={"realized_gain_yield": D(0)})
    r = FixedReturns(default=D("0.06"))

    def run(x: TaxableAccount):  # type: ignore[no-untyped-def]
        return step_year(
            YearInput(year=2026, household=single(), accounts=(x,), spending=D(9000)), rules, r
        )

    assert run(a) == run(b)


def test_realized_gain_yield_rejects_negative() -> None:
    with pytest.raises(ValueError):
        TaxableAccount(id="t", realized_gain_yield=D("-0.01"))
