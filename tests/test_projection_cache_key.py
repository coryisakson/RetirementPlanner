"""B2: the projection cache key is a pure function of (scenario, engine version, schema, rules)."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

import pytest

from planner_api import projection_cache
from planner_api.projection_cache import cache_key, rules_fingerprint
from planner_api.sample import sample_scenario
from planner_engine.projection import Scenario

ROOT = Path(__file__).resolve().parents[1]


def _scenario(**update: Any) -> Scenario:
    data = sample_scenario()
    data.update(update)
    return Scenario.model_validate(data)


def test_same_scenario_same_key() -> None:
    assert cache_key(_scenario(), "r") == cache_key(_scenario(), "r")
    assert len(cache_key(_scenario(), "r")) == 64


def test_key_ignores_dict_key_order() -> None:
    data = sample_scenario()
    shuffled = {k: data[k] for k in reversed(list(data))}
    shuffled["assumptions"] = {
        k: shuffled["assumptions"][k] for k in reversed(list(shuffled["assumptions"]))
    }
    assert json.dumps(shuffled) != json.dumps(data)
    assert cache_key(Scenario.model_validate(shuffled), "r") == cache_key(_scenario(), "r")


@pytest.mark.parametrize(
    "update",
    [
        {"start_year": 2027},
        {"end_year": 2060},
        {"spending": {"annual": "105000.01", "indexed": True, "one_off": []}},
        {"name": "Other name"},
    ],
)
def test_changing_an_input_changes_the_key(update: dict[str, Any]) -> None:
    assert cache_key(_scenario(**update), "r") != cache_key(_scenario(), "r")


def test_changing_a_nested_amount_changes_the_key() -> None:
    data = sample_scenario()
    data["accounts"][0]["account"]["pre_tax"] = "620000.01"
    assert cache_key(Scenario.model_validate(data), "r") != cache_key(_scenario(), "r")


def test_engine_version_schema_and_rules_fingerprint_change_the_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    base = cache_key(_scenario(), "r")
    assert cache_key(_scenario(), "r2") != base
    monkeypatch.setattr(projection_cache, "engine_version", lambda: "99.0.0")
    assert cache_key(_scenario(), "r") != base
    monkeypatch.undo()
    monkeypatch.setattr(projection_cache, "SCHEMA_VERSION", 999)
    assert cache_key(_scenario(), "r") != base


def test_fingerprint_changes_with_one_rules_byte(tmp_path: Path) -> None:
    rules = tmp_path / "rules"
    shutil.copytree(ROOT / "rules", rules)
    before = rules_fingerprint(rules)
    assert rules_fingerprint(rules) == before
    target = rules / "2026.yaml"
    target.write_bytes(target.read_bytes() + b"\n# one more byte\n")
    assert rules_fingerprint(rules) != before


def test_fingerprint_is_computed_once_per_mtime(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rules = tmp_path / "rules"
    shutil.copytree(ROOT / "rules", rules)
    rules_fingerprint(rules)
    reads: list[Path] = []
    original = Path.read_bytes

    def spy(self: Path) -> bytes:
        reads.append(self)
        return original(self)

    monkeypatch.setattr(Path, "read_bytes", spy)
    rules_fingerprint(rules)
    assert reads == []
