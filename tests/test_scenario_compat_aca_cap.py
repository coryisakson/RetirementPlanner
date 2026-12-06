"""Backward compatibility of the ACA cap fields (schema 11 -> 12).

Schema 11 plans have none of `aca_fpl_pct`, `aca_buffer_usd` or `aca_target_fpl_pct`. They read
with the defaults (no cap, no buffer, target 400), the stored JSON is never rewritten in place,
and the projection is exactly what it was. The API takes the new fields through the strategy
and the optimizer request.
"""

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
from planner_engine.strategies.models import ConversionLimits, RothConversionPlan
from test_api_strategies import small


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def v11_scenario() -> dict[str, Any]:
    """The sample with conversions to the 22% bracket and the old ACA cliff limit, as schema 11
    stored it: no ACA cap fields anywhere."""
    data = copy.deepcopy(sample_scenario())
    conversion = data["strategy"]["roth_conversion"]
    conversion.update({"kind": "fill_to_bracket", "ceiling": "bracket_22"})
    conversion["limits"] = {"aca_cliff": True}
    conversion.pop("aca_target_fpl_pct", None)
    data["strategy"]["withdrawal"].pop("magi_cap_fpl_pct", None)
    data["strategy"]["withdrawal"].pop("magi_buffer_usd", None)
    data["law"].pop("aca_cost_sharing", None)
    for key in ("aca_fpl_pct", "aca_buffer_usd"):
        conversion["limits"].pop(key, None)
    return data


def test_schema_version_covers_the_new_fields() -> None:
    assert SCHEMA_VERSION >= 12


def test_v11_json_reads_with_defaults_and_is_not_mutated() -> None:
    old = v11_scenario()
    snapshot = copy.deepcopy(old)
    up = upgrade_scenario(old, 11)
    assert old == snapshot  # the stored row is never rewritten in place
    conversion = up["strategy"]["roth_conversion"]
    assert conversion["aca_target_fpl_pct"] == 400
    assert conversion["limits"]["aca_fpl_pct"] is None
    assert conversion["limits"]["aca_buffer_usd"] == 0
    assert up["strategy"]["withdrawal"]["magi_cap_fpl_pct"] is None
    assert up["strategy"]["withdrawal"]["magi_buffer_usd"] == 0
    assert up["law"]["aca_cost_sharing"] is None
    assert conversion["limits"]["aca_cliff"] is True
    parsed = Scenario.model_validate(up).strategy.roth_conversion
    assert parsed.aca_target_fpl_pct == 400
    assert parsed.limits == ConversionLimits(aca_cliff=True)


def test_old_json_projects_exactly_as_the_defaulted_model() -> None:
    rules = verified_rules(rules_dir())
    from_old = project(Scenario.model_validate(upgrade_scenario(v11_scenario(), 11)), rules)
    explicit = Scenario.model_validate(v11_scenario())
    assert explicit.strategy.roth_conversion.limits == ConversionLimits(aca_cliff=True)
    assert from_old == project(explicit, rules)
    # And the explicit-default spelling of the new fields changes nothing either.
    spelled = explicit.model_copy(
        update={
            "strategy": explicit.strategy.model_copy(
                update={
                    "roth_conversion": RothConversionPlan(
                        kind="fill_to_bracket",
                        ceiling="bracket_22",
                        aca_target_fpl_pct=400,
                        limits=ConversionLimits(aca_cliff=True, aca_fpl_pct=None, aca_buffer_usd=0),
                    )
                }
            )
        }
    )
    assert project(spelled, rules) == from_old


def test_imported_schema_11_plan_is_stored_upgraded_and_runs(client: TestClient) -> None:
    export = {
        "format": "retirement-planner.plan",
        "export_version": 1,
        "plan": {"name": "Schema 11 file"},
        "versions": [
            {
                "number": 1,
                "schema_version": 11,
                "created_at": "2026-12-01T00:00:00Z",
                "scenario": v11_scenario(),
            }
        ],
    }
    r = client.post("/api/plans/import", json=export)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    stored = client.get(f"/api/plans/{pid}/versions/1").json()
    assert stored["schema_version"] == SCHEMA_VERSION
    assert stored["scenario"]["strategy"]["roth_conversion"]["limits"]["aca_fpl_pct"] is None
    run = client.post(f"/api/plans/{pid}/versions/1/run")
    assert run.status_code == 200, run.text
    rules = verified_rules(rules_dir())
    expected = project(Scenario.model_validate(v11_scenario()), rules)
    assert run.json()["summary"]["lifetime_federal_tax"] == str(
        expected.summary.lifetime_federal_tax
    )


def test_strategy_run_accepts_and_reports_the_cap_fields(client: TestClient) -> None:
    strategy = {
        "roth_conversion": {
            "kind": "fill_to_threshold",
            "threshold": "aca_target",
            "aca_target_fpl_pct": 250,
            "limits": {"aca_fpl_pct": 250, "aca_buffer_usd": 5000},
        }
    }
    r = client.post("/api/strategies/run", json={"scenario": small(), "strategy": strategy})
    assert r.status_code == 200, r.text
    text = r.json()["summary"]["strategy"]
    assert "250%" in text and "$5,000 buffer" in text


def test_strategy_run_rejects_out_of_range_caps(client: TestClient) -> None:
    for limits in ({"aca_fpl_pct": 99}, {"aca_fpl_pct": 801}, {"aca_buffer_usd": -1}):
        strategy = {"roth_conversion": {"kind": "fixed", "amount": "1000", "limits": limits}}
        r = client.post("/api/strategies/run", json={"scenario": small(), "strategy": strategy})
        assert r.status_code == 422


def test_optimizer_request_carries_the_cap_limits(client: TestClient) -> None:
    pid = client.post("/api/plans", json={"name": "Small", "scenario": small()}).json()["id"]
    bad = {"limits": {"aca_fpl_pct": 99}}
    assert client.post(f"/api/plans/{pid}/versions/1/optimize", json=bad).status_code == 422
    ok = {"limits": {"aca_fpl_pct": 250, "aca_buffer_usd": 5000}, "max_evaluations": 5}
    r = client.post(f"/api/plans/{pid}/versions/1/optimize", json=ok)
    assert r.status_code == 202, r.text


def test_strategy_run_accepts_a_cap_fill_withdrawal(client: TestClient) -> None:
    cap = {"kind": "cap_fill", "magi_cap_fpl_pct": 250, "magi_buffer_usd": 5000}
    r = client.post(
        "/api/strategies/run", json={"scenario": small(), "strategy": {"withdrawal": cap}}
    )
    assert r.status_code == 200, r.text
    assert "250% of the poverty line, $5,000 buffer" in r.json()["summary"]["strategy"]
    bad = {"withdrawal": {"kind": "cap_fill", "magi_cap_fpl_pct": 50}}
    r = client.post("/api/strategies/run", json={"scenario": small(), "strategy": bad})
    assert r.status_code == 422
