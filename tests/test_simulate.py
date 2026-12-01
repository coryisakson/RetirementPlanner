"""Step 12 Monte Carlo runner: seed determinism, paired comparison on identical paths,
percentile ordering, success-rate bounds and monotonicity, truncation, historical worst start
years and stress rows."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from planner_engine.accounts import RothIra, TraditionalIra
from planner_engine.markets.history import HistoricalSeries, parse_history_csv
from planner_engine.markets.models import MarketSettings
from planner_engine.projection import AccountPlan, PersonPlan, Scenario, SpendingPlan
from planner_engine.projection.models import Assumptions
from planner_engine.rules import FilingStatus, TaxRules, load_rules_file
from planner_engine.simulate import SimulationRequest, simulate
from planner_engine.simulate.run import (
    build_paths,
    evaluate_serial,
    percentile,
    percentiles,
    with_strategy,
)
from planner_engine.withdrawals.models import SpendingStrategy

ROOT = Path(__file__).resolve().parents[1]
D = Decimal


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


@pytest.fixture(scope="module")
def history() -> HistoricalSeries:
    text = (ROOT / "data" / "historical" / "jst_usa_annual.csv").read_text()
    return parse_history_csv(text, name="JST", source="JST R6 test copy")


def small(years: int = 12, rate: str = "0.05", **market: Any) -> Scenario:
    """Single, 65, 1,000,000 in a Roth IRA (contributions: tax-free) and 100,000 in an IRA,
    60/40; spending `rate` of the portfolio, inflation-adjusted, from the start."""
    return Scenario(
        start_year=2026,
        end_year=2026 + years - 1,
        filing_status=FilingStatus.SINGLE,
        taxpayer=PersonPlan(birth_date=date(1961, 3, 1)),
        accounts=(
            AccountPlan(
                account=RothIra(id="roth", contributions=D(1000000), first_contribution_year=2000),
                asset_mix={"stocks": D("0.6"), "bonds": D("0.4")},
            ),
            AccountPlan(
                account=TraditionalIra(id="ira", balance=D(100000)),
                asset_mix={"stocks": D("0.6"), "bonds": D("0.4")},
            ),
        ),
        spending=SpendingPlan(
            annual=D(0),
            strategy=SpendingStrategy(kind="fixed_real", rate=D(rate), start_year=2026),
        ),
        assumptions=Assumptions(inflation=D("0.025")),
        market=MarketSettings(model="lognormal", seed=1, paths=40, **market),
    )


def _run(scenario: Scenario, rules: list[TaxRules], history: HistoricalSeries, **req: Any) -> Any:
    return simulate(scenario, rules, history, SimulationRequest(stress=False, **req))


def test_same_seed_gives_identical_results(
    rules: list[TaxRules], history: HistoricalSeries
) -> None:
    a = _run(small(), rules, history)
    b = _run(small(), rules, history)
    assert a == b
    assert a.seed == 1 and a.market.seed == 1 and a.paths_completed == 40 and not a.truncated
    c = _run(small(), rules, history, seed=2)
    assert c.seed == 2 and c.main.balance_bands != a.main.balance_bands


def test_result_shapes_and_traced_paths(rules: list[TaxRules], history: HistoricalSeries) -> None:
    res = _run(small(), rules, history)
    m = res.main
    assert len(m.balance_bands) == 12 and m.balance_bands[0].year == 2026
    assert len(m.path_summaries) == 40 and 0 <= m.success_rate <= 1
    assert [t.name for t in m.traced] == ["p10", "p50", "p90", "worst"]
    p50 = next(t for t in m.traced if t.name == "p50")
    ends = sorted(p.ending_balance_real for p in m.path_summaries)
    assert p50.result.summary.ending_balance_real == ends[round(0.5 * 39)]
    assert p50.result.return_path == f"lognormal Monte Carlo seed 1 path {p50.index}"
    assert any(t.step == "spending_strategy" for t in p50.result.rows[0].trace)
    assert res.parameters is not None and "not forecasts" in res.parameters.source
    assert res.dataset == "JST R6 test copy"  # default parameters come from the dataset


def test_paired_comparison_uses_identical_draws(
    rules: list[TaxRules], history: HistoricalSeries
) -> None:
    """Comparing a strategy with itself: every path matches; against a higher rate, B never
    succeeds where A fails (more spending on the same path cannot help)."""
    same = _run(small(), rules, history, compare_strategy=small().spending.strategy)
    assert same.paired is not None and same.comparison is not None
    assert same.paired.only_a == same.paired.only_b == 0
    assert (
        same.paired.ending_balance_difference.p10 == same.paired.ending_balance_difference.p90 == 0
    )
    assert same.comparison.path_summaries == same.main.path_summaries
    more = SpendingStrategy(kind="fixed_real", rate=D("0.08"), start_year=2026)
    res = _run(small(), rules, history, compare_strategy=more)
    assert res.paired is not None and res.comparison is not None
    assert res.paired.only_b == 0
    assert [p.label for p in res.comparison.path_summaries] == [
        p.label for p in res.main.path_summaries
    ]
    assert res.paired.ending_balance_difference.p90 <= 0


def test_percentile_ordering_and_balances_not_negative(
    rules: list[TaxRules], history: HistoricalSeries
) -> None:
    res = _run(small(rate="0.07"), rules, history)
    for bands in (res.main.balance_bands, res.main.spending_bands):
        for b in bands:
            assert 0 <= b.p10 <= b.p25 <= b.p50 <= b.p75 <= b.p90
    shares = [y.share for y in res.main.short_by_year]
    assert shares == sorted(shares) and all(0 <= s <= 1 for s in shares)
    assert res.main.short_by_year[-1].share == 1 - res.main.success_rate
    assert sum(b.count for b in res.main.ending_histogram) == 40


@settings(max_examples=60, deadline=None)
@given(st.lists(st.decimals(-(10**6), 10**6, places=2), min_size=1, max_size=40))
def test_percentiles_are_ordered(values: list[Decimal]) -> None:
    p = percentiles(values)
    assert min(values) <= p.p10 <= p.p25 <= p.p50 <= p.p75 <= p.p90 <= max(values)
    assert percentile(sorted(values), 0) == min(values)
    assert percentile(sorted(values), 100) == max(values)


@settings(
    max_examples=6, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture]
)
@given(st.integers(20, 60), st.integers(1, 40), st.integers(0, 10**6))
def test_success_rate_bounded_and_monotone_in_spending(
    rules: list[TaxRules], history: HistoricalSeries, lo: int, step: int, seed: int
) -> None:
    """On the same paths, a higher spending rate never raises the success rate."""
    a, b = D(lo) / 1000, D(lo + step) / 1000
    base = small(years=10)
    ra = _run(with_strategy(base, SpendingStrategy(kind="fixed_real", rate=a, start_year=2026)),
              rules, history, seed=seed, paths=15)  # fmt: skip
    rb = _run(with_strategy(base, SpendingStrategy(kind="fixed_real", rate=b, start_year=2026)),
              rules, history, seed=seed, paths=15)  # fmt: skip
    assert 0 <= rb.main.success_rate <= ra.main.success_rate <= 1
    assert all(p.ending_balance_real >= 0 for p in ra.main.path_summaries)


def test_time_bound_truncates_and_says_so(rules: list[TaxRules], history: HistoricalSeries) -> None:
    calls = [0]

    def stop() -> bool:
        calls[0] += 1
        return calls[0] > 10

    res = simulate(small(), rules, history, SimulationRequest(stress=False), should_stop=stop)
    assert res.truncated and res.paths_completed == 10 and res.paths_requested == 40
    assert res.main.paths == 10
    full = _run(small(), rules, history)
    assert res.main.path_summaries == full.main.path_summaries[:10]


def test_progress_and_custom_evaluator_are_used(
    rules: list[TaxRules], history: HistoricalSeries
) -> None:
    seen: list[tuple[int, int]] = []
    used = [0]

    def evaluate(*args: Any) -> Any:
        used[0] += 1
        return evaluate_serial(*args)

    simulate(
        small(),
        rules,
        history,
        SimulationRequest(stress=False, paths=5),
        evaluate_many=evaluate,
        progress=lambda d, t: seen.append((d, t)),
    )
    assert used[0] == 1 and seen[-1] == (5, 5)


def test_historical_replay_lists_worst_start_years(
    rules: list[TaxRules], history: HistoricalSeries
) -> None:
    """Every rolling start year with a complete 30-year window, 1891-1991; the worst is a year
    whose replay ran short first (or ended lowest), and the dataset is named."""
    s = small(years=30, rate="0.06").model_copy(
        update={"market": MarketSettings(model="historical")}
    )
    res = _run(s, rules, history)
    starts = [p.origin_year for p in res.main.path_summaries]
    assert starts == list(range(1891, 1992))
    assert res.dataset == "JST R6 test copy"
    worst = res.main.worst
    assert worst.origin_year is not None and worst.label == f"historical {worst.origin_year}"
    failed = [p for p in res.main.path_summaries if not p.success]
    if failed:
        assert not worst.success
        assert worst.first_shortfall_year == min(p.first_shortfall_year or 9999 for p in failed)


def test_stress_rows_and_stress_model(rules: list[TaxRules], history: HistoricalSeries) -> None:
    res = simulate(small(), rules, history, SimulationRequest(paths=5))
    assert [r.name for r in res.stress] == [
        "crash_early", "great_depression", "stagflation", "lost_decade", "high_inflation",
        "weak_dollar",
    ]  # fmt: skip
    assert all(r.description for r in res.stress)
    s = small().model_copy(update={"market": MarketSettings(model="stress")})
    paths = build_paths(s, s.market, history)
    assert paths[0].label == "stress: Crash in years 1-3"
    run = _run(s, rules, history)
    assert run.paths_completed == 6 and run.stress == ()


def test_fixed_model_has_no_paths(rules: list[TaxRules], history: HistoricalSeries) -> None:
    s = small().model_copy(update={"market": MarketSettings()})
    with pytest.raises(ValueError, match="fixed"):
        _run(s, rules, history)
