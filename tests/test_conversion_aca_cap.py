"""Parameterized ACA MAGI cap on Roth conversions (`aca_fpl_pct` / `aca_buffer_usd` limits).

Hand calculation (2026 rules, 2025 poverty guidelines, household of 1: FPL $15,650): one person,
50, no income but the conversion (cash and IRA earn 0%), on a marketplace plan in 2026. ACA MAGI
is then exactly the amount converted, so the largest conversion under a cap is the cap itself:
  250% x 15,650 = 39,125;  400% x 15,650 = 62,600;  250% less a $5,000 buffer = 34,125.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from planner_engine.accounts import CashAccount, TraditionalIra
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    Scenario,
    SpendingPlan,
)
from planner_engine.projection.models import CoveragePeriod, HealthPlan
from planner_engine.projection.run import project_fixed
from planner_engine.rules import FilingStatus
from planner_engine.strategies.models import ConversionLimits, RothConversionPlan, StrategyPlan
from test_projection_properties import RULES

D = Decimal
ZERO_RETURNS = Assumptions(
    inflation=D("0.025"),
    returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
)
ACA_2026 = HealthPlan(
    coverage=(
        CoveragePeriod(
            person="taxpayer", kind="aca", start_year=2026, end_year=2026, slcsp_annual=D(8000)
        ),
    )
)


def scenario(limits: ConversionLimits, *, wages: int = 0, amount: int = 500_000) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2026,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1976, 4, 2), wages=D(wages)),
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=D(900_000))),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(2_000_000)), asset_mix={"bonds": D(1)}
            ),
        ),
        spending=SpendingPlan(annual=D(40_000)),
        assumptions=ZERO_RETURNS,
        health=ACA_2026,
        strategy=StrategyPlan(
            roth_conversion=RothConversionPlan(kind="fixed", amount=D(amount), limits=limits)
        ),
    )


def converted(limits: ConversionLimits, **kw: Any) -> tuple[Decimal, Decimal]:
    row = project_fixed(scenario(limits, **kw), RULES).rows[0]
    return row.conversions, row.cliffs.magi["aca"]


def test_cap_250_converts_exactly_to_the_250_percent_line() -> None:
    assert converted(ConversionLimits(aca_fpl_pct=250)) == (39_125, 39_125)


def test_boundary_minus_equal_plus_one_dollar_at_the_cap() -> None:
    # A fixed amount at cap - 1 and the cap passes untouched; cap + 1 is cut back to the cap.
    for amount, expect in ((39_124, 39_124), (39_125, 39_125), (39_126, 39_125)):
        got, magi = converted(ConversionLimits(aca_fpl_pct=250), amount=amount)
        assert (got, magi) == (expect, expect)


def test_base_magi_already_over_the_cap_converts_nothing_and_says_so() -> None:
    # Wages 50,000 are over the 250% line (39,125) before any conversion.
    s = scenario(ConversionLimits(aca_fpl_pct=250), wages=50_000)
    row = project_fixed(s, RULES).rows[0]
    assert row.conversions == 0
    entry = next(t for t in row.trace if t.step == "roth_conversion")
    assert "aca <=" in entry.description or "magi_aca <=" in entry.description


def test_aca_cliff_bool_is_the_400_percent_cap() -> None:
    # The bool is sugar for the 400% line: identical conversion and ACA MAGI.
    bool_cap = converted(ConversionLimits(aca_cliff=True))
    pct_cap = converted(ConversionLimits(aca_fpl_pct=400))
    assert bool_cap == pct_cap == (62_600, 62_600)


def test_no_cap_fields_leave_conversion_unchanged() -> None:
    assert converted(ConversionLimits(aca_fpl_pct=None, aca_buffer_usd=0)) == (500_000, 500_000)
    assert not ConversionLimits().active


def test_buffer_lowers_the_target_by_the_buffer() -> None:
    assert converted(ConversionLimits(aca_fpl_pct=250, aca_buffer_usd=5_000)) == (34_125, 34_125)
    assert converted(ConversionLimits(aca_fpl_pct=400, aca_buffer_usd=5_000)) == (57_600, 57_600)


def test_explicit_percentage_wins_over_the_bool() -> None:
    both = ConversionLimits(aca_cliff=True, aca_fpl_pct=250)
    assert converted(both) == (39_125, 39_125)


def test_percentage_is_validated() -> None:
    for bad in (99, 801):
        with pytest.raises(ValidationError):
            ConversionLimits(aca_fpl_pct=bad)
    with pytest.raises(ValidationError):
        ConversionLimits(aca_buffer_usd=-1)
    assert ConversionLimits(aca_fpl_pct=100).active
