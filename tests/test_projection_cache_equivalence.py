"""B5: cached and uncached projection responses are byte-identical on six synthetic scenarios.

Uncached = the engine run serialized directly (what the route did before the cache existed, which
the dual run against base confirmed byte for byte). Cached = the same request answered from the
memory LRU and, with a fresh app on the same database, from the `projection_cache` table.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection import compute_projection
from planner_engine.projection import Scenario

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import bench_engine

VARIANTS = bench_engine.variants()


def _post(client: TestClient, data: dict[str, Any]) -> Any:
    return client.post("/api/projection/run", json=data)


@pytest.mark.parametrize("name", list(VARIANTS))
def test_cached_equals_uncached(name: str, tmp_path: Path) -> None:
    data = VARIANTS[name]
    uncached = compute_projection(Scenario.model_validate(data)).model_dump_json().encode()
    db = tmp_path / "planner.db"
    with TestClient(create_app(static_dir=tmp_path, db_path=db)) as c:
        miss, memory = _post(c, data), _post(c, data)
    with TestClient(create_app(static_dir=tmp_path, db_path=db)) as c2:
        table = _post(c2, data)
    assert [r.status_code for r in (miss, memory, table)] == [200, 200, 200]
    assert [r.headers["x-cache"] for r in (miss, memory, table)] == ["miss", "hit", "hit"]
    assert miss.content == memory.content == table.content == uncached
