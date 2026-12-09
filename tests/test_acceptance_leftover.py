"""Acceptance scenario for the leftover rule (also documented in README.md, "Leftover income").

One person working on wages, a 100k brokerage balance (e.g. inherited), planned spending 50k, no
contributions. Synthetic data only.

A: wages 40k. Income after tax is under the budget, so the brokerage covers the gap each year and
   nothing is deposited or spent beyond the plan.
B: wages 60k. Income after tax exceeds the budget: the leftover is SPENT (extra spending), nothing
   is deposited, the brokerage only compounds from its own 100k start.
C: as B with a 4k yearly contribution to the brokerage: exactly 4k is added each year (reported as
   a contribution) and extra spending falls by the same 4k.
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
from planner_engine.projection.models import YearRow
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file

D = Decimal
YEARS = 3
FLAT = Assumptions(
    inflation=D(0), returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)}
)
GROWING = Assumptions(
    inflation=D(0),
    returns={"stocks": D("0.05"), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
)


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")]


def _run(
    rules: list[TaxRules],
    wages: int,
    *,
    contribution: int = 0,
    assumptions: Assumptions = FLAT,
) -> list[YearRow]:
    scenario = Scenario(
        start_year=2026,
        end_year=2026 + YEARS - 1,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=date(1980, 1, 1), wages=D(wages), retirement_date=date(2060, 1, 1)
        ),
        accounts=(
            AccountPlan(
                account=TaxableAccount(id="brokerage", balance=D(100000), cost_basis=D(100000)),
                asset_mix={"stocks": D(1)},
                contributions=ContributionPlan(amount=D(contribution)),
            ),
        ),
        spending=SpendingPlan(annual=D(50000)),
        assumptions=assumptions,
    )
    return list(project(scenario, rules).rows)


def test_a_brokerage_covers_the_gap(rules: list[TaxRules]) -> None:
    rows = _run(rules, 40000)
    balance = D(100000)
    for r in rows:
        gap = r.spending - (r.income.wages - r.federal_tax)
        assert gap > 0
        assert r.withdrawals_total == gap  # the brokerage pays exactly the gap
        assert r.leftover_spent == 0 and r.reinvested == 0 and r.surplus_deposited == 0
        balance -= gap
        assert r.end_balances["brokerage"] == balance
    assert balance < D(100000) - YEARS * D(9000)  # about 10k a year, tax included


def test_b_no_deposits_balance_only_compounds(rules: list[TaxRules]) -> None:
    rows = _run(rules, 60000, assumptions=GROWING)
    for i, r in enumerate(rows, start=1):
        assert r.surplus_deposited == 0 and r.reinvested == 0 and r.contributions == 0
        assert r.withdrawals_total == 0
        # Extra spending = income - tax - planned spending (the whole leftover).
        assert r.leftover_spent == r.income.wages - r.federal_tax - D(50000)
        assert r.leftover_spent > 0
        assert r.total_spending == D(50000) + r.leftover_spent
        # The brokerage is its own 100k start compounded at 5% and nothing else.
        assert r.end_balances["brokerage"] == D(100000) * D("1.05") ** i


def test_c_contribution_is_reported_and_reduces_extra_spending(rules: list[TaxRules]) -> None:
    b = _run(rules, 60000)
    # 4k, not 5k: at 60k wages the leftover is about 5k (4,977 in year one), so a larger
    # contribution would have to be partly funded by withdrawals.
    c = _run(rules, 60000, contribution=4000)
    balance = D(100000)
    for rb, rc in zip(b, c, strict=True):
        balance += D(4000)
        assert rc.contributions == D(4000)
        assert rc.end_balances["brokerage"] == balance
        assert rc.leftover_spent == rb.leftover_spent - D(4000)
        assert rc.surplus_deposited == 0
