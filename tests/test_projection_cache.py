"""B3: server-side projection cache (memory LRU + `projection_cache` table), synthetic data only."""

from __future__ import annotations

import copy
import shutil
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api import projection, projection_cache
from planner_api.main import create_app
from planner_api.sample import sample_scenario

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "data" / "planner.db"


@pytest.fixture
def client(tmp_path: Path, db_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as c:
        yield c


@pytest.fixture
def engine_runs(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Counts real engine runs (the projection route's compute step)."""
    runs: list[int] = []
    original = projection.project

    def counted(*args: Any, **kwargs: Any) -> Any:
        runs.append(1)
        return original(*args, **kwargs)

    monkeypatch.setattr(projection, "project", counted)
    return runs


def _run(client: TestClient, scenario: dict[str, Any] | None = None) -> Any:
    return client.post("/api/projection/run", json=scenario or sample_scenario())


def test_miss_then_hit_with_identical_bytes(client: TestClient, engine_runs: list[int]) -> None:
    first, second = _run(client), _run(client)
    assert first.status_code == second.status_code == 200
    assert first.headers["x-cache"] == "miss" and second.headers["x-cache"] == "hit"
    assert first.content == second.content
    assert first.headers["content-type"] == "application/json"
    assert len(engine_runs) == 1


def test_different_scenario_misses(client: TestClient, engine_runs: list[int]) -> None:
    _run(client)
    other = sample_scenario()
    other["spending"]["annual"] = "106000.00"
    r = _run(client, other)
    assert r.headers["x-cache"] == "miss"
    assert len(engine_runs) == 2


def test_errors_are_not_cached(
    client: TestClient, engine_runs: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    def blocked(*args: Any, **kwargs: Any) -> Any:
        raise ValueError("synthetic engine error")

    monkeypatch.setattr(projection, "project", blocked)
    assert _run(client).status_code == 422
    assert _run(client).status_code == 422
    assert "x-cache" not in _run(client).headers
    monkeypatch.undo()
    ok = _run(client)
    assert ok.status_code == 200 and ok.headers["x-cache"] == "miss"


def test_blocked_rules_409_is_not_cached(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from planner_engine.rules import RulesBlockedError

    def blocked(*args: Any, **kwargs: Any) -> Any:
        raise RulesBlockedError(2026, [])

    monkeypatch.setattr(projection, "project", blocked)
    assert _run(client).status_code == 409
    assert _run(client).status_code == 409
    monkeypatch.undo()
    assert _run(client).headers["x-cache"] == "miss"


def test_survives_a_new_app_instance_on_the_same_db(
    tmp_path: Path, db_path: Path, engine_runs: list[int]
) -> None:
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as a:
        first = _run(a)
    assert first.headers["x-cache"] == "miss"
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as b:
        again = _run(b)
        third = _run(b)
    assert again.headers["x-cache"] == "hit" and third.headers["x-cache"] == "hit"
    assert again.content == first.content
    assert len(engine_runs) == 1
    con = sqlite3.connect(db_path)
    rows = con.execute("SELECT key, engine_version, created_at FROM projection_cache").fetchall()
    con.close()
    assert len(rows) == 1 and len(rows[0][0]) == 64 and rows[0][1] and rows[0][2]


def test_table_is_pruned_to_the_newest_500(
    tmp_path: Path, db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(projection_cache, "MAX_ROWS", 5)
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as c:
        for i in range(8):
            s = copy.deepcopy(sample_scenario())
            s["end_year"] = 2040 + i
            assert _run(c, s).status_code == 200
    con = sqlite3.connect(db_path)
    keys = [r[0] for r in con.execute("SELECT key FROM projection_cache ORDER BY rowid")]
    con.close()
    assert len(keys) == 5
    assert projection_cache.MAX_ROWS == 5


def test_default_limits() -> None:
    assert projection_cache.MAX_ROWS == 500 and projection_cache.MAX_MEMORY_ENTRIES == 64


def test_memory_lru_is_bounded(
    tmp_path: Path, db_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(projection_cache, "MAX_MEMORY_ENTRIES", 2)
    app = create_app(static_dir=tmp_path, db_path=db_path)
    with TestClient(app) as c:
        for i in range(4):
            s = sample_scenario()
            s["end_year"] = 2040 + i
            _run(c, s)
        assert len(app.state.projection_cache.memory) == 2


def test_rules_change_misses(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, engine_runs: list[int]
) -> None:
    rules = tmp_path / "rules"
    shutil.copytree(ROOT / "rules", rules)
    monkeypatch.setenv("RULES_DIR", str(rules))
    assert _run(client).headers["x-cache"] == "miss"
    assert _run(client).headers["x-cache"] == "hit"
    target = rules / "2026.yaml"
    target.write_bytes(target.read_bytes() + b"\n# touched\n")
    # A new rules fingerprint is a new key (the loaded rules are the same, only the bytes differ).
    assert _run(client).headers["x-cache"] == "miss"


def test_engine_version_change_misses(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, engine_runs: list[int]
) -> None:
    assert _run(client).headers["x-cache"] == "miss"
    monkeypatch.setattr(projection_cache, "engine_version", lambda: "99.0.0")
    assert _run(client).headers["x-cache"] == "miss"
    assert len(engine_runs) == 2


def test_saved_version_run_uses_the_cache(client: TestClient, engine_runs: list[int]) -> None:
    pid = client.post("/api/plans", json={"name": "A", "scenario": sample_scenario()}).json()["id"]
    first = client.post(f"/api/plans/{pid}/versions/1/run")
    second = client.post(f"/api/plans/{pid}/versions/1/run")
    assert first.status_code == 200 and first.headers["x-cache"] == "miss"
    assert second.headers["x-cache"] == "hit" and second.content == first.content
    # The same scenario saved as another version, and the unsaved run, reuse the cached result.
    client.post(f"/api/plans/{pid}/versions", json={"scenario": sample_scenario()})
    third = client.post(f"/api/plans/{pid}/versions/2/run")
    assert third.headers["x-cache"] == "hit" and third.content == first.content
    assert _run(client).content == first.content
    assert len(engine_runs) == 1
