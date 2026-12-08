"""Smoke test of scripts/bench_engine.py on the small sample (not the full benchmark)."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import bench_engine

from planner_engine.projection import Scenario, project


def test_variants_are_valid_scenarios() -> None:
    v = bench_engine.variants()
    assert len(v) == 6
    for data in v.values():
        Scenario.model_validate(data)
    bench = Scenario.model_validate(v["bench"])
    assert bench.ss_claim_early_reinvest and len(bench.properties) == 2
    assert any(p.rented for p in bench.properties) and any(p.sold_year for p in bench.properties)


def test_counter_counts_project_runs_and_restores() -> None:
    rules = bench_engine.load_rules()
    s = Scenario.model_validate(bench_engine.sample_data())
    with bench_engine.count_project_calls() as counter:
        project(s, rules)
        project(s, rules)
    assert counter[0] == 2
    with bench_engine.count_project_calls() as again:
        pass
    assert again[0] == 0


def test_operations_run_on_the_sample() -> None:
    rules = bench_engine.load_rules()
    s = Scenario.model_validate(bench_engine.sample_data())
    ops = bench_engine.operations(s, rules)
    assert list(ops) == ["project", "compare_claiming", "analyze_levers", "recommend"]
    secs, calls = bench_engine.time_op(ops["project"], repeats=1)
    assert calls == 1 and secs < 5
    _, lever_calls = bench_engine.time_op(ops["analyze_levers"], repeats=1)
    assert lever_calls > 1
