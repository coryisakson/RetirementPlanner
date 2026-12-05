"""Process pools (Monte Carlo, recommendations): a worker's error reaches the run with its own
message (not BrokenProcessPool), a dead worker gives a clear error, and the default worker count
follows the container's cgroup limits."""

from __future__ import annotations

import os
import pickle
import shutil
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any, NoReturn

import pytest
from fastapi.testclient import TestClient

from planner_api import pool, recommendations, simulation
from planner_api.main import create_app
from planner_api.pool import PoolError, cgroup_cpu_limit, cgroup_memory_limit, default_workers
from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.recommendations import PoolEvaluator
from planner_api.sample import sample_scenario
from planner_api.simulation import evaluate_parallel, history
from planner_engine.markets.models import MarketSettings
from planner_engine.markets.paths import model_paths
from planner_engine.projection import Scenario
from planner_engine.rules import RulesBlockedError
from planner_engine.rules.requirements import BlockedValue
from test_projection_locations import mortgage

BLOCKED = r"(?s)Run blocked: tax rules for 2026 .*federal\.itemized\.salt\.limit"


def _die(*args: Any) -> NoReturn:
    """Replaces a worker task: the worker process exits at once, as an OOM kill would."""
    os._exit(9)


@pytest.fixture
def null_salt_rules(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A copy of the rules with the 2026 SALT limit null, used by the parent and the workers."""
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
    """The sample in McCall with a mortgage whose property tax is over the $10,000 floor."""
    data = sample_scenario()
    data["mortgage"] = mortgage(escrow_annual="20000.00", escrow_property_tax="15000.00")
    return Scenario.model_validate(data)


def _paths(scenario: Scenario, n: int) -> list[Any]:
    years = scenario.horizon_end - scenario.start_year + 1
    market = MarketSettings(model="lognormal", seed=3)
    return list(model_paths(market, history(), scenario.start_year, years, paths=n))


def test_rules_blocked_error_pickles() -> None:
    err = RulesBlockedError(2064, [BlockedValue("a.b", "TODO(verify) x", "SALT deduction")])
    back = pickle.loads(pickle.dumps(err))
    assert isinstance(back, RulesBlockedError)
    assert str(back) == str(err) and back.tax_year == 2064 and back.blocked == err.blocked


# --- error propagation through real worker processes ----------------------------------------------


def test_monte_carlo_pool_surfaces_the_blocked_rule(
    null_salt_rules: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SIMULATION_WORKERS", "2")
    scenario = _itemizer()
    rules = verified_rules(null_salt_rules)
    paths = _paths(scenario, simulation.CHUNK + 2)
    with pytest.raises(RulesBlockedError, match=BLOCKED) as caught:
        evaluate_parallel(scenario, rules, paths, lambda: False, lambda d, t: None)
    assert caught.value.blocked[0].path == "federal.itemized.salt.limit"


def test_recommendation_pool_surfaces_the_blocked_rule(null_salt_rules: Path) -> None:
    scenario = _itemizer()
    evaluator = PoolEvaluator(verified_rules(null_salt_rules), 2)
    try:
        with pytest.raises(RulesBlockedError, match=BLOCKED):
            evaluator(scenario, _paths(scenario, 4))
    finally:
        evaluator.close()


def test_worker_initializer_failure_is_reported(tmp_path: Path) -> None:
    scenario = _itemizer()
    evaluator = PoolEvaluator(verified_rules(DEFAULT_RULES_DIR), 2)
    try:
        # The workers find no rule files: every task reports the loader's error.
        (tmp_path / "empty").mkdir()
        with pytest.MonkeyPatch.context() as m:
            m.setenv("RULES_DIR", str(tmp_path / "empty"))
            with pytest.raises(PoolError, match="RuntimeError in a worker process: no rule files"):
                evaluator(scenario, _paths(scenario, 4))
    finally:
        evaluator.close()


def test_dead_worker_is_reported_in_monte_carlo(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SIMULATION_WORKERS", "2")
    monkeypatch.setattr(simulation, "_run_chunk", _die)
    scenario = _itemizer()
    paths = _paths(scenario, simulation.CHUNK + 2)
    with pytest.raises(PoolError, match=r"a worker process died \(memory\?\).* 2 worker"):
        evaluate_parallel(
            scenario, verified_rules(DEFAULT_RULES_DIR), paths, lambda: False, lambda d, t: None
        )


def test_dead_worker_is_reported_in_recommendations(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(recommendations, "_run_slice", _die)
    scenario = _itemizer()
    evaluator = PoolEvaluator(verified_rules(DEFAULT_RULES_DIR), 2)
    try:
        with pytest.raises(PoolError, match=r"a worker process died \(memory\?\).* 2 worker"):
            evaluator(scenario, _paths(scenario, 4))
    finally:
        evaluator.close()


# --- the same message through the API jobs --------------------------------------------------------


@pytest.fixture
def client(tmp_path: Path, null_salt_rules: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _finish(client: TestClient, url: str, job: dict[str, Any]) -> dict[str, Any]:
    for _ in range(600):
        if job["status"] in ("done", "failed"):
            break
        time.sleep(0.1)
        job = client.get(url.format(id=job["id"])).json()
    return job


@pytest.mark.parametrize(
    ("start", "body", "poll"),
    [
        ("simulate", {"paths": 10}, "/api/simulation/jobs/{id}"),
        ("recommend", {"paths": 10, "max_candidates": 3}, "/api/recommend/jobs/{id}"),
        ("optimize", {"max_evaluations": 3, "max_passes": 1}, "/api/optimizer/jobs/{id}"),
    ],
)
def test_jobs_fail_with_the_blocked_rule_message(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    start: str,
    body: dict[str, Any],
    poll: str,
) -> None:
    monkeypatch.setenv("SIMULATION_WORKERS", "2")
    data = _itemizer().model_dump(mode="json")
    data["market"] = {"model": "lognormal", "paths": 10, "seed": 5}
    r = client.post("/api/plans", json={"name": "Itemizer", "scenario": data})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    r = client.post(f"/api/plans/{pid}/versions/1/{start}?wait=120", json=body)
    assert r.status_code == 202, r.text
    job = _finish(client, poll, r.json())
    assert job["status"] == "failed"
    assert job["error"].startswith("Run blocked: tax rules for 2026"), job["error"]
    assert "federal.itemized.salt.limit" in job["error"]
    assert "BrokenProcessPool" not in job["error"]


# --- worker count from cgroup limits --------------------------------------------------------------


def _cg(root: Path, files: dict[str, str]) -> Path:
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text + "\n")
    return root


def test_cgroup_v2_limits(tmp_path: Path) -> None:
    # The live container: 2 CPUs, 2 GiB, while the host reports 24 CPUs.
    root = _cg(tmp_path, {"cpu.max": "200000 100000", "memory.max": str(2 * 1024**3)})
    assert cgroup_cpu_limit(root) == 2.0
    assert cgroup_memory_limit(root) == 2 * 1024**3
    assert default_workers(root, cpus=24) == 2


def test_cgroup_v2_memory_bound(tmp_path: Path) -> None:
    # 1 GiB: two 400 MB shares, one kept for the server -> 1 worker, even with 4 CPUs allowed.
    root = _cg(tmp_path, {"cpu.max": "400000 100000", "memory.max": str(1024**3)})
    assert default_workers(root, cpus=24) == 1
    root2 = _cg(tmp_path / "b", {"cpu.max": "max 100000", "memory.max": str(4 * 1024**3)})
    assert cgroup_cpu_limit(root2) is None
    assert default_workers(root2, cpus=24) == 8  # 10 shares - 1 = 9, capped at 8


def test_cgroup_v2_unlimited_and_fractional(tmp_path: Path) -> None:
    root = _cg(tmp_path, {"cpu.max": "max 100000", "memory.max": "max"})
    assert cgroup_cpu_limit(root) is None and cgroup_memory_limit(root) is None
    assert default_workers(root, cpus=6) == 6
    half = _cg(tmp_path / "h", {"cpu.max": "50000 100000"})
    assert default_workers(half, cpus=24) == 1


def test_cgroup_v1_limits(tmp_path: Path) -> None:
    root = _cg(
        tmp_path,
        {
            "cpu,cpuacct/cpu.cfs_quota_us": "300000",
            "cpu,cpuacct/cpu.cfs_period_us": "100000",
            "memory/memory.limit_in_bytes": str(9223372036854771712),  # v1 "no limit"
        },
    )
    assert cgroup_cpu_limit(root) == 3.0 and cgroup_memory_limit(root) is None
    assert default_workers(root, cpus=24) == 3


def test_no_cgroup_files_falls_back_to_cpus(tmp_path: Path) -> None:
    assert cgroup_cpu_limit(tmp_path) is None and cgroup_memory_limit(tmp_path) is None
    assert default_workers(tmp_path, cpus=24) == 8
    assert default_workers(tmp_path, cpus=3) == 3


def test_environment_overrides_the_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SIMULATION_WORKERS", "3")
    assert pool.workers() == 3
    monkeypatch.setenv("SIMULATION_WORKERS", "0")
    assert pool.workers() == 1
