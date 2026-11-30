"""API (step 10): optimizer jobs (run, poll, list, apply as a new version), scenario comparison
with CSV/JSON export, the Social Security cumulative series, and schema v4 -> v5."""

from __future__ import annotations

import copy
import csv
import io
import json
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
from test_api_strategies import small


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _plan(client: TestClient, scenario: dict[str, Any], name: str = "Small") -> int:
    r = client.post("/api/plans", json={"name": name, "scenario": scenario})
    assert r.status_code == 201, r.text
    return int(r.json()["id"])


REQ = {"limits": {"irmaa_tier": 1}, "max_evaluations": 25, "max_passes": 1}


def _run(client: TestClient, pid: int, body: dict[str, Any] = REQ) -> dict[str, Any]:
    r = client.post(f"/api/plans/{pid}/versions/1/optimize?wait=60", json=body)
    assert r.status_code == 202, r.text
    job = r.json()
    for _ in range(600):
        if job["status"] in ("done", "failed"):
            break
        time.sleep(0.1)
        job = client.get(f"/api/optimizer/jobs/{job['id']}").json()
    assert job["status"] == "done", job
    return job


def test_optimizer_job_runs_and_apply_saves_a_new_version(client: TestClient) -> None:
    pid = _plan(client, small())
    v1_before = client.get(f"/api/plans/{pid}/versions/1").json()
    job = _run(client, pid)
    res = job["result"]
    assert res["verified"] and all(b["unavoidable"] for b in res["breaches"])
    assert job["evaluations"] == res["evaluations"] and res["evaluations"] <= 25 + 4
    assert res["input_hash"] and res["reason"] and res["objective"] and res["algorithm"]
    assert res["strategy"]["roth_conversion"]["limits"]["irmaa_tier"] == 1

    listed = client.get(f"/api/plans/{pid}/versions/1/optimize").json()
    assert [j["id"] for j in listed] == [job["id"]] and listed[0]["result"] is None

    r = client.post(f"/api/optimizer/jobs/{job['id']}/apply", json={"label": "optimized"})
    assert r.status_code == 201, r.text
    v2 = r.json()
    assert v2["number"] == 2 and v2["label"] == "optimized"
    assert v2["note"].startswith(f"Optimizer run {job['id']} on version 1")
    # The old version is unchanged; the new one holds the schedule as a fixed-schedule policy.
    assert client.get(f"/api/plans/{pid}/versions/1").json() == v1_before
    conv = v2["scenario"]["strategy"]["roth_conversion"]
    expected = {
        str(y["year"]): y["conversion"] for y in res["schedule"] if float(y["conversion"]) > 0
    }
    if expected:
        assert conv["kind"] == "schedule"
        assert {k: float(v) for k, v in conv["schedule"].items()} == {
            k: float(v) for k, v in expected.items()
        }
    # Running the new version reproduces the optimizer's re-verified run.
    run = client.post(f"/api/plans/{pid}/versions/2/run").json()
    assert run["summary"]["score"] == res["after"]["score"]
    assert client.get(f"/api/optimizer/jobs/{job['id']}").json()["applied_version"] == 2


def test_apply_needs_a_finished_job(client: TestClient) -> None:
    assert client.post("/api/optimizer/jobs/999/apply").status_code == 404


def test_interrupted_job_reads_as_failed(client: TestClient) -> None:
    from planner_api.db.models import OptimizerJob

    pid = _plan(client, small())
    job = _run(client, pid, {**REQ, "max_evaluations": 3})
    sessions = client.app.state.sessions  # type: ignore[attr-defined]
    with sessions() as db, db.begin():
        db.get(OptimizerJob, job["id"]).status = "running"  # as if the server had stopped
    again = client.get(f"/api/optimizer/jobs/{job['id']}").json()
    assert again["status"] == "failed" and "interrupted" in again["error"]
    assert client.post(f"/api/optimizer/jobs/{job['id']}/apply").status_code == 409


def test_truncated_by_budget(client: TestClient) -> None:
    pid = _plan(client, small())
    res = _run(client, pid, {**REQ, "max_evaluations": 3})["result"]
    assert res["truncated"] and "budget" in res["truncated_reason"]


def test_optimizer_request_validation(client: TestClient) -> None:
    pid = _plan(client, small())
    bad = {"limits": {"irmaa_tier": 9}}
    assert client.post(f"/api/plans/{pid}/versions/1/optimize", json=bad).status_code == 422
    assert client.post("/api/plans/99/versions/1/optimize", json=REQ).status_code == 404


def _three(client: TestClient) -> list[dict[str, int]]:
    pid = _plan(client, small())
    for conv in (
        {"kind": "fixed", "amount": "20000.00"},
        {"kind": "fill_to_bracket", "ceiling": "bracket_22"},
    ):
        s = small()
        s["strategy"] = {**s["strategy"], "roth_conversion": conv}
        assert client.post(f"/api/plans/{pid}/versions", json={"scenario": s}).status_code == 201
    return [{"plan_id": pid, "version": n} for n in (1, 2, 3)]


def test_compare_three_versions(client: TestClient) -> None:
    items = _three(client)
    r = client.post("/api/compare", json={"items": items})
    assert r.status_code == 200, r.text
    out = r.json()
    c = out["comparison"]
    assert c["columns"] == ["Small v1", "Small v2", "Small v3"]
    assert c["overall_winner"] in (0, 1, 2) and len(c["overall"]) == 3
    by = {m["key"]: m for m in c["metrics"]}
    # Golden against the engine: the comparison reads the same projections.
    rules = verified_rules(rules_dir())
    taxes = []
    for it in items:
        sc = client.get(f"/api/plans/{it['plan_id']}/versions/{it['version']}").json()["scenario"]
        taxes.append(project(Scenario.model_validate(sc), rules).summary.lifetime_federal_tax)
    assert [float(v) for v in by["lifetime_federal_tax"]["values"]] == [float(t) for t in taxes]
    low = min(range(3), key=lambda i: taxes[i])
    assert low in by["lifetime_federal_tax"]["winners"]
    assert by["success_rate"]["values"] == [None, None, None]
    # Weights from the request change the winner to the lowest-tax scenario.
    w = {
        "tax": "1",
        "cliff_costs": "0",
        "after_tax_value": "0",
        "ending_net_worth": "0",
        "shortfall_years": "0",
    }
    c2 = client.post("/api/compare", json={"items": items, "weights": w}).json()["comparison"]
    assert c2["overall_winner"] in by["lifetime_tax"]["winners"]


def test_compare_export_csv_and_json(client: TestClient) -> None:
    items = _three(client)
    r = client.post("/api/compare/export?format=csv", json={"items": items})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert 'filename="comparison.csv"' in r.headers["content-disposition"]
    rows = list(csv.reader(io.StringIO(r.text)))
    assert rows[0] == ["metric", "unit", "better", "Small v1", "Small v2", "Small v3", "winner"]
    assert all(len(x) == 7 for x in rows)
    assert rows[-1][0] == "Overall weighted score"
    j = client.post("/api/compare/export?format=json", json={"items": items})
    assert j.status_code == 200 and json.loads(j.text)["comparison"]["columns"][0] == "Small v1"
    assert client.post("/api/compare", json={"items": items[:1]}).status_code == 422


def test_social_security_cumulative(client: TestClient) -> None:
    r = client.post("/api/strategies/social-security/cumulative", json={"scenario": small()})
    assert r.status_code == 200, r.text
    series = r.json()["series"]
    assert [s["claim_age"] for s in series] == list(range(62, 71))
    at = {s["claim_age"]: s for s in series}
    assert at[64]["current"] and not at[70]["current"]
    for s in series:
        c = [float(x) for x in s["cumulative"]]
        assert c == sorted(c)  # running totals
    # Born 1962-05: claiming at 62 pays from mid-2024 (before the start), so in 2026 the 62
    # series already pays; at 70 nothing is paid before 2032.
    assert float(at[62]["cumulative"][0]) > 0
    idx = at[70]["years"].index(2032)
    assert float(at[70]["cumulative"][idx - 1]) == 0
    assert at[70]["breakeven_vs_62"] is None or at[70]["breakeven_vs_62"] > 2032


def test_schema_v4_plan_loads_unchanged() -> None:
    """A step 9b (schema 4) scenario has no comparison weights or conversion schedule: v5 adds
    the defaults and the projection is exactly the 9b one."""
    assert SCHEMA_VERSION >= 5  # 6 (location values, 2026-11-30) adds only optional fields
    v4: dict[str, Any] = copy.deepcopy(sample_scenario())
    v4.pop("comparison", None)
    v5 = upgrade_scenario(v4, 4)
    assert v5["comparison"]["tax"] == "1"
    rules = verified_rules(rules_dir())
    a = project(Scenario.model_validate(v4), rules).summary
    b = project(Scenario.model_validate(v5), rules).summary
    assert a == b
