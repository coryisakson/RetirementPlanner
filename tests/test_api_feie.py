"""API: FEIE checkboxes persist with a saved version, and the comparison runs a version
"without FEIE" next to itself (tax with vs without for the years abroad)."""

from __future__ import annotations

from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.scenario_schema import SCHEMA_VERSION
from test_projection_feie import ON, household


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def test_saved_feie_boxes_and_comparison_with_and_without(client: TestClient) -> None:
    scenario = household("120000", "60000", {"taxpayer": ON}).model_dump(mode="json")
    r = client.post("/api/plans", json={"name": "Stuttgart", "scenario": scenario})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    v = client.get(f"/api/plans/{pid}/versions/1").json()
    assert v["schema_version"] == SCHEMA_VERSION
    assert v["scenario"]["location_timeline"][0]["feie"]["taxpayer"]["claim_feie"] is True

    items = [
        {"plan_id": pid, "version": 1},
        {"plan_id": pid, "version": 1, "without_feie": True},
    ]
    out = client.post("/api/compare", json={"items": items})
    assert out.status_code == 200, out.text
    body = out.json()
    assert [i["without_feie"] for i in body["items"]] == [False, True]
    assert body["items"][1]["label"].endswith("without FEIE")
    assert all(i["has_feie"] for i in body["items"])
    years = body["comparison"]["feie_years"]
    assert years[0]["year"] == 2026
    assert [Decimal(x) for x in years[0]["federal_tax"]] == [Decimal(6116), Decimal(21940)]
