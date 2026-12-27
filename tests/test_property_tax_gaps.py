"""E3: property tax counts toward SALT, works without a timeline, flags a duplicate of the home.

Synthetic scenarios only.
"""

from __future__ import annotations

import copy
from decimal import Decimal
from itertools import pairwise
from pathlib import Path
from typing import Any

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.locations import load_location_dir
from planner_engine.projection import Scenario, project

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}
ID = "us-id-mccall"
DE = "de-stuttgart"


def _stuttgart() -> dict[str, Any]:
    data = SEEDS[DE].model_dump(mode="json")
    # Test fixture only: a care-insurance rate so Stuttgart runs (mechanics, not a tax fact).
    data["health"]["components"][2]["rate"] = {
        "value": "0",
        "source": "https://example.invalid/test-fixture",
        "verified": "2026-11-30",
    }
    return data


def _prop(pid: str = "lot", **kw: Any) -> dict[str, Any]:
    return {
        "id": pid,
        "label": "Synthetic lot",
        "location_id": ID,
        "value": "1000000.00",
        "growth": "0",
        **kw,
    }


def _scenario(**update: Any) -> Scenario:
    data = sample_scenario()
    data.update(
        locations=[SEEDS[ID].model_dump(mode="json"), _stuttgart()],
        location_timeline=[{"location_id": ID, "start_year": 2026}],
        assumptions={**data["assumptions"], "fx": {"EUR": "1.0957"}},
        end_year=2030,
        mortgage={
            "balance": "600000.00",
            "annual_rate": "0.07",
            "monthly_payment": "4652.00",
            "remaining_months": 240,
            "escrow_annual": "6000.00",
            "escrow_property_tax": "3600.00",
        },
    )
    data.update(copy.deepcopy(update))
    return Scenario.model_validate(data)


def _salt_paid(s: Scenario) -> dict[int, Decimal]:
    out: dict[int, Decimal] = {}
    for r in project(s, RULES).rows:
        for t in r.trace:
            if t.step == "itemized":
                out[r.year] = t.lines["salt_paid"]
    return out


# --- (a) SALT -------------------------------------------------------------------------------------


def test_property_tax_raises_prior_year_salt() -> None:
    plain = _salt_paid(_scenario())
    with_prop = _salt_paid(_scenario(properties=[_prop()]))
    assert plain.keys() == with_prop.keys() and plain
    # 2026 has no prior year; from 2027 the prior year's $4,700 property tax is in SALT.
    assert with_prop[2026] == plain[2026]
    for year in (2027, 2028, 2029):
        # The $4,700 itself, moved a little either way by the Idaho income tax: extra
        # withdrawals pay it, while the larger deduction lowers taxable income.
        extra = with_prop[year] - plain[year]
        assert D("4000.00") < extra < D("5500.00"), year


def test_foreign_property_tax_does_not_count_as_salt() -> None:
    stuttgart = _stuttgart()
    stuttgart["asset_taxes"]["home_multiplier"] = None
    stuttgart["asset_taxes"]["home_property_rate"] = {
        "value": "0.01",
        "source": "https://example.invalid/test-fixture",
        "verified": "2026-11-30",
    }
    s = _scenario(
        locations=[SEEDS[ID].model_dump(mode="json"), stuttgart],
        properties=[_prop("flat", location_id=DE)],
    )
    rows = project(s, RULES).rows
    assert all(r.local is not None and r.local.asset_taxes["property_tax:flat"] > 0 for r in rows)

    def beyond_us_income_tax(sc: Scenario) -> list[Decimal]:
        # SALT paid less the prior year's Idaho income and home property tax: the escrowed part.
        rs = project(sc, RULES).rows
        salt = _salt_paid(sc)
        out = []
        for prev, row in pairwise(rs):
            assert prev.local is not None
            out.append(
                salt[row.year]
                - prev.local.income_tax
                - prev.local.asset_taxes.get("home_property", D(0))
            )
        return out

    # The German property tax (IRC 164(b)(6): foreign real property tax) adds nothing to SALT.
    assert beyond_us_income_tax(s) == beyond_us_income_tax(_scenario())


def test_domicile_tax_counts_as_salt_while_abroad() -> None:
    abroad = {"location_timeline": [{"location_id": DE, "start_year": 2026}]}
    plain = _salt_paid(_scenario(**abroad))
    dom = _salt_paid(_scenario(domicile_state_id=ID, **abroad))
    assert dom[2027] > plain[2027]


def test_no_properties_no_change_to_salt() -> None:
    assert _salt_paid(_scenario()) == _salt_paid(_scenario(properties=[]))


# --- (b) no timeline ------------------------------------------------------------------------------


def _no_timeline(**update: Any) -> Scenario:
    data = sample_scenario()
    data.update(
        location=SEEDS[ID].model_dump(mode="json"),
        locations=[SEEDS[ID].model_dump(mode="json"), _stuttgart()],
        assumptions={**data["assumptions"], "fx": {"EUR": "1.0957"}},
        end_year=2030,
    )
    data.update(copy.deepcopy(update))
    return Scenario.model_validate(data)


def test_property_tax_is_charged_with_location_but_no_timeline() -> None:
    r = project(_no_timeline(properties=[_prop()]), RULES)
    assert r.rows and all(x.local is not None for x in r.rows)
    assert all(x.local.asset_taxes["property_tax:lot"] == D("4700.00") for x in r.rows if x.local)
    assert r.summary.lifetime_asset_tax == D("4700.00") * len(r.rows)


def test_property_tax_is_charged_with_no_location_and_no_timeline() -> None:
    data = sample_scenario()
    data.update(locations=[SEEDS[ID].model_dump(mode="json")], properties=[_prop()], end_year=2030)
    r = project(Scenario.model_validate(data), RULES)
    assert r.summary.lifetime_asset_tax == D("4700.00") * len(r.rows)


def test_domicile_tax_is_charged_without_a_timeline() -> None:
    r = project(_no_timeline(domicile_state_id=ID), RULES)
    assert all(x.local is not None and x.local.income_tax > 0 for x in r.rows)
    assert r.summary.lifetime_local_tax > 0


def test_no_properties_no_domicile_no_timeline_is_the_location_open_ended() -> None:
    """Changed by the owner's ruling (a location is a tax home; no timeline = one entry with no
    end from the start year): this used to run no local tax at all. It now projects exactly as
    an explicit McCall entry from 2026. Federal-only (no location) is covered in
    test_housing_tax_home.py."""
    a = project(_no_timeline(), RULES)
    b = project(_no_timeline(location_timeline=[{"location_id": ID, "start_year": 2026}]), RULES)
    assert all(x.local is not None and x.location_id == ID for x in a.rows)
    assert a.summary.lifetime_local_tax > 0 and a.summary.lifetime_asset_tax == 0
    assert a.summary == b.summary


# --- (c) duplicate of the home -------------------------------------------------------------------


def test_property_in_the_homes_place_gets_a_note_but_the_same_amount() -> None:
    home = {"value": "600000.00", "location_id": ID}
    plain = project(_scenario(home=home, properties=[_prop("lot", location_id=DE)]), RULES)
    dup = project(_scenario(home=home, properties=[_prop("lot")]), RULES)
    for r in dup.rows:
        assert r.local is not None
        notes = [t for t in r.local.trace if t.step == "property_same_place_as_home:lot"]
        assert len(notes) == 1
        assert "remove it so it is not taxed twice" in notes[0].description
        assert "Synthetic lot is in the same place as the home" in notes[0].description
        assert r.local.asset_taxes["property_tax:lot"] == D("4700.00")  # still charged
    for r in plain.rows:
        assert r.local is not None
        assert not any(t.step.startswith("property_same_place") for t in r.local.trace)


def test_no_note_without_a_home() -> None:
    r = project(_scenario(properties=[_prop()]), RULES)
    assert not any(
        t.step.startswith("property_same_place") for x in r.rows if x.local for t in x.local.trace
    )
