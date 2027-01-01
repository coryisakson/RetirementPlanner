"""Where a recommendation search may keep the metrics of candidates it has evaluated.

Metrics are a pure function of (candidate scenario, path set, engine version, rules), so a store
may hand them back on a later run. The engine supplies the scenario hash and the path-set hash; the
caller's store adds whatever else belongs in its key (engine version, rules hash). The engine
itself knows no database: the default store keeps nothing."""

from __future__ import annotations

from typing import Protocol

from planner_engine.recommend.score import Metrics


class CandidateStore(Protocol):
    def get(self, scenario_hash: str, paths_hash: str) -> Metrics | None: ...

    def put(self, scenario_hash: str, paths_hash: str, metrics: Metrics) -> None: ...


class NoStore:
    def get(self, scenario_hash: str, paths_hash: str) -> Metrics | None:
        return None

    def put(self, scenario_hash: str, paths_hash: str, metrics: Metrics) -> None:
        return None
