"""`fill_to_threshold` with the parameterized `aca_target` threshold.

Same hand calculation as test_conversion_aca_cap.py (single, 50, FPL $15,650, nothing but the
conversion in MAGI): 250% -> 39,125; 400% -> 62,600. 2027 has no ACA coverage, so the fallback
ceiling applies there.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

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


def conversions(plan: RothConversionPlan) -> tuple[Decimal, Decimal]:
    s = Scenario(
        start_year=2026,
        end_year=2027,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1976, 4, 2)),
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=D(900_000))),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(2_000_000)), asset_mix={"bonds": D(1)}
            ),
        ),
        spending=SpendingPlan(annual=D(40_000)),
        assumptions=ZERO_RETURNS,
        health=ACA_2026,
        strategy=StrategyPlan(roth_conversion=plan),
    )
    rows = project_fixed(s, RULES).rows
    return rows[0].conversions, rows[1].conversions


def test_250_target_converts_to_the_250_percent_line_and_falls_back_off_aca() -> None:
    plan = RothConversionPlan(
        kind="fill_to_threshold",
        threshold="aca_target",
        aca_target_fpl_pct=250,
        fallback_ceiling="deduction",
    )
    aca_year, other_year = conversions(plan)
    assert aca_year == 39_125
    # 2027 has no ACA coverage: the fallback (standard deduction + senior deduction, none at 51).
    assert other_year == conversions(plan.model_copy(update={"aca_target_fpl_pct": 400}))[1]
    assert 0 < other_year < aca_year


def test_default_target_400_matches_the_old_aca_cliff_threshold_exactly() -> None:
    old = RothConversionPlan(
        kind="fill_to_threshold", threshold="aca_cliff", fallback_ceiling="bracket_12"
    )
    new = RothConversionPlan(
        kind="fill_to_threshold", threshold="aca_target", fallback_ceiling="bracket_12"
    )
    assert new.aca_target_fpl_pct == 400
    assert conversions(new) == conversions(old)
    assert conversions(new)[0] == 62_600


def test_target_without_fallback_converts_nothing_off_aca_years() -> None:
    plan = RothConversionPlan(kind="fill_to_threshold", threshold="aca_target")
    assert conversions(plan) == (62_600, 0)


def test_buffer_comes_off_the_target_and_limits_still_cap_it() -> None:
    plan = RothConversionPlan(
        kind="fill_to_threshold",
        threshold="aca_target",
        aca_target_fpl_pct=400,
        limits=ConversionLimits(aca_buffer_usd=5_000),
    )
    assert conversions(plan)[0] == 57_600
    capped = plan.model_copy(update={"limits": ConversionLimits(aca_fpl_pct=250)})
    assert conversions(capped)[0] == 39_125


def test_target_percentage_is_validated() -> None:
    for bad in (99, 801):
        with pytest.raises(ValidationError):
            RothConversionPlan(
                kind="fill_to_threshold", threshold="aca_target", aca_target_fpl_pct=bad
            )
