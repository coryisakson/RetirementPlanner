"""UX slice I-S2 (input-screens.md): no silent sample data in new plans.

I-S2 changes only what the guided wizard starts a new plan with (web/src/wizardDraft.ts): no
sample person, heirs, coverage or place. Saved plans must project exactly as before: the sample
plan's fingerprint below is the one pinned at 50686c9 (tests/test_locations_ls1.py), and the
sample itself (also what "Open the sample" copies) is unchanged.
"""

from __future__ import annotations

import hashlib
from typing import Any

from planner_api.projection import compute_projection
from planner_api.sample import sample_scenario
from planner_engine.projection import Scenario

SAVED = "fa2abe11e194519ecd8fa94aced127658c32f6126ca80230e4d287231636ac0a"


def _fingerprint(data: dict[str, Any]) -> str:
    result = compute_projection(Scenario.model_validate(data))
    return hashlib.sha256(result.model_dump_json().encode()).hexdigest()


def _wizard_plan() -> dict[str, Any]:
    """What blankDraft() makes of the sample, with only the required birth date typed in."""
    s = sample_scenario()
    return {
        **s,
        "name": "My plan",
        "filing_status": "single",
        "spouse": None,
        "taxpayer": {
            "name": "",
            "birth_date": "1970-01-01",
            "retirement_date": None,
            "wages": "0.00",
            "life_expectancy": s["taxpayer"]["life_expectancy"],
            "social_security": None,
        },
        "accounts": [],
        "health": {**s["health"], "coverage": []},
        "estate": {**s["estate"], "heirs": [], "designations": []},
        "location": None,
        "locations": [],
    }


def test_saved_sample_plan_projects_byte_identically() -> None:
    sample = sample_scenario()
    assert [h["name"] for h in sample["estate"]["heirs"]] == ["Jordan", "Riley"]
    assert len(sample["health"]["coverage"]) == 4
    assert sample["location"]["id"] == "us-id-mccall"
    assert _fingerprint(sample) == SAVED


def test_wizard_plan_with_only_required_fields_runs_without_sample_data() -> None:
    plan = Scenario.model_validate(_wizard_plan())
    assert plan.estate.heirs == ()
    assert plan.health.coverage == ()
    assert plan.location is None and plan.locations == ()
    result = compute_projection(plan)
    # No place: no state or local income tax in any year.
    assert result.rows and all(row.local_tax == 0 for row in result.rows)
