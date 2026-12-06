"""Strategy compare with per-side law overrides (`law_a`, `law_b`) on the synthetic sample."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.sample import sample_scenario
from planner_engine.strategies.presets import get_preset

STRATEGY = get_preset("aca_250_csr").strategy.model_dump(mode="json")


def base_scenario() -> dict[str, Any]:
    """Synthetic sample plus medical spending, so cost sharing has something to reduce."""
    s = sample_scenario()
    s["spending"] = {**s["spending"], "medical_annual": "10000"}
    return s


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def compare(client: TestClient, scenario: dict[str, Any] | None = None, **extra: Any) -> Any:
    resp = client.post(
        "/api/strategies/compare",
        json={
            "scenario": scenario or base_scenario(),
            "a": STRATEGY,
            "b": STRATEGY,
            **extra,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_law_b_only_changes_side_b(client: TestClient) -> None:
    baseline = compare(client)
    assert baseline["a"]["summary"] == baseline["b"]["summary"]
    data = compare(client, law_b={"aca_cost_sharing": True})
    assert data["a"]["summary"] == baseline["a"]["summary"]
    assert data["b"]["summary"] != data["a"]["summary"]


def test_no_override_matches_empty_override(client: TestClient) -> None:
    assert compare(client) == compare(client, law_a=None, law_b={})


def test_none_field_does_not_clobber_a_base_flag(client: TestClient) -> None:
    scenario = base_scenario()
    scenario["law"] = {**scenario.get("law", {}), "aca_cost_sharing": True}
    base = compare(client, scenario)
    data = compare(client, scenario, law_a={"aca_cost_sharing": None})
    assert data["a"]["summary"] == base["a"]["summary"]
    assert data["a"]["summary"] != compare(client)["a"]["summary"]
