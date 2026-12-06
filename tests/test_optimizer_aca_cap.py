"""The Roth optimizer under an ACA MAGI cap (`ConversionLimits.aca_fpl_pct` + buffer), and
`verify.breaches` enforcing it.

Hand calculation (2026 rules, 2025 guidelines, household of 1: FPL $15,650): single, 58, wages
none, cash and a traditional IRA earning 0%, spending paid from cash, on a marketplace plan every
year. The only income is the conversion, so ACA MAGI = the amount converted.
  250% x 15,650 = 39,125; less a $5,000 buffer = 34,125 (the 2026 conversion ceiling).
  400% x 15,650 = 62,600; less the buffer = 57,600.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

from planner_engine.accounts import CashAccount, TraditionalIra
from planner_engine.optimize import OptimizerRequest, OptimizerResult, optimize_roth
from planner_engine.optimize.verify import breaches
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    RuleBook,
    Scenario,
    SpendingPlan,
)
from planner_engine.projection.models import CoveragePeriod, HealthPlan
from planner_engine.projection.run import project_fixed
from planner_engine.rules import FilingStatus
from planner_engine.strategies.models import ConversionLimits, RothConversionPlan, StrategyPlan
from planner_engine.tax.common import whole_dollars
from test_projection_properties import RULES

D = Decimal
ZERO_RETURNS = Assumptions(
    inflation=D("0.025"),
    returns={"stocks": D(0), "bonds": D(0), "cash": D(0), "real_estate": D(0)},
)
FAST: dict[str, Any] = {
    "levels": ("deduction", "bracket_12", "max"),
    "max_passes": 1,
    "max_evaluations": 120,
}


def aca_scenario(years: int = 4, terminal: str = "0.4") -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2026 + years - 1,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1968, 3, 10)),
        accounts=(
            AccountPlan(account=CashAccount(id="cash", balance=D(900000))),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(2000000)), asset_mix={"bonds": D(1)}
            ),
        ),
        spending=SpendingPlan(annual=D(40000)),
        assumptions=ZERO_RETURNS,
        # Pre-tax money left is taxed at 40%: with the ending-value weight the search wants to
        # convert as much as the cap lets it, so the cap is what limits the schedule.
        strategy=StrategyPlan(terminal_tax_rate=D(terminal)),
        health=HealthPlan(
            coverage=(
                CoveragePeriod(
                    person="taxpayer",
                    kind="aca",
                    start_year=2026,
                    end_year=2026 + years - 1,
                    slcsp_annual=D(8000),
                ),
            )
        ),
    )


def optimize(limits: ConversionLimits, weight: int = 1, terminal: str = "0.4") -> OptimizerResult:
    req = OptimizerRequest(limits=limits, ending_value_weight=D(weight), **FAST)
    return optimize_roth(aca_scenario(terminal=terminal), RULES, req)


def test_cap_250_never_schedules_a_conversion_over_the_cap() -> None:
    res = optimize(ConversionLimits(aca_fpl_pct=250, aca_buffer_usd=5_000))
    assert sum(y.conversion for y in res.schedule) > 0
    # The 2026 line is the hand-calculated 34,125; later years are indexed, never below it.
    assert res.schedule[0].aca_magi <= 34_125
    assert res.breaches == ()
    assert res.verified
    assert res.after.over_aca_target_years == ()
    # Independently: every year's ACA MAGI is at or under 250% x that year's FPL - buffer.
    s = aca_scenario()
    final = project_fixed(s.model_copy(update={"strategy": res.strategy}), RULES)
    for row in final.rows:
        assert row.cliffs.aca is not None
        line = whole_dollars(D("2.5") * row.cliffs.aca.poverty_line) - 5_000
        assert row.cliffs.aca.household_income <= line


def test_the_cap_binds_the_schedule_tighter_than_no_cap() -> None:
    capped = optimize(ConversionLimits(aca_fpl_pct=250, aca_buffer_usd=5_000))
    free = optimize(ConversionLimits())
    assert sum(y.conversion for y in capped.schedule) < sum(y.conversion for y in free.schedule)


def test_a_400_cap_is_looser_than_250() -> None:
    c250 = optimize(ConversionLimits(aca_fpl_pct=250))
    c400 = optimize(ConversionLimits(aca_fpl_pct=400))
    assert c250.schedule[0].aca_magi <= 39_125 < c400.schedule[0].aca_magi <= 62_600


def test_verify_flags_a_year_over_the_cap_and_not_at_it() -> None:
    s = aca_scenario(years=1)
    book = RuleBook(RULES, s.assumptions.inflation)
    limits = ConversionLimits(aca_fpl_pct=250, aca_buffer_usd=5_000)

    def run(amount: int) -> list[str]:
        plan = RothConversionPlan(kind="fixed", amount=D(amount))
        strategy = StrategyPlan(roth_conversion=plan)
        r = project_fixed(s.model_copy(update={"strategy": strategy}), RULES)
        return [
            f"{b.constraint}:{b.limit}:{b.value}" for b in breaches(s, r, limits, RULES, book=book)
        ]

    assert run(34_124) == []
    assert run(34_125) == []  # exactly the effective cap: not over
    assert run(34_126) == ["aca_cap:34125:34126"]


def test_aca_fpl_pct_wins_over_the_cliff_bool_in_verify() -> None:
    s = aca_scenario(years=1)
    book = RuleBook(RULES, s.assumptions.inflation)
    r = project_fixed(
        s.model_copy(
            update={
                "strategy": StrategyPlan(
                    roth_conversion=RothConversionPlan(kind="fixed", amount=D(50_000))
                )
            }
        ),
        RULES,
    )
    both = ConversionLimits(aca_cliff=True, aca_fpl_pct=250)
    assert [b.constraint for b in breaches(s, r, both, RULES, book=book)] == ["aca_cap"]
    cliff_only = ConversionLimits(aca_cliff=True)
    assert breaches(s, r, cliff_only, RULES, book=book) == []  # 50,000 < 62,600


def test_without_a_cap_the_schedule_is_unchanged() -> None:
    """Golden: no `aca_fpl_pct` -> the schedule the optimizer produced before this change."""
    res = optimize(ConversionLimits(irmaa_tier=1), weight=0, terminal="0")
    assert [int(y.conversion) for y in res.schedule] == GOLDEN_NO_CAP
    assert res.request.limits.aca_fpl_pct is None


GOLDEN_NO_CAP: list[int] = [16100, 16503, 16915, 17338]
