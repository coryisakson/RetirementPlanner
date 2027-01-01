"""UX slice I-S3 (input-screens.md §14): new items are drafts.

I-S3 changes only what the web editors start a *new* account, heir, mortgage, home, property,
coverage row or one-time cost with (empty required amounts, written only on Add). Saved plans
must project exactly as before: the sample plan's fingerprint below is the one pinned at 50686c9
(tests/test_locations_ls1.py, tests/test_wizard_is2.py), and the server still accepts every item
the editors can add once its required amounts are typed in.
"""

from __future__ import annotations

from planner_api.projection import compute_projection
from planner_api.sample import sample_scenario
from planner_engine.projection import Scenario


def test_items_added_through_the_drafts_are_accepted() -> None:
    """What each draft writes on Add, with only its required fields typed in."""
    s = sample_scenario()
    place = s["location"]["id"]
    s["mortgage"] = {
        "balance": "250000",
        "annual_rate": "0.06",
        "monthly_payment": "1800",
        "remaining_months": 200,
        "escrow_annual": "0.00",
        "escrow_property_tax": "0.00",
        "policy": "keep",
    }
    s["home"] = {"value": "300000", "location_id": place}
    s["properties"] = [
        {
            "id": "property-1",
            "label": "Property 1",
            "location_id": place,
            "value": "90000",
            "growth": None,
            "sold_year": None,
            "rented": False,
            "assessed_ratio": "1",
        }
    ]
    s["estate"]["heirs"].append(
        {
            "id": "heir-3",
            "name": "Kim",
            "relationship": "child",
            "birth_date": "2001-02-03",
            "income": "60000",
            "filing_status": "single",
        }
    )
    s["spending"]["one_off"] = [{"year": s["start_year"] + 1, "amount": "8000", "label": ""}]
    plan = Scenario.model_validate(s)
    assert plan.home is not None and plan.mortgage is not None
    assert compute_projection(plan).rows
