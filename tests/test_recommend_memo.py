"""C3: a recommendation run evaluates every distinct candidate scenario once and answers repeats
from its in-memory memo (keyed on the scenario hash). Nothing about the memo reaches the result:
with the candidate count fixed (not time-bound) the stored JSON is identical with or without the
stats. Synthetic data only."""

from __future__ import annotations

from collections.abc import Sequence

import pytest

from planner_api.simulation import history
from planner_engine.markets.returns import YearlyPath
from planner_engine.projection import Scenario
from planner_engine.recommend.advisor import SearchStats, recommend, serial_evaluator
from planner_engine.recommend.levers import snapshot
from planner_engine.recommend.models import RecommendationResult, RecommendRequest
from planner_engine.simulate.models import PathOutcome
from test_recommend import RULES, worker


def _run(
    max_candidates: int, stats: SearchStats | None = None
) -> tuple[RecommendationResult, list[str]]:
    seen: list[str] = []
    inner = serial_evaluator(RULES)

    def evaluate(scenario: Scenario, paths: Sequence[YearlyPath]) -> list[PathOutcome]:
        seen.append(snapshot(scenario)[1])
        return inner(scenario, paths)

    request = RecommendRequest(paths=2, seed=4, max_candidates=max_candidates)
    result = recommend(
        Scenario.model_validate(worker()),
        RULES,
        history(),
        request,
        evaluate=evaluate,
        stats=stats,
    )
    return result, seen


def test_each_distinct_candidate_is_evaluated_once() -> None:
    stats = SearchStats()
    result, seen = _run(14, stats)
    assert len(seen) == len(set(seen)) == result.evaluations == stats.evaluated
    # Every decision re-runs the incumbent as its first option: answered from the memo.
    assert stats.memo_hits >= 3
    assert result.truncated  # the candidate cap, not the clock, ended this run


def test_the_result_is_identical_with_and_without_stats() -> None:
    with_stats, _ = _run(14, SearchStats())
    without, _ = _run(14)
    assert with_stats.model_dump_json() == without.model_dump_json()


def test_a_run_is_repeatable_with_the_same_candidate_count() -> None:
    first, a = _run(10)
    second, b = _run(10)
    assert first.model_dump_json() == second.model_dump_json()
    assert a == b  # the same candidates in the same order


def test_a_bigger_budget_only_adds_candidates() -> None:
    _, small = _run(8)
    _, big = _run(12)
    assert big[: len(small)] == small and len(big) > len(small)


@pytest.mark.parametrize("cap", [1, 5])
def test_the_cap_bounds_the_evaluations(cap: int) -> None:
    stats = SearchStats()
    result, seen = _run(cap, stats)
    assert result.evaluations == len(seen) == cap and result.truncated
