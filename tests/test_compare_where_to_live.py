"""Locations slice L-S7 (locations-ui.md §2.9): Compare where to live.

The web page now sends the options the user built: option A is the plan's own `location_timeline`
exactly as saved (an empty list when the plan has no moves), and "Use option X in my plan" writes
the option's timeline into the plan. The engine is unchanged; these checks pin the two promises the
page relies on:

- option A gives the saved plan's own results (a comparison changes nothing about a saved plan);
- an option, once written into the plan, projects to the very row the comparison showed.
"""

from __future__ import annotations

from typing import Any

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.projection import Scenario, project
from planner_engine.projection.models import LocationSegment
from planner_engine.recommend.timelines import TimelineCandidate, compare_timelines

RULES = verified_rules(DEFAULT_RULES_DIR)
FIGURES = (
    "lifetime_us_tax",
    "lifetime_local_tax",
    "lifetime_foreign_tax_credit",
    "lifetime_local_health_cost",
    "lifetime_asset_tax",
    "lifetime_aca_credit",
    "lifetime_irmaa_surcharge",
    "ending_balance",
    "after_tax_ending_balance",
    "lifetime_budget",
)


def plan(**update: Any) -> Scenario:
    data = sample_scenario()
    data["end_year"] = 2040
    data.update(update)
    return Scenario.model_validate(data)


def same_as_projection(s: Scenario, row: Any) -> None:
    summary = project(s, RULES).summary
    assert row.ran
    for f in FIGURES:
        assert getattr(row, f) == getattr(summary, f), f


def test_option_a_is_the_saved_plan_without_moves() -> None:
    s = plan()
    assert s.location_timeline == ()
    t = compare_timelines(s, RULES, [TimelineCandidate(label="A: Stay in McCall", timeline=())])
    same_as_projection(s, t.rows[0])


def test_option_a_is_the_saved_plan_with_moves() -> None:
    moves = [
        {"location_id": "us-id-mccall", "start_year": 2026},
        {"location_id": "de-stuttgart", "start_year": 2033},
    ]
    s = plan(location_timeline=moves)
    a = TimelineCandidate(label="A", timeline=s.location_timeline)
    same_as_projection(s, compare_timelines(s, RULES, [a]).rows[0])


def test_use_in_my_plan_projects_the_row_the_comparison_showed() -> None:
    # "Move to Stuttgart in 2031" on a plan with no moves: the page sends only the move (the
    # engine keeps the plan's own place until then) and writes the same list into the plan.
    s = plan()
    move = (LocationSegment(location_id="de-stuttgart", start_year=2031),)
    t = compare_timelines(
        s,
        RULES,
        [
            TimelineCandidate(label="A", timeline=()),
            TimelineCandidate(label="B: Move to Stuttgart in 2031", timeline=move),
        ],
    )
    row = t.rows[1]
    used = Scenario.model_validate(
        {**s.model_dump(), "location_timeline": [x.model_dump() for x in move]}
    )
    same_as_projection(used, row)
    assert row.after_tax_ending_balance != t.rows[0].after_tax_ending_balance
