"""Property tests for the step 9a strategies (hypothesis), on the projection property scenarios.

- Withdrawals meet the need or the year is flagged: wages + SS + pensions - contributions paid +
  cash withdrawals - spending - federal tax = surplus - shortfall, to the cent, every year.
- No account balance goes negative; shortfall is flagged exactly when positive.
- Deterministic: the same inputs give the same result.
- The tax-minimizing policy's score is at most the score of every eligible candidate it ran
  (fewest shortfall years, no trade-off), and its result is that candidate's run.
"""

from __future__ import annotations

from decimal import Decimal

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from planner_engine.projection import Scenario, project
from planner_engine.strategies.models import (
    RothConversionPlan,
    StrategyPlan,
    WithdrawalStrategy,
)
from test_projection_properties import RULES, scenarios

CASH_PURPOSES = {"rmd", "sepp", "spending", "strategy"}

withdrawals = st.sampled_from(
    [
        WithdrawalStrategy(kind="baseline"),
        WithdrawalStrategy(kind="proportional"),
        WithdrawalStrategy(kind="pretax_first"),
        WithdrawalStrategy(kind="bracket_fill", ceiling="deduction"),
        WithdrawalStrategy(kind="bracket_fill", ceiling="bracket_12"),
        WithdrawalStrategy(kind="bracket_fill", ceiling="bracket_22", fill_beyond_need=True),
    ]
)
conversions = st.sampled_from(
    [
        RothConversionPlan(),
        RothConversionPlan(kind="fixed", amount=Decimal(20000)),
        RothConversionPlan(kind="fill_to_bracket", ceiling="bracket_12"),
        RothConversionPlan(kind="fill_to_threshold", threshold="irmaa_tier_1"),
    ]
)
plans = st.builds(
    StrategyPlan,
    withdrawal=withdrawals,
    roth_conversion=conversions,
    ltcg_harvest=st.booleans(),
)


def with_plan(scenario: Scenario, plan: StrategyPlan) -> Scenario:
    return scenario.model_copy(update={"strategy": plan})


@settings(max_examples=80, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(scenarios(), plans)
def test_need_met_or_shortfall_and_balances_non_negative(
    scenario: Scenario, plan: StrategyPlan
) -> None:
    res = project(with_plan(scenario, plan), RULES)
    for r in res.rows:
        assert all(v >= 0 for v in r.end_balances.values()), r.year
        assert r.shortfall_flag == (r.shortfall > 0)
        cash = sum((w.amount for w in r.withdrawals if w.purpose in CASH_PURPOSES), Decimal(0))
        inflow = (
            r.income.wages
            + r.income.social_security
            + r.income.pension
            - r.contributions_from_household
            + cash
        )
        # Schema 26: the computed health premiums (ACA net, Part B, IRMAA) are paid from this cash.
        paid = r.total_spending + r.federal_tax + r.health_premiums.computed
        assert inflow - paid == r.surplus - r.shortfall, r.year
        assert r.conversions >= 0 and r.harvested_gains >= 0


@settings(max_examples=15, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(scenarios(), plans)
def test_strategies_are_deterministic(scenario: Scenario, plan: StrategyPlan) -> None:
    s = with_plan(scenario, plan)
    assert project(s, RULES) == project(s, RULES)


@settings(max_examples=8, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(scenarios(), conversions, st.booleans())
def test_tax_minimizing_beats_every_eligible_candidate(
    scenario: Scenario, conversion: RothConversionPlan, harvest: bool
) -> None:
    plan = StrategyPlan(
        withdrawal=WithdrawalStrategy(kind="tax_minimizing"),
        roth_conversion=conversion,
        ltcg_harvest=harvest,
    )
    res = project(with_plan(scenario, plan), RULES)
    search = res.strategy_search
    assert search is not None and len(search.candidates) >= 13
    fewest = min(c.shortfall_years for c in search.candidates)
    eligible = [c for c in search.candidates if c.shortfall_years == fewest and not c.trade_off]
    chosen = next(c for c in search.candidates if c.label == search.chosen)
    pool = eligible or [c for c in search.candidates if c.shortfall_years == fewest]
    assert chosen in pool
    assert all(chosen.score <= c.score for c in pool)
    assert res.summary.score == chosen.score
