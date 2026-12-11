"""Alternative holdings in the projection (A3): withdrawal order, sale tax, estate, market runs and
the recommender guards. SYNTHETIC households, hand calculations in each docstring (2026 rules,
single standard deduction $16,100).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from planner_engine.accounts import AlternativeAccount, CashAccount, TraditionalIra
from planner_engine.markets.returns import FixedReturnPath, MixReturns, YearlyPath
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file

D = Decimal
ROOT = Path(__file__).resolve().parents[1]
ZERO_RETURNS = {"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def _art(balance: str = "200000.00", basis: str = "50000.00", **kw: Any) -> AlternativeAccount:
    return AlternativeAccount.model_validate(
        {
            "id": "art",
            "preset": "art_collectibles",
            "balance": D(balance),
            "cost_basis": D(basis),
            **kw,
        }
    )


def _scenario(
    accounts: tuple[AccountPlan, ...], *, years: int = 3, spend: str = "60000"
) -> Scenario:
    return Scenario(
        name="alt",
        start_year=2026,
        end_year=2026 + years - 1,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1960, 6, 1)),
        accounts=accounts,
        spending=SpendingPlan(annual=D(spend), indexed=False),
        assumptions=Assumptions(inflation=D("0.02"), returns=ZERO_RETURNS),
    )


def test_art_is_sold_last_and_its_sale_cost_and_28_percent_cap_show_in_the_trace(
    rules: list[TaxRules],
) -> None:
    """Cash 10,000, no IRA, art worth 200,000 with basis 50,000 and 15% to sell; spending 60,000
    (tax is added). Cash is used first; the rest comes from selling art. Art growth is
    2% inflation + 0.5% real - 1.0% holding = 1.5% a year, but sales come before growth.
    The gain is the net proceeds less proportional basis: for a sale bringing in P of cash the
    value sold is P / 0.85, the basis recovered is 50,000 x (P / 0.85) / 200,000 and the gain
    is P minus that, taxed as a collectible."""
    sc = _scenario(
        (
            AccountPlan(account=CashAccount(id="cash", balance=D(10000))),
            AccountPlan(account=_art()),
        ),
        years=1,
    )
    row = project(sc, rules).rows[0]
    sold = [w for w in row.withdrawals if w.account_id == "art"]
    assert {w.treatment for w in sold} == {"basis", "collectible_gain"}
    gain = next(w for w in sold if w.treatment == "collectible_gain")
    assert gain.taxable == gain.amount > 0
    assert row.withdrawals[0].account_id == "cash"  # cash before art
    assert row.shortfall == 0
    text = " ".join(f"{t.description} {t.lines}" for t in row.trace)
    assert "28%" in text  # the cap
    assert "sale_cost" in text  # the cost to sell
    assert row.income.capital_gains >= gain.taxable  # shows in the year's gains line
    assert "art" in row.end_balances
    alt = row.alternatives
    assert alt is not None
    assert alt.gain_collectible == gain.taxable
    assert alt.sale_proceeds == sum((w.amount for w in sold), D(0))
    assert alt.sale_cost > 0
    assert alt.tax_attributable > 0
    assert alt.balance_end == row.end_balances["art"]


def test_alternatives_are_last_even_after_the_ira(rules: list[TaxRules]) -> None:
    sc = _scenario(
        (
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(40000)), asset_mix={"cash": D(1)}
            ),
            AccountPlan(account=_art()),
        ),
        years=1,
        spend="55000",
    )
    row = project(sc, rules).rows[0]
    order = [w.account_id for w in row.withdrawals if w.purpose == "spending"]
    assert order.index("ira") < order.index("art")
    assert row.end_balances["ira"] == 0  # the IRA was emptied before art was touched


def test_holding_cost_is_not_a_cash_expense_it_lowers_the_return(rules: list[TaxRules]) -> None:
    """No sales: 100,000 of gold (physical) grows at 2% + 1.0% - 0.6% = 2.4% a year."""
    gold = AlternativeAccount.model_validate(
        {"id": "gold", "preset": "gold", "balance": D(100000), "cost_basis": D(80000)}
    )
    sc = _scenario(
        (
            AccountPlan(account=CashAccount(id="cash", balance=D(500000))),
            AccountPlan(account=gold),
        ),
        years=2,
        spend="1000",
    )
    res = project(sc, rules)
    assert res.rows[0].end_balances["gold"] == D("102400.00")
    assert res.rows[1].end_balances["gold"] == D("104857.60")
    assert res.rows[0].shortfall == 0


def test_estate_steps_up_alternative_holdings_without_a_sale_cost(
    rules: list[TaxRules],
) -> None:
    from planner_engine.accounts.alternatives import stepped_up

    a = _art()
    assert stepped_up(a).cost_basis == a.balance


def test_monte_carlo_noise_is_reproducible_and_mean_preserving() -> None:
    from planner_engine.markets.alt_returns import alt_return

    a = _art()
    draws = [alt_return(a, D("0.02"), f"seed7:{i}", 2030, noisy=True) for i in range(4000)]
    again = [alt_return(a, D("0.02"), f"seed7:{i}", 2030, noisy=True) for i in range(4000)]
    assert draws == again  # same seed, same draws
    assert len(set(draws)) > 3000  # independent noise
    mean = sum(draws, D(0)) / len(draws)
    assumed = D("0.02") + a.real_return - a.holding_cost  # 1.5%
    assert abs(mean - assumed) < D("0.012")  # 20% vol / sqrt(4000) = 0.32% standard error
    assert min(draws) > D(-1)
    # With no noise the assumption return is used exactly (replay, bootstrap, stress, fixed).
    assert alt_return(a, D("0.02"), None, 2030, noisy=False) == assumed


def test_mix_returns_gives_alternatives_their_assumption_return_in_a_history_path() -> None:
    path = YearlyPath(
        label="historical replay from 1973",
        start_year=2026,
        rates=({"stocks": D("-0.30"), "bonds": D("0.01"), "cash": D("0.05"), "real_estate": D(0)},),
        inflation=(D("0.09"),),
    )
    gold = AlternativeAccount.model_validate({"id": "g", "preset": "gold", "balance": D(1)})
    returns = MixReturns(path, {}, alt_inflation=D("0.025"))
    assert returns.rate(2026, gold) == D("0.025") + D("0.010") - D("0.006")
    fixed = MixReturns(FixedReturnPath(ZERO_RETURNS), {}, alt_inflation=D("0.025"))
    assert fixed.rate(2026, gold) == returns.rate(2026, gold)


def test_plans_without_alternatives_serialize_without_the_alternatives_field(
    rules: list[TaxRules],
) -> None:
    sc = _scenario((AccountPlan(account=CashAccount(id="cash", balance=D(90000))),), years=1)
    res = project(sc, rules)
    assert res.rows[0].alternatives is None
    assert "alternatives" not in res.rows[0].model_dump_json()
