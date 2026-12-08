"""Cache key for projection results.

A projection is a pure function of (scenario, rules, engine version), so its serialized result can
be reused when all three are unchanged. The key is a SHA-256 over the canonical scenario JSON
(sorted keys, no whitespace, the Pydantic dump used for storage), the engine version, the scenario
schema version and a fingerprint of the rules files.
"""

from __future__ import annotations

import hashlib
import json
import threading
from pathlib import Path

from planner_api.scenario_schema import SCHEMA_VERSION
from planner_engine import engine_version
from planner_engine.projection import Scenario

_lock = threading.Lock()
_fingerprints: dict[Path, tuple[tuple[tuple[str, int, int], ...], str]] = {}


def _rules_files(directory: Path) -> list[Path]:
    """Every YAML file under the rules directory: the yearly tables and the seed locations."""
    return sorted(p for p in directory.rglob("*.yaml") if p.is_file())


def rules_fingerprint(directory: Path) -> str:
    """SHA-256 over the relative names and bytes of the rules YAML files in `directory`.

    Recomputed only when a file's mtime or size changes, so a request costs a few stat calls."""
    files = _rules_files(directory)
    stamp = tuple(
        (str(p.relative_to(directory)), p.stat().st_mtime_ns, p.stat().st_size) for p in files
    )
    with _lock:
        cached = _fingerprints.get(directory)
        if cached is not None and cached[0] == stamp:
            return cached[1]
        h = hashlib.sha256()
        for p in files:
            h.update(str(p.relative_to(directory)).encode())
            h.update(b"\0")
            h.update(p.read_bytes())
            h.update(b"\0")
        digest = h.hexdigest()
        _fingerprints[directory] = (stamp, digest)
        return digest


def canonical_scenario_json(scenario: Scenario) -> str:
    return json.dumps(scenario.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))


def cache_key(scenario: Scenario, rules_fingerprint: str) -> str:
    h = hashlib.sha256()
    for part in (
        canonical_scenario_json(scenario),
        engine_version(),
        str(SCHEMA_VERSION),
        rules_fingerprint,
    ):
        h.update(part.encode())
        h.update(b"\0")
    return h.hexdigest()
