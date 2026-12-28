"""API: strategy catalog, run with a strategy, compare, lever analysis, SS claiming comparison,
stored analyses for saved versions, and the schema v2 -> v3 migration (baseline by default)."""

from __future__ import annotations

import copy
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


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def small() -> dict[str, Any]:
    """One person, short horizon: quick lever and claiming runs."""
    return {
        "name": "Small",
        "start_year": 2026,
        "end_year": 2040,
        "filing_status": "single",
        "taxpayer": {
            "name": "Pat",
            "birth_date": "1962-05-01",
            "social_security": {"pia_monthly": "2000.00", "claim_age_years": 64},
        },
        "accounts": [
            {
                "account": {"kind": "traditional_ira", "id": "ira", "balance": "600000.00"},
                "asset_mix": {"stocks": "0.6", "bonds": "0.4"},
            },
            {
                "account": {
                    "kind": "taxable",
                    "id": "tax",
                    "balance": "200000.00",
                    "cost_basis": "120000.00",
                },
                "asset_mix": {"stocks": "1"},
            },
        ],
        "spending": {"annual": "50000.00"},
        "strategy": {"charitable_giving": "3000.00"},
    }


def test_catalog_lists_policies_and_objective(client: TestClient) -> None:
    r = client.get("/api/strategies")
    assert r.status_code == 200
    body = r.json()
    kinds = {o["key"] for o in body["withdrawal"]}
    assert kinds == {
        "baseline",
        "proportional",
        "pretax_first",
        "bracket_fill",
        "cap_fill",
        "tax_minimizing",
    }
    assert "irmaa_tier_1" in {o["key"] for o in body["thresholds"]}
    assert "IRMAA" in body["objective"] and body["search_space"]


@pytest.mark.parametrize(
    "strategy",
    [
        {"withdrawal": {"kind": "baseline"}},
        {"withdrawal": {"kind": "proportional"}},
        {"withdrawal": {"kind": "pretax_first"}},
        {"withdrawal": {"kind": "bracket_fill", "ceiling": "bracket_12"}},
        {"roth_conversion": {"kind": "fill_to_threshold", "threshold": "irmaa_tier_1"}},
        {"ltcg_harvest": True},
    ],
)
def test_run_with_each_strategy(client: TestClient, strategy: dict[str, Any]) -> None:
    r = client.post("/api/strategies/run", json={"scenario": small(), "strategy": strategy})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["summary"]["score"] and body["rows"][0]["waterfall"]["explanation"]
    assert body["rmd_outlook"]["threshold_balance"] is not None


def test_baseline_strategy_matches_plain_projection(client: TestClient) -> None:
    plain = client.post("/api/projection/run", json=sample_scenario()).json()
    via = client.post(
        "/api/strategies/run",
        json={"scenario": sample_scenario(), "strategy": {"withdrawal": {"kind": "baseline"}}},
    ).json()
    assert plain == via


def test_tax_minimizing_returns_its_search(client: TestClient) -> None:
    r = client.post(
        "/api/strategies/run",
        json={"scenario": small(), "strategy": {"withdrawal": {"kind": "tax_minimizing"}}},
    )
    assert r.status_code == 200, r.text
    search = r.json()["strategy_search"]
    assert len(search["candidates"]) == 16
    assert search["chosen"] == search["candidates"][0]["label"]
    assert search["runner_up"] and search["reason"]


def test_compare_two_strategies(client: TestClient) -> None:
    r = client.post(
        "/api/strategies/compare",
        json={
            "scenario": small(),
            "a": {"withdrawal": {"kind": "baseline"}},
            "b": {"withdrawal": {"kind": "bracket_fill", "ceiling": "bracket_12"}},
        },
    )
    assert r.status_code == 200, r.text
    body = r.json()
    a, b = body["a"]["summary"], body["b"]["summary"]
    from decimal import Decimal

    assert Decimal(body["score_difference"]) == Decimal(b["score"]) - Decimal(a["score"])
    assert body["better"] in {"a", "b", "same"}


def test_lever_analysis_ranks_only_runs_and_keeps_snapshot(client: TestClient) -> None:
    r = client.post("/api/strategies/levers", json={"scenario": small()})
    assert r.status_code == 200, r.text
    body = r.json()
    ran = [x for x in body["rows"] if x["ran"]]
    skipped = [x for x in body["rows"] if not x["ran"]]
    assert ran and all(x["score"] is not None for x in ran)
    assert all(x["not_applicable"] for x in skipped)
    # QCDs need an IRA and giving: both there, so the lever ran
    assert any(x["lever"] == "qcd" for x in ran)
    assert body["input_snapshot"]["name"] == "Small" and len(body["input_hash"]) == 64
    rec = body["recommendation"]
    if rec is not None:
        assert rec["label"] in {x["label"] for x in ran}
        assert rec["reason"] and "runner_up" in rec


def test_social_security_comparison_runs_every_age(client: TestClient) -> None:
    r = client.post("/api/strategies/social-security", json={"scenario": small()})
    assert r.status_code == 200, r.text
    body = r.json()
    assert sorted(x["claim_ages"]["taxpayer"] for x in body["rows"]) == list(range(62, 71))
    assert body["current"] == {"taxpayer": 64}
    assert body["best"] == body["rows"][0]["claim_ages"]


def test_saved_version_levers_are_stored(client: TestClient) -> None:
    plan = client.post("/api/plans", json={"name": "S", "scenario": small()}).json()
    pid = plan["id"]
    assert client.get(f"/api/plans/{pid}/versions/1/levers").status_code == 404
    r = client.post(f"/api/plans/{pid}/versions/1/levers")
    assert r.status_code == 201, r.text
    stored = client.get(f"/api/plans/{pid}/versions/1/levers")
    assert stored.status_code == 200 and stored.json() == r.json()
    ss = client.post(f"/api/plans/{pid}/versions/1/social-security")
    assert ss.status_code == 201
    assert client.get(f"/api/plans/{pid}/versions/1/social-security").json() == ss.json()


def test_saved_version_early_claim_is_stored(client: TestClient) -> None:
    """The early-claim comparison follows the other lever tools: a saved version's run is stored
    and the same as running the unsaved inputs."""
    plan = client.post("/api/plans", json={"name": "S", "scenario": small()}).json()
    pid = plan["id"]
    assert client.get(f"/api/plans/{pid}/versions/1/early-claim").status_code == 404
    r = client.post(f"/api/plans/{pid}/versions/1/early-claim")
    assert r.status_code == 201, r.text
    assert client.get(f"/api/plans/{pid}/versions/1/early-claim").json() == r.json()
    unsaved = client.post("/api/strategies/early-claim-compare", json={"scenario": small()})
    assert unsaved.json() == r.json()


def test_schema_v2_plan_loads_unchanged_with_baseline_strategy(client: TestClient) -> None:
    """A step 8 (schema 2) scenario has no strategy and no names: v3 adds the baseline order,
    and the projection is exactly that of the scenario before step 9a."""
    assert SCHEMA_VERSION >= 3  # step 9b bumped it to 4 (locations); v2 files still upgrade
    v2 = copy.deepcopy(sample_scenario())
    v2.pop("strategy")
    for who in ("taxpayer", "spouse"):
        v2[who].pop("name")
    v3 = upgrade_scenario(v2, 2)
    assert v3["strategy"]["withdrawal"]["kind"] == "baseline"
    assert v3["strategy"]["roth_conversion"]["kind"] == "none"
    assert v3["taxpayer"]["name"] == "" and "strategy" not in v2
    rules = verified_rules(rules_dir())
    assert project(Scenario.model_validate(v3), rules) == project(
        Scenario.model_validate(v2), rules
    )
    export = {
        "format": "retirement-planner.plan",
        "export_version": 1,
        "plan": {"name": "Step 8 file"},
        "versions": [
            {
                "number": 1,
                "schema_version": 2,
                "created_at": "2026-11-30T00:00:00Z",
                "scenario": v2,
            }
        ],
    }
    r = client.post("/api/plans/import", json=export)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    stored = client.get(f"/api/plans/{pid}/versions/1").json()
    assert stored["schema_version"] == SCHEMA_VERSION
    run = client.post(f"/api/plans/{pid}/versions/1/run").json()
    assert run["summary"]["strategy"].startswith("Baseline order")
    base = project(Scenario.model_validate(sample_scenario()), rules)
    assert run["summary"]["lifetime_federal_tax"] == str(base.summary.lifetime_federal_tax)
