"""SOFA exemption: a per-segment switch that zeroes German local health premiums, local income
tax and the foreign tax credit for the segment's years (schema 11).

Scenarios are synthetic (the sample household in Stuttgart); no saved plan is read.
"""

from __future__ import annotations

import copy
import json
from decimal import Decimal
from pathlib import Path
from typing import Any

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import SCHEMA_VERSION, upgrade_scenario
from planner_engine.locations import load_location_dir
from planner_engine.projection import Scenario, project

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}
EXEMPT_FROM = 2028


def stuttgart(sofa: bool, *, end_year: int = 2031) -> Scenario:
    """Stuttgart from 2026; a second Stuttgart segment from `EXEMPT_FROM` carries the flag."""
    data = sample_scenario()
    second: dict[str, Any] = {"location_id": "de-stuttgart", "start_year": EXEMPT_FROM}
    if sofa:
        second["sofa_exemption"] = True
    data.update(
        locations=[SEEDS["de-stuttgart"].model_dump(mode="json")],
        location_timeline=[{"location_id": "de-stuttgart", "start_year": 2026}, second],
        assumptions={**data["assumptions"], "fx": {"EUR": "1.0957"}},
        end_year=end_year,
    )
    return Scenario.model_validate(copy.deepcopy(data))


def test_flag_defaults_off() -> None:
    assert all(not s.sofa_exemption for s in stuttgart(False).location_timeline)
    assert stuttgart(True).location_timeline[1].sofa_exemption is True


def test_flag_on_zeroes_exempt_years_only() -> None:
    base = {r.year: r for r in project(stuttgart(False), RULES).rows}
    on = {r.year: r for r in project(stuttgart(True), RULES).rows}
    assert base[2028].local_health_cost > 0 and base[2028].local_tax > 0  # something to zero
    for year, row in on.items():
        if year >= EXEMPT_FROM:
            assert row.local_health_cost == 0
            assert row.local_tax == 0 and row.local_tax_local == 0
            assert row.foreign_tax_credit == 0
            assert row.us_tax == row.federal_tax
            assert row.local is not None and row.local.health_cost == 0
            assert row.local.income_tax == 0 and row.local.foreign_tax_credit == 0
            assert row.local.net_cost == row.local.asset_tax
        else:
            assert row == base[year]  # non-exempt years unchanged


def test_flag_on_lifetime_sums_follow_rows() -> None:
    r = project(stuttgart(True), RULES)
    s = r.summary
    assert s.lifetime_local_health_cost == sum((x.local_health_cost for x in r.rows), D(0))
    assert s.lifetime_local_tax == sum((x.local_tax for x in r.rows), D(0))
    assert s.lifetime_foreign_tax_credit == sum((x.foreign_tax_credit for x in r.rows), D(0))
    assert s.lifetime_us_tax == s.lifetime_federal_tax - s.lifetime_foreign_tax_credit
    base = project(stuttgart(False), RULES).summary
    assert s.lifetime_local_health_cost < base.lifetime_local_health_cost
    assert s.lifetime_local_tax <= base.lifetime_local_tax


def test_flag_off_matches_field_absent() -> None:
    plain = stuttgart(False)
    dumped = plain.model_dump(mode="json")
    for seg in dumped["location_timeline"]:
        seg.pop("sofa_exemption", None)
    assert project(plain, RULES) == project(Scenario.model_validate(dumped), RULES)


def test_flag_on_saves_cash_and_scores_lower() -> None:
    base = project(stuttgart(False), RULES)
    on = project(stuttgart(True), RULES)
    assert on.summary.ending_balance >= base.summary.ending_balance
    assert on.summary.score < base.summary.score


def _v10_json() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(stuttgart(False).model_dump_json())
    for seg in data["location_timeline"]:
        seg.pop("sofa_exemption", None)
    return data


def test_v10_json_reads_with_flag_false_and_is_not_mutated() -> None:
    old = _v10_json()
    snapshot = copy.deepcopy(old)
    up = upgrade_scenario(old, 10)
    assert old == snapshot  # the stored row is never rewritten in place
    assert SCHEMA_VERSION >= 11  # v12 added the ACA cap fields; v10 files still upgrade
    assert all(s["sofa_exemption"] is False for s in up["location_timeline"])
    assert all(not s.sofa_exemption for s in Scenario.model_validate(up).location_timeline)


def test_true_round_trips() -> None:
    s = stuttgart(True)
    again = Scenario.model_validate(upgrade_scenario(json.loads(s.model_dump_json()), 11))
    assert [x.sofa_exemption for x in again.location_timeline] == [False, True]
