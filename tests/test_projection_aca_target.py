"""ACA cap headroom in the projection output: when a conversion limit or target names an ACA MAGI
cap, each ACA year's cliffs carry the room to it (with the near-cap flag from the plan's margin),
the chart gets a line for it, and the summary lists the years over it.

Hand calculation as in test_conversion_aca_cap.py (single, 50, FPL $15,650, MAGI = wages + the
conversion): 250% = 39,125, less a $5,000 buffer = 34,125.
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.cliffs import Headroom
from planner_engine.projection.run import project_fixed
from planner_engine.strategies.models import ConversionLimits
from test_conversion_aca_cap import scenario
from test_projection_properties import RULES

D = Decimal


def aca_target_room(limits: ConversionLimits, **kw: int) -> Headroom | None:
    row = project_fixed(scenario(limits, **kw), RULES).rows[0]
    return next((h for h in row.cliffs.headroom if h.cliff == "aca_target"), None)


def test_year_headroom_reports_the_effective_target_and_it_is_near() -> None:
    room = aca_target_room(ConversionLimits(aca_fpl_pct=250, aca_buffer_usd=5_000))
    assert room is not None
    # The conversion fills the target exactly: no room left, which is inside the margin.
    assert (room.threshold, room.magi, room.headroom, room.over_by) == (34_125, 34_125, 0, None)
    assert room.near is True
    assert "250%" in room.label and "$5,000" in room.label


def test_chart_line_and_summary_for_a_year_under_the_target() -> None:
    res = project_fixed(scenario(ConversionLimits(aca_fpl_pct=250), amount=10_000), RULES)
    room = next(h for h in res.rows[0].cliffs.headroom if h.cliff == "aca_target")
    assert (room.threshold, room.headroom, room.near) == (39_125, 29_125, False)
    lines = [t for t in res.rows[0].thresholds if t.key == "aca_target"]
    assert [(t.basis, t.amount) for t in lines] == [("magi", 39_125)]
    assert res.summary.over_aca_target_years == ()
    assert res.rows[0].cliffs.near == ()


def test_over_target_years_are_counted_when_wages_alone_pass_the_cap() -> None:
    res = project_fixed(scenario(ConversionLimits(aca_fpl_pct=250), wages=50_000), RULES)
    room = next(h for h in res.rows[0].cliffs.headroom if h.cliff == "aca_target")
    assert (room.threshold, room.headroom, room.over_by) == (39_125, None, 10_875)
    assert res.summary.over_aca_target_years == (2026,)
    # 50,000 is still under the 400% cliff (62,600): the cliff itself is not crossed.
    assert res.summary.over_aca_cliff_years == ()


def test_near_cap_conversion_trace_shows_target_and_room() -> None:
    row = project_fixed(scenario(ConversionLimits(aca_fpl_pct=250)), RULES).rows[0]
    entry = next(t for t in row.trace if t.step == "roth_conversion")
    assert entry.lines["aca_cap_target"] == 39_125
    assert entry.lines["aca_cap_room"] == 0
    assert "within" in entry.description and "of the ACA cap" in entry.description


def test_no_target_gives_the_output_it_always_did() -> None:
    for limits in (ConversionLimits(), ConversionLimits(aca_cliff=True)):
        res = project_fixed(scenario(limits), RULES)
        assert all(h.cliff != "aca_target" for h in res.rows[0].cliffs.headroom)
        assert all(t.key != "aca_target" for t in res.rows[0].thresholds)
        assert res.summary.over_aca_target_years == ()


def test_target_headroom_carries_the_cap_percentage_and_other_kinds_do_not() -> None:
    res = project_fixed(scenario(ConversionLimits(aca_fpl_pct=250), amount=10_000), RULES)
    rooms = res.rows[0].cliffs.headroom
    assert [h.target_fpl_pct for h in rooms if h.cliff == "aca_target"] == [250]
    assert all(h.target_fpl_pct is None for h in rooms if h.cliff != "aca_target")
