"""`/api/wizard-draft` (UX I-S6, owner decision D2): the unfinished guided new plan lives on the
server, survives a restart, never shows in the plans list, and leaves saved plans alone."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.sample import sample_scenario


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "data" / "planner.db"


def _app(tmp_path: Path, db_path: Path) -> TestClient:
    return TestClient(create_app(static_dir=tmp_path, db_path=db_path))


@pytest.fixture
def client(tmp_path: Path, db_path: Path) -> Iterator[TestClient]:
    with _app(tmp_path, db_path) as c:
        yield c


def _half_filled() -> dict[str, Any]:
    # Not a valid scenario (no birth date yet): the draft is stored as typed.
    s = sample_scenario()
    s["taxpayer"]["birth_date"] = ""
    s["accounts"] = []
    return s


def test_no_draft_reads_as_null(client: TestClient) -> None:
    r = client.get("/api/wizard-draft")
    assert r.status_code == 200
    assert r.json() is None


def test_draft_round_trips_and_survives_a_restart(tmp_path: Path, db_path: Path) -> None:
    draft = _half_filled()
    with _app(tmp_path, db_path) as c:
        r = c.put("/api/wizard-draft", json={"scenario": draft, "step": 2})
        assert r.status_code == 200, r.text
        assert r.json()["step"] == 2
        # A second write replaces the one draft.
        draft["name"] = "Ours"
        assert c.put("/api/wizard-draft", json={"scenario": draft, "step": 3}).status_code == 200
    with _app(tmp_path, db_path) as c:  # closed tab, restarted server
        body = c.get("/api/wizard-draft").json()
        assert body["step"] == 3
        assert body["scenario"] == draft
        # Hidden from the plans list: it is not a plan.
        assert c.get("/api/plans").json() == []
        assert c.get("/api/plans", params={"include_archived": True}).json() == []


def test_delete_removes_the_draft_and_is_idempotent(client: TestClient) -> None:
    client.put("/api/wizard-draft", json={"scenario": _half_filled(), "step": 1})
    assert client.delete("/api/wizard-draft").status_code == 204
    assert client.get("/api/wizard-draft").json() is None
    assert client.delete("/api/wizard-draft").status_code == 204


@pytest.mark.parametrize("step", [-1, 6])
def test_step_out_of_range_is_rejected(client: TestClient, step: int) -> None:
    r = client.put("/api/wizard-draft", json={"scenario": _half_filled(), "step": step})
    assert r.status_code == 422
    assert client.get("/api/wizard-draft").json() is None


def test_saved_plans_give_identical_results(client: TestClient) -> None:
    """Writing and deleting a wizard draft never changes a saved plan or its projection."""
    r = client.post("/api/plans", json={"name": "Saved", "scenario": sample_scenario()})
    assert r.status_code == 201, r.text
    plan_id = r.json()["id"]
    before_plan = client.get(f"/api/plans/{plan_id}").json()
    before = client.post(f"/api/plans/{plan_id}/versions/1/run").json()

    client.put("/api/wizard-draft", json={"scenario": _half_filled(), "step": 4})
    client.delete("/api/wizard-draft")

    assert client.get(f"/api/plans/{plan_id}").json() == before_plan
    assert client.post(f"/api/plans/{plan_id}/versions/1/run").json() == before
