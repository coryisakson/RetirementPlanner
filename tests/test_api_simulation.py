"""API (step 12): simulation jobs (run, poll, list, stored seed and result), the defaults
endpoint with the dataset's source, the success rate in the scenario comparison, schema
7 -> 8, and the process pool giving the same outcomes as a serial run."""

from __future__ import annotations

import copy
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection import rules_dir, verified_rules
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_api.simulation import evaluate_parallel, history
from planner_engine.markets.models import MarketSettings
from planner_engine.markets.paths import model_paths
from planner_engine.projection import Scenario, project
from planner_engine.simulate.run import evaluate_serial
from test_api_strategies import small


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("SIMULATION_WORKERS", "1")
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _plan(client: TestClient, scenario: dict[str, Any], name: str = "Small") -> int:
    r = client.post("/api/plans", json={"name": name, "scenario": scenario})
    assert r.status_code == 201, r.text
    return int(r.json()["id"])


def _mc(scenario: dict[str, Any], **market: Any) -> dict[str, Any]:
    s = copy.deepcopy(scenario)
    s["market"] = {"model": "lognormal", "paths": 12, "seed": 5, **market}
    s["spending"]["strategy"] = {"kind": "guardrails", "rate": "0.045"}
    return s


def _run(client: TestClient, pid: int, body: dict[str, Any], version: int = 1) -> dict[str, Any]:
    r = client.post(f"/api/plans/{pid}/versions/{version}/simulate?wait=120", json=body)
    assert r.status_code == 202, r.text
    job = r.json()
    for _ in range(600):
        if job["status"] in ("done", "failed"):
            break
        time.sleep(0.1)
        job = client.get(f"/api/simulation/jobs/{job['id']}").json()
    assert job["status"] == "done", job
    return job


def test_defaults_name_the_dataset_and_its_licence(client: TestClient) -> None:
    body = client.get("/api/simulation/defaults").json()
    ds = body["dataset"]
    assert ds["first_year"] == 1891 and ds["last_year"] == 2020
    assert "macrohistory.net" in ds["source"] and "CC BY-NC-SA 4.0" in ds["source"]
    assert "not forecasts" in body["parameters"]["source"]
    assert body["stress"][0]["name"] == "crash_early"
    assert "guardrails" in body["spending_kinds"] and body["max_paths"] == 10000


def test_simulation_job_runs_stores_seed_and_lists(client: TestClient) -> None:
    pid = _plan(client, _mc(small()))
    job = _run(client, pid, {"stress": False})
    res = job["result"]
    assert job["seed"] == 5 and res["seed"] == 5 and res["market"]["seed"] == 5
    assert job["paths_done"] == job["paths_total"] == 12
    assert job["success_rate"] == res["main"]["success_rate"]
    assert res["main"]["description"].startswith("guardrails")
    assert res["runtime_seconds"] is not None and not res["truncated"]
    listed = client.get(f"/api/plans/{pid}/versions/1/simulate").json()
    assert [j["id"] for j in listed] == [job["id"]] and listed[0]["result"] is None
    # Same version, same seed: the same result (apart from the runtime).
    again = _run(client, pid, {"stress": False})["result"]
    for r in (res, again):
        r.pop("runtime_seconds")
    assert again == res


def test_request_overrides_and_compare_strategy(client: TestClient) -> None:
    pid = _plan(client, _mc(small()))
    body = {
        "stress": False,
        "paths": 6,
        "seed": 9,
        "compare_strategy": {"kind": "constant_percent", "rate": "0.04"},
    }
    res = _run(client, pid, body)["result"]
    assert res["seed"] == 9 and res["paths_completed"] == 6
    assert res["comparison"]["description"] == "constant 4.00% of each year's portfolio"
    pair = res["paired"]
    assert pair["both_succeed"] + pair["only_a"] + pair["only_b"] + pair["neither"] == 6


def test_fixed_market_model_is_rejected(client: TestClient) -> None:
    pid = _plan(client, small())
    r = client.post(f"/api/plans/{pid}/versions/1/simulate", json={})
    assert r.status_code == 422
    assert "market model" in r.json()["detail"][0]["msg"]


def test_fixed_plan_runs_with_a_one_off_market_override(client: TestClient) -> None:
    """The Market risk run button: a plan with no market model runs random paths through the
    request's market, which is stored with the job; the saved version keeps "fixed"."""
    scenario = small()
    pid = _plan(client, scenario)
    job = _run(client, pid, {"stress": False, "market": {"model": "lognormal", "paths": 4}})
    assert job["model"] == "lognormal" and job["paths_total"] == 4
    stored = client.get(f"/api/plans/{pid}/versions/1").json()
    assert stored["scenario"]["market"]["model"] == "fixed"


def test_paths_centred_on_the_plan_returns(client: TestClient) -> None:
    """Use my plan's averages: the dataset's volatility and correlation with the plan's fixed
    returns and inflation as means is a valid saved parameter set."""
    defaults = client.get("/api/simulation/defaults").json()["parameters"]
    scenario = small()
    returns = {"stocks": "0.06", "bonds": "0.035", "cash": "0.02", "real_estate": "0.04"}
    a = {"inflation": "0.025", "returns": returns}
    scenario["assumptions"] = a
    mean = {**defaults["mean"], **a["returns"], "inflation": a["inflation"]}
    pid = _plan(client, _mc(scenario, parameters={**defaults, "mean": mean}))
    res = _run(client, pid, {"stress": False})["result"]
    assert {k: float(v) for k, v in res["parameters"]["mean"].items()} == {
        k: float(v) for k, v in mean.items()
    }
    assert res["parameters"]["vol"] == defaults["vol"]


def test_comparison_shows_the_latest_success_rate(client: TestClient) -> None:
    a = _plan(client, _mc(small()), "A")
    b = _plan(client, small(), "B")
    job = _run(client, a, {"stress": False})
    r = client.post(
        "/api/compare",
        json={"items": [{"plan_id": a, "version": 1}, {"plan_id": b, "version": 1}]},
    )
    assert r.status_code == 200, r.text
    row = next(m for m in r.json()["comparison"]["metrics"] if m["key"] == "success_rate")
    assert row["values"] == [job["success_rate"], None]
    assert row["winners"] == [0]


def test_schema_v7_plan_loads_and_projects_unchanged() -> None:
    """A step 11 (schema 7) scenario has no spending strategy or market model: v8 adds "fixed"
    for both and the projection is exactly the step 11 one."""
    assert SCHEMA_VERSION >= 8  # step 12b bumped it to 9 (recommendation settings)
    v7: dict[str, Any] = copy.deepcopy(sample_scenario())
    v7["spending"].pop("strategy", None)
    v7.pop("market", None)
    v8 = upgrade_scenario(v7, 7, target=8)
    assert v8["spending"]["strategy"] == {"kind": "fixed"}
    assert v8["market"] == {"model": "fixed"}
    rules = verified_rules(rules_dir())
    a = project(Scenario.model_validate(v7), rules)
    b = project(Scenario.model_validate(v8), rules)
    assert a.rows == b.rows and a.summary == b.summary


def test_import_of_a_v7_file_is_upgraded(client: TestClient) -> None:
    v7 = copy.deepcopy(sample_scenario())
    v7["spending"].pop("strategy", None)
    v7.pop("market", None)
    export = {
        "format": "retirement-planner.plan",
        "export_version": 1,
        "plan": {"name": "Pre-12"},
        "versions": [
            {"number": 1, "schema_version": 7, "created_at": "2026-12-01T00:00:00Z", "scenario": v7}
        ],
    }
    r = client.post("/api/plans/import", json=export)
    assert r.status_code == 201, r.text
    stored = client.get(f"/api/plans/{r.json()['id']}/versions/1").json()
    assert stored["schema_version"] == SCHEMA_VERSION
    assert stored["scenario"]["market"]["model"] == "fixed"
    assert stored["scenario"]["spending"]["strategy"]["kind"] == "fixed"


def test_process_pool_matches_serial(monkeypatch: pytest.MonkeyPatch) -> None:
    """Paths evaluated in 2 worker processes give exactly the serial outcomes, in path order."""
    monkeypatch.setenv("SIMULATION_WORKERS", "2")
    scenario = Scenario.model_validate(_mc(small()))
    rules = verified_rules(rules_dir())
    years = scenario.horizon_end - scenario.start_year + 1
    paths = model_paths(MarketSettings(model="lognormal", seed=3), history(), 2026, years, paths=20)
    par = evaluate_parallel(scenario, rules, paths, lambda: False, lambda d, t: None)
    ser = evaluate_serial(scenario, rules, paths, lambda: False, lambda d, t: None)
    assert par == ser and [o.index for o in par] == list(range(20))
