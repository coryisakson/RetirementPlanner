"""C1: levers and claiming answers come from the projection cache (memory LRU + table)."""

from __future__ import annotations

import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api import projection_cache, strategies
from planner_api.main import create_app
from planner_api.projection import rules_dir, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.projection import Scenario
from planner_engine.rules import RulesBlockedError

ROOT = Path(__file__).resolve().parents[1]
ROUTES = {"levers": "/api/strategies/levers", "claiming": "/api/strategies/social-security"}
FUNCTIONS = {"levers": "analyze_levers", "claiming": "compare_claiming"}


def _small() -> dict[str, Any]:
    """A short synthetic horizon keeps the many lever runs quick."""
    s = sample_scenario()
    s["end_year"] = 2036
    return s


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "data" / "planner.db"


@pytest.fixture
def client(tmp_path: Path, db_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as c:
        yield c


@pytest.fixture
def runs(monkeypatch: pytest.MonkeyPatch) -> dict[str, int]:
    """Counts real engine runs per operation."""
    counts = {"levers": 0, "claiming": 0}
    for op, name in FUNCTIONS.items():
        original = getattr(strategies, name)

        def counted(*a: Any, _op: str = op, _fn: Any = original, **k: Any) -> Any:
            counts[_op] += 1
            return _fn(*a, **k)

        monkeypatch.setattr(strategies, name, counted)
    return counts


def _post(client: TestClient, op: str, scenario: dict[str, Any] | None = None) -> Any:
    return client.post(ROUTES[op], json={"scenario": scenario or _small()})


@pytest.mark.parametrize("op", ["levers", "claiming"])
def test_miss_then_hit_with_identical_bytes(
    client: TestClient, runs: dict[str, int], op: str
) -> None:
    first, second = _post(client, op), _post(client, op)
    assert first.status_code == second.status_code == 200
    assert first.headers["x-cache"] == "miss" and second.headers["x-cache"] == "hit"
    assert first.content == second.content
    assert first.headers["content-type"] == "application/json"
    assert runs[op] == 1


@pytest.mark.parametrize("op", ["levers", "claiming"])
def test_body_equals_the_direct_engine_result(client: TestClient, op: str) -> None:
    scenario = Scenario.model_validate(_small())
    direct = getattr(strategies, FUNCTIONS[op])(scenario, verified_rules(rules_dir()))
    assert _post(client, op).content == direct.model_dump_json().encode()


def test_operations_do_not_share_an_entry(client: TestClient, runs: dict[str, int]) -> None:
    a, b = _post(client, "levers"), _post(client, "claiming")
    assert a.headers["x-cache"] == b.headers["x-cache"] == "miss"
    assert a.content != b.content


def test_a_different_scenario_misses(client: TestClient, runs: dict[str, int]) -> None:
    _post(client, "claiming")
    other = _small()
    other["spending"]["annual"] = "106000.00"
    assert _post(client, "claiming", other).headers["x-cache"] == "miss"
    assert runs["claiming"] == 2


@pytest.mark.parametrize("op", ["levers", "claiming"])
def test_errors_are_not_cached(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, op: str
) -> None:
    def blocked(*a: Any, **k: Any) -> Any:
        raise RulesBlockedError(2026, [])

    def bad(*a: Any, **k: Any) -> Any:
        raise ValueError("synthetic engine error")

    monkeypatch.setattr(strategies, FUNCTIONS[op], blocked)
    assert _post(client, op).status_code == 409
    assert _post(client, op).status_code == 409
    monkeypatch.setattr(strategies, FUNCTIONS[op], bad)
    r = _post(client, op)
    assert r.status_code == 422 and "x-cache" not in r.headers
    monkeypatch.undo()
    assert _post(client, op).headers["x-cache"] == "miss"


def test_survives_a_new_app_on_the_same_db(
    tmp_path: Path, db_path: Path, runs: dict[str, int]
) -> None:
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as a:
        first = _post(a, "claiming")
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as b:
        again = _post(b, "claiming")
    assert first.headers["x-cache"] == "miss" and again.headers["x-cache"] == "hit"
    assert again.content == first.content and runs["claiming"] == 1


def test_rules_change_misses(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rules = tmp_path / "rules"
    shutil.copytree(ROOT / "rules", rules)
    monkeypatch.setenv("RULES_DIR", str(rules))
    assert _post(client, "claiming").headers["x-cache"] == "miss"
    assert _post(client, "claiming").headers["x-cache"] == "hit"
    target = rules / "2026.yaml"
    target.write_bytes(target.read_bytes() + b"\n# touched\n")
    assert _post(client, "claiming").headers["x-cache"] == "miss"


def test_engine_version_change_misses(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, runs: dict[str, int]
) -> None:
    assert _post(client, "claiming").headers["x-cache"] == "miss"
    monkeypatch.setattr(projection_cache, "engine_version", lambda: "99.0.0")
    assert _post(client, "claiming").headers["x-cache"] == "miss"
    assert runs["claiming"] == 2


def test_stored_analysis_uses_the_cache(client: TestClient, runs: dict[str, int]) -> None:
    pid = client.post("/api/plans", json={"name": "A", "scenario": _small()}).json()["id"]
    url = f"/api/plans/{pid}/versions/1/social-security"
    first, second = client.post(url), client.post(url)
    assert first.status_code == second.status_code == 201
    assert first.json() == second.json() and runs["claiming"] == 1
    # The unsaved route shares the entry with the stored one.
    assert _post(client, "claiming").headers["x-cache"] == "hit"
    assert client.get(url).json() == first.json()
