"""`EmployerPlan.employer_match` is the employer part of `pre_tax`: entry convenience only.

The engine reads `pre_tax` (the total), so the match must not move any projected number, `total`
or `source_balance`. Synthetic data only.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from pydantic import ValidationError

from planner_engine.accounts import EmployerPlan
from planner_engine.projection import (
    AccountPlan,
    ContributionPlan,
    PersonPlan,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.rules import FilingStatus, TaxRules
from shared import ZERO_GROWTH

D = Decimal


def _plan(match: int) -> EmployerPlan:
    return EmployerPlan(id="k", name="401(k)", pre_tax=D(300000), employer_match=D(match))


def test_match_is_a_component_of_pre_tax_not_an_extra_balance() -> None:
    a, b = _plan(0), _plan(120000)
    assert a.total == b.total == D(300000)
    assert a.source_balance("pre_tax") == b.source_balance("pre_tax") == D(300000)
    assert a.rmd_base == b.rmd_base


@pytest.mark.parametrize("bad", [-1, 300001])
def test_match_must_be_between_zero_and_pre_tax(bad: int) -> None:
    with pytest.raises(ValidationError):
        _plan(bad)


def _scenario(match: int) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2040,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(
            birth_date=date(1969, 6, 1), wages=D(60000), retirement_date=date(2030, 1, 1)
        ),
        accounts=(
            AccountPlan(
                account=_plan(match),
                asset_mix={"stocks": D(1)},
                contributions=ContributionPlan(employee_deferral=D(10000)),
                current_employer=True,
            ),
        ),
        spending=SpendingPlan(annual=D(50000)),
        assumptions=ZERO_GROWTH,
    )


def test_projection_ignores_employer_match(rules: list[TaxRules]) -> None:
    assert project(_scenario(0), rules).rows == project(_scenario(120000), rules).rows
