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

SCHEMA_VERSION = 6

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


def _v2_to_v3(data: ScenarioJson) -> ScenarioJson:
    """Step 9a (strategies): a `strategy` section and a display name per person.

    Version 2 had neither; it reads as the baseline withdrawal order with no Roth conversions,
    no gain harvest and no QCDs, which is exactly how version 2 plans were projected, so their
    numbers do not change. Names are blank (labels fall back to "Taxpayer" / "Spouse")."""
    data.setdefault(
        "strategy",
        {
            "withdrawal": {"kind": "baseline", "ceiling": "bracket_12", "fill_beyond_need": False},
            "roth_conversion": {"kind": "none"},
            "ltcg_harvest": False,
            "charitable_giving": "0.00",
            "use_qcd": False,
            "terminal_tax_rate": "0.00",
        },
    )
    for who in ("taxpayer", "spouse"):
        person = data.get(who)
        if isinstance(person, dict):
            person.setdefault("name", "")
    return data


def _v3_to_v4(data: ScenarioJson) -> ScenarioJson:
    """Step 9b (locations, mortgage): profile copies, a location timeline, a mortgage, a home and
    FX assumptions.

    Version 3 had none; it reads as no timeline (every year uses the step 8 `location`, with no
    local tax), no mortgage, no home and no FX rates, which is exactly how version 3 plans were
    projected, so their numbers do not change."""
    data.setdefault("locations", [])
    data.setdefault("location_timeline", [])
    data.setdefault("mortgage", None)
    data.setdefault("home", None)
    assumptions = data.get("assumptions")
    if isinstance(assumptions, dict):
        assumptions.setdefault("fx", {})
    return data


def _v4_to_v5(data: ScenarioJson) -> ScenarioJson:
    """Step 10 (optimizer, comparison): comparison weights, and a Roth conversion plan may hold
    a fixed schedule, fill levels and limits.

    Version 4 had none; it reads as the default weights, an empty schedule and no limits, which
    is exactly how version 4 plans were projected, so their numbers do not change."""
    data.setdefault(
        "comparison",
        {
            "tax": "1",
            "cliff_costs": "1",
            "after_tax_value": "1",
            "ending_net_worth": "0",
            "shortfall_years": "1",
        },
    )
    strategy = data.get("strategy")
    conv = strategy.get("roth_conversion") if isinstance(strategy, dict) else None
    if isinstance(conv, dict):
        conv.setdefault("schedule", {})
        conv.setdefault("fill", {})
        conv.setdefault("limits", {})
    return data


def _v5_to_v6(data: ScenarioJson) -> ScenarioJson:
    """User-supplied location values: a profile value may carry `estimate`, `cross_check` and
    `cross_check_url` and a "Provided by ..." source; a health component may have a childless
    rate and age (health `childless` flag); asset taxes may hold a multiplier (Hebesatz) and a
    base amount (Grundsteuermessbetrag).

    All are optional with defaults that mean "not used" (not estimated, no cross-check, not
    childless, no multiplier), so version 5 profile copies read and project exactly as saved;
    nothing is rewritten. A v5 Stuttgart copy keeps its null care rate and still blocks until
    the user fills it in or copies the updated seed."""
    return data


# from_version -> function producing from_version + 1
MIGRATIONS: dict[int, Migration] = {
    1: _v1_to_v2,
    2: _v2_to_v3,
    3: _v3_to_v4,
    4: _v4_to_v5,
    5: _v5_to_v6,
}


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
