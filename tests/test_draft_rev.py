"""Draft revisions: every draft write bumps `draft_rev`; `PUT /draft` with a stale `If-Match`
answers 409 with the current plan, and the boundary (rev - 1, rev, rev + 1) is exact."""

from __future__ import annotations

import copy
import itertools
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.sample import sample_scenario


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _plan(client: TestClient) -> int:
    r = client.post("/api/plans", json={"name": "Rev", "scenario": sample_scenario()})
    assert r.status_code == 201, r.text
    return int(r.json()["id"])


_writes = itertools.count()


def _put(client: TestClient, pid: int, rev: int | None, year: int | None = None) -> httpx.Response:
    """A draft write that differs from the last one (an identical write is not a new revision)."""
    s = copy.deepcopy(sample_scenario())
    year = 2030 + next(_writes) if year is None else year
    s["spending"]["one_off"] = [{"year": year, "amount": "1.00", "label": ""}]
    headers = {} if rev is None else {"If-Match": str(rev)}
    return client.put(
        f"/api/plans/{pid}/draft", json={"scenario": s, "base_version": 1}, headers=headers
    )


def test_new_plan_starts_at_rev_zero_and_each_write_bumps(client: TestClient) -> None:
    pid = _plan(client)
    d = client.get(f"/api/plans/{pid}").json()
    assert d["draft_rev"] == 0 and d["draft"] is None
    r = _put(client, pid, 0)
    assert r.status_code == 200
    body = r.json()
    assert body["draft_rev"] == 1 and body["draft"]["rev"] == 1
    assert _put(client, pid, 1).json()["draft_rev"] == 2


def test_stale_and_future_rev_are_409_and_current_is_accepted(client: TestClient) -> None:
    pid = _plan(client)
    _put(client, pid, 0)
    _put(client, pid, 1)  # now at rev 2
    for bad in (1, 3):
        r = _put(client, pid, bad)
        assert r.status_code == 409
        detail = r.json()["detail"]
        assert detail["draft_rev"] == 2
        assert detail["plan"]["draft"]["rev"] == 2
    assert _put(client, pid, 2).status_code == 200


def test_a_rejected_write_changes_nothing(client: TestClient) -> None:
    pid = _plan(client)
    _put(client, pid, 0, year=2030)
    assert _put(client, pid, 0, year=2035).status_code == 409
    d = client.get(f"/api/plans/{pid}").json()
    assert d["draft_rev"] == 1
    assert d["draft"]["scenario"]["spending"]["one_off"][0]["year"] == 2030


def test_header_forms_and_missing_header(client: TestClient) -> None:
    pid = _plan(client)
    body = {"scenario": sample_scenario(), "base_version": 1}
    url = f"/api/plans/{pid}/draft"
    assert client.put(url, json=body, headers={"If-Match": '"0"'}).status_code == 200
    assert client.put(url, json=body, headers={"If-Match": "x"}).status_code == 400
    # No header: unconditional write (scripts, older clients).
    assert client.put(url, json=body).status_code == 200


def test_discard_and_save_version_bump_so_old_tabs_cannot_write(client: TestClient) -> None:
    pid = _plan(client)
    _put(client, pid, 0)
    assert client.delete(f"/api/plans/{pid}/draft").json()["draft_rev"] == 2
    assert _put(client, pid, 1).status_code == 409
    _put(client, pid, 2)
    r = client.post(f"/api/plans/{pid}/versions", json={"scenario": sample_scenario()})
    assert r.status_code == 201
    assert client.get(f"/api/plans/{pid}").json()["draft_rev"] == 4
