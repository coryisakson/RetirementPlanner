"""Leftover income while working is spent, not deposited (synthetic household, zero growth).

Cory's rule: the year's income after tax, contributions and planned spending is reported as
`leftover_spent`; nothing is invested unless the user enters a contribution on an account.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import TaxableAccount
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    ContributionPlan,
    PersonPlan,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file

D = Decimal
ZERO_GROWTH = Assumptions(
    inflation=D(0), returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}
)


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")]


def _scenario(*, contribution: int = 0, retire: date = date(2040, 1, 1)) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2026,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1980, 1, 1), wages=D(150000), retirement_date=retire),
        accounts=(
            AccountPlan(
                account=TaxableAccount(id="brokerage", balance=D(100000), cost_basis=D(100000)),
                asset_mix={"stocks": D(1)},
                contributions=ContributionPlan(amount=D(contribution)),
            ),
        ),
        spending=SpendingPlan(annual=D(50000)),
        assumptions=ZERO_GROWTH,
    )


def test_working_leftover_is_spent_not_deposited(rules: list[TaxRules]) -> None:
    row = project(_scenario(), rules).rows[0]
    leftover = row.income.wages - row.federal_tax - D(50000)
    assert leftover > 0
    assert row.leftover_spent == leftover
    assert row.surplus_deposited == 0 and row.surplus == 0
    assert row.spending == D(50000)
    assert row.total_spending == D(50000) + leftover
    assert row.end_balances["brokerage"] == D(100000)  # lower than before by the old deposit


def test_taxable_contribution_reduces_leftover_and_is_invested(rules: list[TaxRules]) -> None:
    base = project(_scenario(), rules).rows[0]
    row = project(_scenario(contribution=20000), rules).rows[0]
    assert row.leftover_spent == base.leftover_spent - D(20000)
    assert row.end_balances["brokerage"] == D(120000)
    assert row.surplus_deposited == 0


def test_retired_year_has_no_leftover_spent(rules: list[TaxRules]) -> None:
    row = project(_scenario(retire=date(2020, 1, 1)), rules).rows[0]
    assert row.leftover_spent == 0
