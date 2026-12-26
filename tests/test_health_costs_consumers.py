"""The consumers of `project` (Monte Carlo, historical replay, the optimizer, recommendation
candidates) all pay the health premiums, because they run the same projection. One cheap test
each: the same inputs run with and without the charge (`premiums_excluded`) end lower with it.

SYNTHETIC household: born 1961-03-15, on Medicare from March 2026, 1,000,000 in an IRA."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from planner_engine.accounts import TraditionalIra
from planner_engine.markets.history import HistoricalSeries, parse_history_csv
from planner_engine.markets.models import MarketSettings
from planner_engine.optimize import OptimizerRequest, optimize_roth
from planner_engine.projection import (
    AccountPlan,
    Assumptions,
    PersonPlan,
    Scenario,
    SpendingPlan,
    project,
)
from planner_engine.recommend.search import candidate
from planner_engine.rules import FilingStatus, load_rules_file
from planner_engine.simulate import SimulationRequest, simulate
from planner_engine.strategies.models import StrategyPlan
from premium_off import premiums_excluded

D = Decimal
ROOT = Path(__file__).resolve().parents[1]
RULES = [load_rules_file(ROOT / "rules" / "2026.yaml")]


def saver(years: int = 6, **update: object) -> Scenario:
    return Scenario(
        start_year=2026,
        end_year=2026 + years - 1,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1961, 3, 15)),
        accounts=(
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(1_000_000)),
                asset_mix={"stocks": D("0.6"), "bonds": D("0.4")},
            ),
        ),
        spending=SpendingPlan(annual=D(40_000)),
        assumptions=Assumptions(inflation=D("0.025")),
        **update,  # type: ignore[arg-type]
    )


@pytest.fixture(scope="module")
def history() -> HistoricalSeries:
    text = (ROOT / "data" / "historical" / "jst_usa_annual.csv").read_text()
    return parse_history_csv(text, name="JST", source="JST R6 test copy")


def test_monte_carlo_paths_pay_the_premiums(history: HistoricalSeries) -> None:
    s = saver(market=MarketSettings(model="lognormal", seed=3, paths=12))
    request = SimulationRequest(stress=False)
    charged = simulate(s, RULES, history, request)
    with premiums_excluded():
        free = simulate(s, RULES, history, request)
    # Same seed, same paths: the only difference is the premiums, so the paths end lower.
    assert charged.main.ending_balance.p50 < free.main.ending_balance.p50
    assert charged.main.ending_balance.p10 < free.main.ending_balance.p10


def test_historical_replay_pays_the_premiums(history: HistoricalSeries) -> None:
    s = saver(years=10, market=MarketSettings(model="historical"))
    request = SimulationRequest(stress=False)
    charged = simulate(s, RULES, history, request)
    with premiums_excluded():
        free = simulate(s, RULES, history, request)
    assert charged.main.worst.ending_balance_real < free.main.worst.ending_balance_real
    assert charged.main.ending_balance.p50 < free.main.ending_balance.p50


def test_optimizer_baseline_pays_the_premiums() -> None:
    s = saver(years=5)
    request = OptimizerRequest(levels=("bracket_12",), max_evaluations=6, max_passes=0)
    charged = optimize_roth(s, RULES, request)
    with premiums_excluded():
        free = optimize_roth(s, RULES, request)
    assert charged.before.ending_balance < free.before.ending_balance
    assert charged.before.lifetime_health_premiums > free.before.lifetime_health_premiums == 0


def test_recommendation_candidates_are_scored_on_results_with_the_premiums() -> None:
    s = saver(years=5)
    run = candidate(project(s, RULES), StrategyPlan())
    with premiums_excluded():
        free = candidate(project(s, RULES), StrategyPlan())
    assert run.ending_balance < free.ending_balance
    assert run.after_tax_ending_balance < free.after_tax_ending_balance
