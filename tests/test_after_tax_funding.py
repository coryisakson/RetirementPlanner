"""After-tax 401(k) contributions are paid from household cash flow, not by selling brokerage.

Cory's product rule: the calculator must not assume the brokerage is sold to fund after-tax
contributions unless the chosen withdrawal strategy directs sales. Synthetic scenario, zero growth
and zero inflation so every balance change is a contribution, a withdrawal or the surplus deposit.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import EmployerPlan, PlanFeatures, TaxableAccount
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    ContributionPlan,
    PersonPlan,
    ProjectionResult,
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


def _scenario(wages: Decimal, spending: Decimal, after_tax: Decimal) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2026,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=date(1980, 1, 1), wages=wages, retirement_date=date(2040, 1, 1)
        ),
        accounts=(
            AccountPlan(
                account=EmployerPlan(
                    id="k",
                    employer="Synthetic Co",
                    features=PlanFeatures(allows_after_tax=True),
                    separation_year=None,
                ),
                asset_mix={"stocks": D(1)},
                contributions=ContributionPlan(after_tax=after_tax),
                current_employer=True,
            ),
            AccountPlan(
                account=TaxableAccount(id="brokerage", balance=D(100000), cost_basis=D(100000)),
                asset_mix={"stocks": D(1)},
            ),
        ),
        spending=SpendingPlan(annual=spending),
        assumptions=ZERO_GROWTH,
    )


def _sold(res: ProjectionResult, account_id: str) -> Decimal:
    return sum(
        (w.amount for r in res.rows for w in r.withdrawals if w.account_id == account_id), D(0)
    )


def test_surplus_household_funds_after_tax_without_selling_brokerage(
    rules: list[TaxRules],
) -> None:
    """Wages 200,000, spending 50,000, after-tax 30,000: pay covers both, so nothing is drawn
    and the brokerage is not reduced (the leftover is spent, not deposited into it)."""
    res = project(_scenario(D(200000), D(50000), D(30000)), rules)
    row = res.rows[0]
    assert row.end_balances["k"] == D(30000)  # the after-tax money arrived in the plan
    assert row.shortfall == 0 and row.leftover_spent > 0
    assert _sold(res, "brokerage") == 0
    assert row.end_balances["brokerage"] >= row.start_balances["brokerage"]
    assert row.end_balances["brokerage"] == D(100000) and row.surplus_deposited == 0


def test_no_surplus_year_documents_current_behaviour(rules: list[TaxRules]) -> None:
    """DOCUMENTS CURRENT BEHAVIOUR, not an endorsed rule. Wages 40,000 cover spending 40,000 but
    not the 30,000 after-tax contribution. The engine counts the contribution as part of the
    year's cash need, so the default (baseline) withdrawal order closes the gap by selling the
    brokerage: the contribution is neither reduced nor left as a shortfall."""
    res = project(_scenario(D(40000), D(40000), D(30000)), rules)
    row = res.rows[0]
    assert row.end_balances["k"] == D(30000)  # contribution applied in full
    assert row.shortfall == 0
    assert _sold(res, "brokerage") > 0  # brokerage drawn to fund it (violates the product rule)
