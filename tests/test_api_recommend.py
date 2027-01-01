"""API (step 12b): recommendation runs, acceptance 20 (each scenario shows a working-years
recommendation and a retirement recommendation per location, each with its reason, runner-up
and score gap) and 21 (re-running after a weight or input change keeps the earlier run listed
with its snapshot), the diff, apply-as-new-version, the presets and schema 8 -> 9."""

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
from planner_engine.projection import Scenario, project
from shared import make_plan
from test_recommend import worker


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("SIMULATION_WORKERS", "1")
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _run(client: TestClient, pid: int, version: int, body: dict[str, Any]) -> dict[str, Any]:
    r = client.post(f"/api/plans/{pid}/versions/{version}/recommend?wait=300", json=body)
    assert r.status_code == 202, r.text
    run = r.json()
    for _ in range(3000):
        if run["status"] in ("done", "failed"):
            break
        time.sleep(0.1)
        run = client.get(f"/api/recommend/jobs/{run['id']}").json()
    assert run["status"] == "done", run
    return run


def _moving() -> dict[str, Any]:
    """The worker plan with a move: McCall to 2039, then Sulmona."""
    s = worker()
    sample = sample_scenario()
    s["locations"] = sample["locations"]
    s["assumptions"] = {"fx": {"EUR": "1.0957"}}
    s["location_timeline"] = [
        {"location_id": "us-id-mccall", "start_year": 2026},
        {"location_id": "it-sulmona", "start_year": 2040},
    ]
    return s


def _check_decision(d: dict[str, Any]) -> None:
    assert d["reason"]
    if d["status"] == "searched" and len(d["candidates"]) > 1:
        assert d["chosen"] and d["runner_up"] and d["score_gap"] is not None
        assert d["relative_gap"] is not None
        assert d["candidates"][0]["key"] == d["chosen"]
        assert d["candidates"][1]["key"] == d["runner_up"]


def test_acceptance_20_working_and_per_location_recommendations(client: TestClient) -> None:
    pid = make_plan(client, _moving(), "Rec")
    run = _run(client, pid, 1, {"paths": 2, "seed": 4})
    res = run["result"]
    assert res["disclaimer"].startswith("Planning estimates, not personalised")
    working = res["working"]["decisions"]
    assert any(d["status"] == "searched" for d in working)
    for d in working:
        _check_decision(d)
    cards = res["retirement"]
    assert [c["location_id"] for c in cards] == ["us-id-mccall", "it-sulmona"]
    assert cards[1]["currency"] == "EUR" and cards[1]["first_year"] == 2040
    for card in cards:
        keys = {d["key"] for d in card["decisions"]}
        assert f"withdrawal:{card['location_id']}" in keys
        assert f"conversion:{card['location_id']}" in keys
        searched = [d for d in card["decisions"] if d["status"] == "searched"]
        assert searched
        for d in card["decisions"]:
            _check_decision(d)
        assert card["spending_settings"]
    assert cards[1]["spending_settings"][0]["note"].startswith("EUR")
    # Per-location withdrawal policies: the Sulmona one applies only in Sulmona's years.
    final = Scenario.model_validate(res["recommended_scenario"])
    assert set(final.strategy.withdrawal_by_location) <= {"us-id-mccall", "it-sulmona"}


def test_acceptance_21_history_snapshot_diff_and_apply(client: TestClient) -> None:
    pid = make_plan(client, worker(), "Rec")
    first = _run(client, pid, 1, {"paths": 2, "seed": 4})
    presets = client.get("/api/recommend/presets").json()["presets"]
    second = _run(client, pid, 1, {"paths": 2, "seed": 4, "weights": presets["safety_first"]})
    # An input change: a new version with more spending, run again.
    v1 = client.get(f"/api/plans/{pid}/versions/1").json()["scenario"]
    v2 = copy.deepcopy(v1)
    v2["spending"]["annual"] = "70000.00"
    r = client.post(f"/api/plans/{pid}/versions", json={"scenario": v2, "note": "spend more"})
    assert r.status_code == 201, r.text
    third = _run(client, pid, 2, {"paths": 2, "seed": 4})

    listed = client.get(f"/api/plans/{pid}/recommendations").json()
    assert [x["id"] for x in listed] == [third["id"], second["id"], first["id"]]
    assert [x["version"] for x in listed] == [2, 1, 1]
    assert listed[2]["weights"] == first["weights"] != listed[1]["weights"]
    assert all(x["result"] is None for x in listed)
    latest = client.get(f"/api/plans/{pid}/recommendations/latest").json()
    assert latest["id"] == third["id"] and latest["result"]
    assert (
        client.get(f"/api/plans/{pid}/recommendations/latest?version=1").json()["id"]
        == (second["id"])
    )
    # The earlier run keeps its snapshot: version 1's inputs and the balanced weights.
    snap = client.get(f"/api/recommend/jobs/{first['id']}/snapshot").json()
    assert snap["version"] == 1 and snap["snapshot"]["seed"] == 4
    assert snap["snapshot"]["scenario"]["spending"]["annual"] == "60000.00"
    assert snap["snapshot"]["weights"] == first["weights"]
    assert snap["rules_hash"] and snap["engine_version"]
    # Diffs: weights between the first two, inputs against the third.
    d2 = client.get(f"/api/recommend/jobs/{second['id']}/diff").json()
    assert d2["weights_changed"] and not d2["inputs_changed"]
    assert d2["decisions"] and all("old" in x and "new" in x for x in d2["decisions"])
    d3 = client.get(f"/api/recommend/jobs/{third['id']}/diff?against={first['id']}").json()
    assert d3["inputs_changed"] and not d3["weights_changed"]
    assert client.get(f"/api/recommend/jobs/{first['id']}/diff").status_code == 404
    # Apply makes a NEW version; the versions the runs used stay as saved.
    a = client.post(f"/api/recommend/jobs/{second['id']}/apply", json={"label": "rec"})
    assert a.status_code == 201, a.text
    nv = a.json()
    assert nv["number"] == 3 and nv["label"] == "rec"
    assert nv["scenario"]["recommendation"]["weights"] == second["weights"]
    assert "Recommendation run" in nv["note"]
    assert client.get(f"/api/plans/{pid}/versions/1").json()["scenario"] == v1
    assert client.get(f"/api/recommend/jobs/{second['id']}").json()["applied_version"] == 3
    # Re-running the applied version keeps every earlier run listed.
    _run(client, pid, 3, {"paths": 2, "seed": 4, "max_candidates": 3})
    assert len(client.get(f"/api/plans/{pid}/recommendations").json()) == 4


def test_unknown_and_unfinished_runs(client: TestClient) -> None:
    assert client.get("/api/recommend/jobs/999").status_code == 404
    assert client.get("/api/plans/999/recommendations").status_code == 404
    pid = make_plan(client, worker(), "Rec")
    assert client.get(f"/api/plans/{pid}/recommendations/latest").status_code == 404
    bad = client.post(f"/api/plans/{pid}/versions/1/recommend", json={"paths": 0})
    assert bad.status_code == 422


def test_schema_v8_plan_loads_and_projects_unchanged() -> None:
    """A step 12 (schema 8) scenario has no recommendation settings, allocation or per-location
    withdrawal policies: v9 adds the defaults and the projection is exactly the step 12 one."""
    assert SCHEMA_VERSION >= 9  # 10 (FEIE checkboxes) adds only defaults that change nothing
    v8: dict[str, Any] = copy.deepcopy(sample_scenario())
    v8.pop("recommendation", None)
    v8.pop("allocation", None)
    v9 = upgrade_scenario(v8, 8, target=9)
    assert v9["allocation"] is None
    assert v9["strategy"]["withdrawal_by_location"] == {}
    assert v9["recommendation"]["weights"]["spending"] == "1"
    rules = verified_rules(rules_dir())
    a = project(Scenario.model_validate(v8), rules)
    b = project(Scenario.model_validate(v9), rules)
    assert a.rows == b.rows and a.summary == b.summary
    assert Scenario.model_validate(v9).recommendation == Scenario.model_validate(v8).recommendation


def _slow_evaluator(
    monkeypatch: pytest.MonkeyPatch, on_call: Any = None, clock_step: float = 100.0
) -> list[float]:
    """Every candidate evaluation costs `clock_step` fake seconds on the run's clock."""
    from planner_api import recommendations as rec

    now = [1000.0]
    calls = [0]
    monkeypatch.setattr(rec.time, "monotonic", lambda: now[0])
    real = rec.serial_evaluator

    def slow(rules: Any) -> Any:
        inner = real(rules)

        def evaluate(scenario: Any, paths: Any) -> Any:
            calls[0] += 1
            now[0] += clock_step
            if on_call:
                on_call(calls[0])
            return inner(scenario, paths)

        return evaluate

    monkeypatch.setattr(rec, "serial_evaluator", slow)
    return now


def test_long_search_is_not_cut_by_the_old_300_s(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = _slow_evaluator(monkeypatch)
    pid = make_plan(client, _moving(), "Long")
    run = _run(client, pid, 1, {"paths": 2, "seed": 4})
    assert clock[0] - 1000.0 > 300  # well past the old limit
    assert run["truncated"] is False and run["result"]["truncated"] is False


def test_stop_ends_run_with_partial_result_and_duplicate_start_returns_it(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading

    reached, gate = threading.Event(), threading.Event()

    def on_call(n: int) -> None:
        if n == 3:
            reached.set()
            assert gate.wait(60)

    _slow_evaluator(monkeypatch, on_call, clock_step=1.0)
    pid = make_plan(client, _moving(), "Stop")
    body = {"paths": 2, "seed": 4}
    first = client.post(f"/api/plans/{pid}/versions/1/recommend", json=body).json()
    assert reached.wait(60)
    again = client.post(f"/api/plans/{pid}/versions/1/recommend", json=body).json()
    assert again["id"] == first["id"]
    assert len(client.get(f"/api/plans/{pid}/recommendations").json()) == 1
    assert client.post(f"/api/recommend/jobs/{first['id']}/stop").status_code == 202
    gate.set()
    run = client.get(f"/api/recommend/jobs/{first['id']}").json()
    for _ in range(600):
        if run["status"] in ("done", "failed"):
            break
        time.sleep(0.1)
        run = client.get(f"/api/recommend/jobs/{run['id']}").json()
    assert run["status"] == "done" and run["truncated"] is True
    assert run["result"]["truncated_reason"] == "you stopped the search"
    # Stopping a finished run changes nothing.
    assert client.post(f"/api/recommend/jobs/{run['id']}/stop").json()["status"] == "done"
