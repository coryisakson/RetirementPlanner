"""Versioning of stored scenario JSON.

Every saved version records the `schema_version` of its scenario JSON. When the engine's Scenario
model changes shape, bump `SCHEMA_VERSION` and register a function that rewrites version N JSON
into version N + 1. Stored rows are never rewritten in place; JSON is upgraded when read (open,
run, diff, export) or imported, so old versions stay exactly as saved.
"""

from __future__ import annotations

import copy
from collections.abc import Callable
from typing import Any

SCHEMA_VERSION = 2

ScenarioJson = dict[str, Any]
Migration = Callable[[ScenarioJson], ScenarioJson]


def _v1_to_v2(data: ScenarioJson) -> ScenarioJson:
    """Step 8 (cliffs): health coverage, prior-year MAGI, location profile, law scenario.

    Version 1 had none of them; it reads as: default coverage (employer while working, Medicare
    from 65, else "other"), no prior MAGI, no location (Medicaid not evaluated) and current law.
    """
    data.setdefault(
        "health",
        {"coverage": [], "household_size": None, "prior_magi": {}, "near_cliff_margin": "5000"},
    )
    data.setdefault("location", None)
    data.setdefault("law", {"aca_subsidy_cliff": None})
    return data


# from_version -> function producing from_version + 1
MIGRATIONS: dict[int, Migration] = {1: _v1_to_v2}


class UnsupportedSchemaVersion(ValueError):
    def __init__(self, found: object) -> None:
        super().__init__(
            f"unsupported scenario schema_version {found!r}: this app reads versions 1 to "
            f"{SCHEMA_VERSION}; a newer file needs a newer app"
        )
        self.found = found


def upgrade_scenario(
    data: ScenarioJson,
    from_version: int,
    *,
    migrations: dict[int, Migration] | None = None,
    target: int = SCHEMA_VERSION,
) -> ScenarioJson:
    """Return `data` rewritten from `from_version` to `target` (the input is not modified)."""
    steps = MIGRATIONS if migrations is None else migrations
    if isinstance(from_version, bool) or not isinstance(from_version, int):
        raise UnsupportedSchemaVersion(from_version)
    if from_version < 1 or from_version > target:
        raise UnsupportedSchemaVersion(from_version)
    out = copy.deepcopy(data)
    for v in range(from_version, target):
        if v not in steps:
            raise UnsupportedSchemaVersion(from_version)
        out = steps[v](out)
    return out
