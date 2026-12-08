"""Cache key for projection results.

A projection is a pure function of (scenario, rules, engine version), so its serialized result can
be reused when all three are unchanged. The key is a SHA-256 over the canonical scenario JSON
(sorted keys, no whitespace, the Pydantic dump used for storage), the engine version, the scenario
schema version and a fingerprint of the rules files.
"""

from __future__ import annotations

import hashlib
import json
import logging
import threading
from collections import OrderedDict
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from planner_api.db.models import ProjectionCacheRow
from planner_api.scenario_schema import SCHEMA_VERSION
from planner_engine import engine_version
from planner_engine.projection import Scenario

MAX_MEMORY_ENTRIES = 64
MAX_ROWS = 500

log = logging.getLogger(__name__)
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


def cache_key(scenario: Scenario, rules_fingerprint: str, operation: str | None = None) -> str:
    """Projection runs have no operation tag (their keys are unchanged); other analyses of the same
    scenario ("levers", "claiming") add their tag so each gets its own entry."""
    parts = [
        canonical_scenario_json(scenario),
        engine_version(),
        str(SCHEMA_VERSION),
        rules_fingerprint,
    ]
    if operation is not None:
        parts.append(operation)
    h = hashlib.sha256()
    for part in parts:
        h.update(part.encode())
        h.update(b"\0")
    return h.hexdigest()


class ProjectionCache:
    """Serialized projection responses: an in-process LRU in front of the `projection_cache` table.

    Lookup order is memory, table, then the caller's compute function. Only what `compute`
    returns is stored, so an error it raises is never cached. A table failure never fails a
    request: it is logged and the request falls through to the engine."""

    def __init__(self, sessions: sessionmaker[Session]) -> None:
        self.sessions = sessions
        self.memory: OrderedDict[str, bytes] = OrderedDict()
        self._memory_lock = threading.Lock()

    def get_or_compute(
        self,
        scenario: Scenario,
        rules_fingerprint: str,
        compute: Callable[[], bytes],
        operation: str | None = None,
    ) -> tuple[bytes, bool]:
        """The response bytes and whether they came from the cache."""
        key = cache_key(scenario, rules_fingerprint, operation)
        body = self._memory_get(key)
        if body is not None:
            return body, True
        body = self._table_get(key)
        if body is not None:
            self._memory_put(key, body)
            return body, True
        body = compute()
        self._memory_put(key, body)
        self._table_put(key, body)
        return body, False

    def _memory_get(self, key: str) -> bytes | None:
        with self._memory_lock:
            body = self.memory.get(key)
            if body is not None:
                self.memory.move_to_end(key)
            return body

    def _memory_put(self, key: str, body: bytes) -> None:
        with self._memory_lock:
            self.memory[key] = body
            self.memory.move_to_end(key)
            while len(self.memory) > MAX_MEMORY_ENTRIES:
                self.memory.popitem(last=False)

    def _table_get(self, key: str) -> bytes | None:
        try:
            with self.sessions() as db, db.begin():
                text = db.scalar(
                    select(ProjectionCacheRow.result_json).where(ProjectionCacheRow.key == key)
                )
        except SQLAlchemyError:
            log.warning("projection cache read failed", exc_info=True)
            return None
        return None if text is None else text.encode()

    def _table_put(self, key: str, body: bytes) -> None:
        row = ProjectionCacheRow(
            key=key,
            result_json=body.decode(),
            engine_version=engine_version(),
            created_at=datetime.now(UTC).isoformat(),
        )
        try:
            with self.sessions() as db, db.begin():
                db.merge(row)
                db.flush()
                newest = (
                    select(ProjectionCacheRow.key)
                    .order_by(ProjectionCacheRow.created_at.desc(), ProjectionCacheRow.key)
                    .limit(MAX_ROWS)
                )
                db.execute(delete(ProjectionCacheRow).where(ProjectionCacheRow.key.not_in(newest)))
        except SQLAlchemyError:
            log.warning("projection cache write failed", exc_info=True)
