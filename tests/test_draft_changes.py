"""Draft change log and undo: every draft write is logged with the scenario before it; undo
restores that snapshot, logs itself (so it can be undone) and is refused once the draft has moved
on (saved as a version, discarded)."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from planner_api import drafts
from planner_api.main import create_app
from planner_api.sample import sample_scenario

_STORED: dict[str, Any] = {}


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _plan(client: TestClient) -> int:
    r = client.post("/api/plans", json={"name": "Log", "scenario": sample_scenario()})
    assert r.status_code == 201, r.text
    pid = int(r.json()["id"])
    _STORED.update(client.get(f"/api/plans/{pid}/versions/1").json()["scenario"])
    return pid


def _scn(annual: str) -> dict[str, Any]:
    """The scenario as the server stores it (what the browser edits), with another spending."""
    s = copy.deepcopy(_STORED)
    s["spending"]["annual"] = annual
    return s


def _put(client: TestClient, pid: int, annual: str) -> httpx.Response:
    return client.put(f"/api/plans/{pid}/draft", json={"scenario": _scn(annual), "base_version": 1})


def _annual(client: TestClient, pid: int) -> str | None:
    d = client.get(f"/api/plans/{pid}").json()["draft"]
    return None if d is None else str(d["scenario"]["spending"]["annual"])


def test_ui_write_is_logged_with_changed_paths(client: TestClient) -> None:
    pid = _plan(client)
    assert client.get(f"/api/plans/{pid}/changes").json() == []
    assert _put(client, pid, "91000.00").status_code == 200
    (c,) = client.get(f"/api/plans/{pid}/changes").json()
    assert c["rev"] == 1 and c["source"] == "ui"
    assert c["summary"] == "Edited 1 field: spending.annual"
    assert c["ops"][0]["path"] == "spending.annual" and c["ops"][0]["b"] == "91000.00"
    assert "scenario_before" not in c and "scenario_before_json" not in c


def test_identical_write_is_not_a_change(client: TestClient) -> None:
    pid = _plan(client)
    _put(client, pid, "91000.00")
    r = _put(client, pid, "91000.00")
    assert r.json()["draft_rev"] == 1
    assert len(client.get(f"/api/plans/{pid}/changes").json()) == 1


def test_undo_restores_and_is_itself_undoable(client: TestClient) -> None:
    pid = _plan(client)
    _put(client, pid, "91000.00")
    _put(client, pid, "92000.00")
    r = client.post(f"/api/plans/{pid}/undo")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["change"]["rev"] == 3 and body["change"]["summary"].startswith("Undid: ")
    assert body["plan"]["draft"]["scenario"]["spending"]["annual"] == "91000.00"
    assert body["plan"]["draft_rev"] == 3
    # Undoing the undo brings the 92000 draft back.
    client.post(f"/api/plans/{pid}/undo")
    assert _annual(client, pid) == "92000.00"
    log = client.get(f"/api/plans/{pid}/changes").json()
    assert [c["rev"] for c in log] == [4, 3, 2, 1]


def test_undo_to_the_saved_version_drops_the_draft(client: TestClient) -> None:
    pid = _plan(client)
    _put(client, pid, "91000.00")
    client.post(f"/api/plans/{pid}/undo")
    d = client.get(f"/api/plans/{pid}").json()
    assert d["draft"] is None and d["has_draft"] is False and d["draft_rev"] == 2
    client.post(f"/api/plans/{pid}/undo")  # redo
    assert _annual(client, pid) == "91000.00"


def test_write_back_to_the_saved_version_drops_the_draft(client: TestClient) -> None:
    """UX I-S0 (I9): edits typed back to the saved values leave no draft to reopen; the change is
    logged, so undo brings the edit back."""
    pid = _plan(client)
    saved = str(_STORED["spending"]["annual"])
    _put(client, pid, "91000.00")
    r = _put(client, pid, saved)
    assert r.status_code == 200
    d = client.get(f"/api/plans/{pid}").json()
    assert d["draft"] is None and d["has_draft"] is False and d["draft_rev"] == 2
    assert client.get(f"/api/plans/{pid}/changes").json()[0]["rev"] == 2
    client.post(f"/api/plans/{pid}/undo")
    assert _annual(client, pid) == "91000.00"


def test_write_of_the_saved_version_without_a_draft_is_not_a_change(client: TestClient) -> None:
    pid = _plan(client)
    r = _put(client, pid, str(_STORED["spending"]["annual"]))
    assert r.json()["draft"] is None and r.json()["draft_rev"] == 0
    assert client.get(f"/api/plans/{pid}/changes").json() == []


def test_undo_is_refused_when_there_is_nothing_to_undo(client: TestClient) -> None:
    pid = _plan(client)
    assert client.post(f"/api/plans/{pid}/undo").status_code == 409
    _put(client, pid, "91000.00")
    client.post(f"/api/plans/{pid}/versions", json={"scenario": _scn("91000.00")})
    assert client.post(f"/api/plans/{pid}/undo").status_code == 409
    assert client.post("/api/plans/999/undo").status_code == 404


def test_discard_is_logged_and_undo_brings_the_draft_back(client: TestClient) -> None:
    """UX I-S5 (I8): Discard used to leave nothing to undo (this test file asserted a 409 after a
    discard until then); it is now a logged change, so Undo restores the discarded draft on the
    version it was based on, and undoing again discards it once more."""
    pid = _plan(client)
    client.post(f"/api/plans/{pid}/versions", json={"scenario": _scn("50000.00")})  # version 2
    _put(client, pid, "91000.00")  # a draft on version 1, not on the latest
    r = client.delete(f"/api/plans/{pid}/draft")
    assert r.status_code == 200 and r.json()["draft"] is None
    (c, *_) = client.get(f"/api/plans/{pid}/changes").json()
    assert c["summary"] == "Discarded changes" and c["rev"] == r.json()["draft_rev"]
    u = client.post(f"/api/plans/{pid}/undo")
    assert u.status_code == 200, u.text
    draft = u.json()["plan"]["draft"]
    assert draft["scenario"]["spending"]["annual"] == "91000.00"
    assert draft["base_version"] == 1
    client.post(f"/api/plans/{pid}/undo")  # redo the discard
    assert _annual(client, pid) is None


def test_discard_without_a_draft_logs_nothing(client: TestClient) -> None:
    pid = _plan(client)
    r = client.delete(f"/api/plans/{pid}/draft")
    assert r.status_code == 200
    assert client.get(f"/api/plans/{pid}/changes").json() == []
    assert client.post(f"/api/plans/{pid}/undo").status_code == 409


def test_undo_after_undone_draft_and_new_version_cannot_redo(client: TestClient) -> None:
    pid = _plan(client)
    _put(client, pid, "91000.00")
    client.post(f"/api/plans/{pid}/undo")  # draft dropped, rev 2
    client.post(f"/api/plans/{pid}/versions", json={"scenario": _scn("50000.00")})
    assert client.post(f"/api/plans/{pid}/undo").status_code == 409


def test_undo_makes_an_open_editor_stale(client: TestClient) -> None:
    pid = _plan(client)
    _put(client, pid, "91000.00")
    client.post(f"/api/plans/{pid}/undo")
    r = client.put(
        f"/api/plans/{pid}/draft",
        json={"scenario": _scn("93000.00"), "base_version": 1},
        headers={"If-Match": "1"},
    )
    assert r.status_code == 409


def test_log_keeps_only_the_newest_rows(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(drafts, "MAX_CHANGES_PER_PLAN", 3)
    pid = _plan(client)
    for i in range(6):
        _put(client, pid, f"{90000 + i}.00")
    log = client.get(f"/api/plans/{pid}/changes").json()
    assert [c["rev"] for c in log] == [6, 5, 4]
    assert client.post(f"/api/plans/{pid}/undo").status_code == 200


def test_deleting_the_plan_removes_its_log(client: TestClient) -> None:
    pid = _plan(client)
    _put(client, pid, "91000.00")
    assert client.delete(f"/api/plans/{pid}").status_code == 204
    other = _plan(client)
    assert client.get(f"/api/plans/{other}/changes").json() == []
