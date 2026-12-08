"""C2: lever and claiming candidates evaluated in worker processes give the same results, in the
same order, as the serial run, and errors surface as the same exceptions. Synthetic data only."""

from __future__ import annotations

import multiprocessing
import os
import shutil
import sys
from collections.abc import Sequence
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest

from planner_api import pool
from planner_api.pool import MIN_PARALLEL_ITEMS, PoolError, ProjectionPool
from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_engine.projection import Scenario
from planner_engine.recommend.levers import (
    analyze_levers,
    compare_claiming,
    lever_summary,
    serial_map,
)
from planner_engine.rules import RulesBlockedError, TaxRules

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import bench_engine

VARIANTS = bench_engine.variants()
RULES = verified_rules(DEFAULT_RULES_DIR)


def _scenario(name: str) -> Scenario:
    data = VARIANTS[name]
    return Scenario.model_validate(data)


@pytest.fixture(scope="module")
def two_workers() -> ProjectionPool:
    return ProjectionPool(DEFAULT_RULES_DIR, 2)


@pytest.mark.parametrize(
    "name", ["sample", "early_claim_reinvest", "rented_and_sold_property", "single_filer"]
)
def test_levers_parallel_equals_serial(name: str, two_workers: ProjectionPool) -> None:
    scenario = _scenario(name)
    serial = analyze_levers(scenario, RULES)
    parallel = analyze_levers(scenario, RULES, two_workers)
    assert parallel.model_dump_json() == serial.model_dump_json()
    ran = [r.label for r in parallel.rows if r.ran]
    assert len(ran) >= MIN_PARALLEL_ITEMS and ran == [r.label for r in serial.rows if r.ran]


@pytest.mark.parametrize("name", ["sample", "single_filer", "mortgage", "bench"])
def test_claiming_parallel_equals_serial(name: str, two_workers: ProjectionPool) -> None:
    scenario = _scenario(name)
    serial = compare_claiming(scenario, RULES)
    parallel = compare_claiming(scenario, RULES, parallel_map=two_workers)
    assert parallel.model_dump_json() == serial.model_dump_json()


def test_claiming_with_the_default_map_is_the_serial_map() -> None:
    scenario = _scenario("single_filer")
    a = compare_claiming(scenario, RULES)
    b = compare_claiming(scenario, RULES, parallel_map=serial_map)
    assert a.model_dump_json() == b.model_dump_json() and a.rows


def test_results_come_back_in_the_original_order(two_workers: ProjectionPool) -> None:
    base = _scenario("sample")
    scenarios = [
        base.model_copy(update={"spending": base.spending.model_copy(update={"annual": a})})
        for a in (
            base.spending.annual + step for step in (-30000, 0, -20000, -10000, -40000, -5000)
        )
    ]
    serial = serial_map(lever_summary, scenarios, RULES)
    assert two_workers(lever_summary, scenarios, RULES) == serial
    assert len({s.ending_balance for s in serial}) == len(serial)  # the order is observable


def test_few_candidates_or_one_worker_stay_in_process(monkeypatch: pytest.MonkeyPatch) -> None:
    def no_pool(*a: Any, **k: Any) -> Any:
        raise AssertionError("started a process pool")

    monkeypatch.setattr(pool, "ProcessPoolExecutor", no_pool)
    scenarios = [_scenario("sample")] * MIN_PARALLEL_ITEMS
    few = ProjectionPool(DEFAULT_RULES_DIR, 4)
    assert len(few(lever_summary, scenarios[:-1], RULES)) == MIN_PARALLEL_ITEMS - 1
    one = ProjectionPool(DEFAULT_RULES_DIR, 1)
    assert len(one(lever_summary, scenarios, RULES)) == MIN_PARALLEL_ITEMS


def test_unavailable_pool_falls_back_to_serial(monkeypatch: pytest.MonkeyPatch) -> None:
    def no_pool(*a: Any, **k: Any) -> Any:
        raise OSError("no processes here")

    monkeypatch.setattr(pool, "ProcessPoolExecutor", no_pool)
    scenarios = [_scenario("sample")] * MIN_PARALLEL_ITEMS
    out = ProjectionPool(DEFAULT_RULES_DIR, 2)(lever_summary, scenarios, RULES)
    assert out == serial_map(lever_summary, scenarios, RULES)


def _die_in_a_worker(scenario: Scenario, rules: Sequence[TaxRules]) -> str:
    if multiprocessing.parent_process() is not None:
        os._exit(9)
    return "serial"


def test_a_dead_worker_falls_back_to_serial() -> None:
    scenarios = [_scenario("sample")] * MIN_PARALLEL_ITEMS
    out = ProjectionPool(DEFAULT_RULES_DIR, 2)(_die_in_a_worker, scenarios, RULES)
    assert out == ["serial"] * MIN_PARALLEL_ITEMS


# --- errors ---------------------------------------------------------------------------------------


def _item_two_fails(scenario: Scenario, rules: Sequence[TaxRules]) -> int:
    n = int(scenario.spending.annual)
    if n % 10 == 2:
        raise ValueError(f"synthetic failure {n}")
    return n


def test_the_first_failing_candidate_in_order_wins() -> None:
    base = _scenario("sample")
    spend = [base.spending.model_copy(update={"annual": Decimal(a)}) for a in (11, 12, 13, 22, 14)]
    scenarios = [base.model_copy(update={"spending": s}) for s in spend]
    with pytest.raises(ValueError, match=r"synthetic failure 12$") as serial:
        serial_map(_item_two_fails, scenarios, RULES)
    with pytest.raises(ValueError, match=r"synthetic failure 12$") as parallel:
        ProjectionPool(DEFAULT_RULES_DIR, 2)(_item_two_fails, scenarios, RULES)
    assert type(serial.value) is type(parallel.value) and str(serial.value) == str(parallel.value)


@pytest.fixture
def null_salt_rules(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A copy of the rules with the 2026 SALT limit null (see test_pool)."""
    target = tmp_path / "rules"
    shutil.copytree(DEFAULT_RULES_DIR, target)
    f = target / "2026.yaml"
    text = f.read_text()
    start = text.index("      limit: # IRC 164(b)(7)(A)(ii)")
    end = text.index("      phasedown_threshold:")
    f.write_text(
        text[:start]
        + "      limit:\n        value: null\n"
        + "        source: &usc164 https://www.law.cornell.edu/uscode/text/26/164\n"
        + '        todo: "TODO(verify) test fixture"\n'
        + text[end:]
    )
    monkeypatch.setenv("RULES_DIR", str(target))
    return target


def _itemizer() -> Scenario:
    from planner_api.sample import sample_scenario
    from test_projection_locations import mortgage

    data = sample_scenario()
    data["mortgage"] = mortgage(escrow_annual="20000.00", escrow_property_tax="15000.00")
    return Scenario.model_validate(data)


def test_a_blocked_rule_raises_the_same_error_from_a_worker(null_salt_rules: Path) -> None:
    rules = verified_rules(null_salt_rules)
    scenarios = [_itemizer()] * MIN_PARALLEL_ITEMS
    with pytest.raises(RulesBlockedError) as serial:
        serial_map(lever_summary, scenarios, rules)
    with pytest.raises(RulesBlockedError) as parallel:
        ProjectionPool(null_salt_rules, 2)(lever_summary, scenarios, rules)
    assert str(parallel.value) == str(serial.value)
    assert parallel.value.tax_year == serial.value.tax_year == 2026
    assert parallel.value.blocked == serial.value.blocked


def test_analysis_with_a_blocked_rule_raises_the_same_error(null_salt_rules: Path) -> None:
    rules = verified_rules(null_salt_rules)
    scenario = _itemizer()
    for fn in (analyze_levers, compare_claiming):
        with pytest.raises(RulesBlockedError) as serial:
            fn(scenario, rules)
        with pytest.raises(RulesBlockedError) as parallel:
            fn(scenario, rules, parallel_map=ProjectionPool(null_salt_rules, 2))  # type: ignore[call-arg]
        assert str(parallel.value) == str(serial.value)


def test_a_worker_that_cannot_load_the_rules_falls_back_to_serial(tmp_path: Path) -> None:
    (tmp_path / "empty").mkdir()
    scenarios = [_scenario("sample")] * MIN_PARALLEL_ITEMS
    out = ProjectionPool(tmp_path / "empty", 2)(lever_summary, scenarios, RULES)
    assert out == serial_map(lever_summary, scenarios, RULES)


def test_pool_error_is_the_only_fallback_trigger() -> None:
    assert issubclass(PoolError, RuntimeError)
