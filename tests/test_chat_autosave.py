"""The chat autosave setting: off by default; when on, an applied chat edit also saves a version
with an auto note. Synthetic plan (the app's sample)."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.assistant import Assistant, Conflict
from planner_api.main import create_app
from planner_api.sample import sample_scenario


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _plan(client: TestClient) -> int:
    r = client.post("/api/plans", json={"name": "Auto", "scenario": sample_scenario()})
    return int(r.json()["id"])


def _a(client: TestClient) -> Assistant:
    return client.app.state.assistant  # type: ignore[no-any-return,attr-defined]


def _versions(client: TestClient, pid: int) -> list[dict[str, Any]]:
    return client.get(f"/api/plans/{pid}/versions").json()  # type: ignore[no-any-return]


def test_the_setting_is_off_until_switched_on_and_persists(client: TestClient) -> None:
    assert client.get("/api/settings/chat-autosave").json() == {"enabled": False}
    assert client.put("/api/settings/chat-autosave", json={"enabled": True}).json() == {
        "enabled": True
    }
    assert client.get("/api/settings/chat-autosave").json() == {"enabled": True}
    assert client.put("/api/settings/chat-autosave", json={"enabled": False}).json() == {
        "enabled": False
    }
    assert client.put("/api/settings/chat-autosave", json={"enabled": "yes"}).status_code == 422


def test_off_a_chat_edit_leaves_only_a_draft(client: TestClient) -> None:
    pid = _plan(client)
    out = _a(client).set_parameter(pid, "spending.annual", 95000)
    assert "saved_version" not in out
    assert len(_versions(client, pid)) == 1
    assert client.get(f"/api/plans/{pid}").json()["draft"] is not None


def test_on_a_chat_edit_also_saves_a_version_with_an_auto_note(client: TestClient) -> None:
    pid = _plan(client)
    client.put("/api/settings/chat-autosave", json={"enabled": True})
    events: list[dict[str, Any]] = []
    bus = client.app.state.events  # type: ignore[attr-defined]
    orig = bus.publish
    bus.publish = lambda t, d: events.append(d) or orig(t, d)

    out = _a(client).set_parameter(pid, "spending.annual", 95000)
    assert out["saved_version"] == 2
    assert any("saved as version 2" in n for n in out["notes"])
    versions = _versions(client, pid)
    assert [v["number"] for v in versions] == [1, 2]
    assert (
        versions[1]["note"]
        == "Auto-saved after chat edit: set Yearly spending (today's $) to $95,000 per year"
    )
    saved = client.get(f"/api/plans/{pid}/versions/2").json()["scenario"]
    assert saved["spending"]["annual"] == "95000.00"
    assert client.get(f"/api/plans/{pid}/versions/1").json()["scenario"]["spending"]["annual"] == (
        "105000.00"
    )
    d = client.get(f"/api/plans/{pid}").json()
    assert d["draft"] is None and d["latest_version"] == 2
    assert out["rev"] == d["draft_rev"]
    assert events[-1]["saved_version"] == 2 and events[-1]["source"] == "chat"
    # The edit is in a saved version now: there is no draft left to undo.
    with pytest.raises(Conflict, match="nothing to undo"):
        _a(client).undo(pid)


def test_the_draft_the_person_had_goes_into_the_version_too(client: TestClient) -> None:
    """A chat edit lands on top of the unsaved draft, and the autosaved version holds both."""
    pid = _plan(client)
    a = _a(client)
    a.set_parameter(pid, "spending.annual", 90000)  # off: a draft
    client.put("/api/settings/chat-autosave", json={"enabled": True})
    a.set_parameter(pid, "assumptions.inflation", "3%")
    saved = client.get(f"/api/plans/{pid}/versions/2").json()["scenario"]
    assert saved["spending"]["annual"] == "90000.00" and saved["assumptions"]["inflation"] == "0.03"


def test_what_if_never_saves_but_keep_does(client: TestClient) -> None:
    pid = _plan(client)
    client.put("/api/settings/chat-autosave", json={"enabled": True})
    ops = [{"op": "set_parameter", "path": "spending.annual", "value": 95000}]
    _a(client).what_if(pid, changes=ops)
    assert len(_versions(client, pid)) == 1
    out = _a(client).what_if(pid, changes=ops, keep="With the change")
    assert out["applied"]["saved_version"] == 2
    assert len(_versions(client, pid)) == 2


def test_a_refused_edit_saves_nothing(client: TestClient) -> None:
    from planner_api.assistant import Invalid

    pid = _plan(client)
    client.put("/api/settings/chat-autosave", json={"enabled": True})
    with pytest.raises(Invalid):
        _a(client).set_parameter(pid, "spending.annual", "lots")
    assert len(_versions(client, pid)) == 1
