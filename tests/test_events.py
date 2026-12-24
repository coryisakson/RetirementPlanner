"""Event stream: `GET /api/events` is Server-Sent Events carrying `draft.changed` after every draft
write, undo and discard. The bus is checked directly (ordering, resync, thread safety); the HTTP
stream is read with `limit` so the response ends."""

from __future__ import annotations

import asyncio
import copy
import json
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api import events
from planner_api.events import EventBus, format_event
from planner_api.main import create_app
from planner_api.sample import sample_scenario


def test_format_event_is_one_sse_frame() -> None:
    frame = format_event({"id": 7, "type": "draft.changed", "data": {"a": 1, "s": "x\ny"}})
    assert frame == 'id: 7\nevent: draft.changed\ndata: {"a":1,"s":"x\\ny"}\n\n'


def test_bus_delivers_in_order_to_every_subscriber_and_stops_after_unsubscribe() -> None:
    async def run() -> None:
        bus = EventBus()
        a, b = bus.subscribe(), bus.subscribe()
        assert bus.subscriber_count == 2
        threading.Thread(target=lambda: [bus.publish("t", {"n": i}) for i in range(3)]).start()
        for sub in (a, b):
            got = [(await sub.get(2))["data"]["n"] for _ in range(3)]
            assert got == [0, 1, 2]
        bus.unsubscribe(b)
        bus.publish("t", {"n": 9})
        assert (await a.get(2))["data"]["n"] == 9
        with pytest.raises(TimeoutError):
            await b.get(0.05)

    asyncio.run(run())


def test_a_slow_subscriber_gets_a_resync_not_a_backlog(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(events, "QUEUE_SIZE", 2)

    async def run() -> None:
        bus = EventBus()
        sub = bus.subscribe()
        for i in range(3):
            bus.publish("t", {"n": i})
        await asyncio.sleep(0.05)  # let the loop run the queued puts
        assert (await sub.get(1))["type"] == "resync"

    asyncio.run(run())


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _read_stream(client: TestClient, limit: int, out: list[dict[str, Any]]) -> None:
    with client.stream("GET", f"/api/events?limit={limit}") as r:
        assert r.headers["content-type"].startswith("text/event-stream")
        frame: dict[str, str] = {}
        for line in r.iter_lines():
            if line == "":
                if frame.get("event") and frame["event"] != "hello":
                    out.append({"type": frame["event"], "data": json.loads(frame["data"])})
                frame = {}
            elif ":" in line and not line.startswith(":"):
                k, v = line.split(":", 1)
                frame[k] = v.strip()


def test_draft_write_undo_and_discard_publish_draft_changed(client: TestClient) -> None:
    pid = client.post("/api/plans", json={"name": "Ev", "scenario": sample_scenario()}).json()["id"]
    stored = client.get(f"/api/plans/{pid}/versions/1").json()["scenario"]
    edited = copy.deepcopy(stored)
    edited["spending"]["annual"] = "91000.00"

    got: list[dict[str, Any]] = []
    t = threading.Thread(target=_read_stream, args=(client, 3, got))
    t.start()
    deadline = time.time() + 5
    while client.app.state.events.subscriber_count == 0 and time.time() < deadline:  # type: ignore[attr-defined]
        time.sleep(0.01)
    client.put(f"/api/plans/{pid}/draft", json={"scenario": edited, "base_version": 1})
    client.post(f"/api/plans/{pid}/undo")
    client.delete(f"/api/plans/{pid}/draft")
    t.join(10)
    assert not t.is_alive()

    assert [e["type"] for e in got] == ["draft.changed"] * 3
    first, undone, discarded = (e["data"] for e in got)
    assert first["plan_id"] == pid and first["rev"] == 1 and first["source"] == "ui"
    assert first["paths"] == ["spending.annual"] and first["deltas"] is None
    assert undone["rev"] == 2 and undone["paths"] == ["spending.annual"]
    assert undone["summary"].startswith("Undid: ")
    assert discarded["summary"] == "Draft discarded" and discarded["rev"] == 3
    assert client.app.state.events.subscriber_count == 0  # type: ignore[attr-defined]


def test_an_unchanged_write_publishes_nothing(client: TestClient) -> None:
    pid = client.post("/api/plans", json={"name": "Ev", "scenario": sample_scenario()}).json()["id"]
    stored = client.get(f"/api/plans/{pid}/versions/1").json()["scenario"]
    body = {"scenario": stored, "base_version": 1}
    client.put(f"/api/plans/{pid}/draft", json=body)
    bus: EventBus = client.app.state.events  # type: ignore[attr-defined]
    seen: list[dict[str, Any]] = []
    orig = bus.publish
    bus.publish = lambda t, d: seen.append(d) or orig(t, d)  # type: ignore[method-assign,func-returns-value]
    client.put(f"/api/plans/{pid}/draft", json=body)
    assert seen == []
