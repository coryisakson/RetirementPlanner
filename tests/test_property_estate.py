"""J1: owned properties pass to heirs with the estate (synthetic values only).

Rule under test: a property owned at a death (not sold on or before that year; rented ones too)
is part of the estate like the home: its indexed MARKET value is in the gross estate, half to the
surviving spouse at a first death (joint ownership, marital deduction) and all to the heirs at the
last. Real estate gets a step-up in basis, so no income tax on the gain.
"""

from __future__ import annotations

import copy
from decimal import Decimal
from typing import Any

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.projection import ProjectionResult, Scenario, project

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
V = D("400000.00")


def _prop(pid: str = "lot", **kw: Any) -> dict[str, Any]:
    return {
        "id": pid,
        "label": "Synthetic lot",
        "location_id": "us-id-mccall",
        "value": str(V),
        "growth": "0",
        # Rented: no property tax is charged, so balances match the no-property run and the
        # difference in the estate is exactly the property's value.
        "rented": True,
        **kw,
    }


def _run(properties: list[dict[str, Any]], first: int = 2050, last: int = 2055) -> ProjectionResult:
    data = sample_scenario()
    data["taxpayer"]["death_year"] = first
    data["spouse"]["death_year"] = last
    data["properties"] = copy.deepcopy(properties)
    res = project(Scenario.model_validate(data), RULES)
    assert res.inheritance is not None
    return res


def test_final_death_adds_the_indexed_value_to_estate_and_heirs() -> None:
    base, with_prop = _run([]), _run([_prop()])
    assert with_prop.inheritance is not None and base.inheritance is not None
    # The whole value is in the gross estate over both events, all of it reaching the heirs.
    assert with_prop.inheritance.gross_estate - base.inheritance.gross_estate == V
    assert with_prop.summary.gross_estate is not None and base.summary.gross_estate is not None
    assert with_prop.summary.gross_estate - base.summary.gross_estate == V
    # The final event's heirs receive the whole value (half inherited, half the survivor's own).
    assert with_prop.inheritance.events[1].to_heirs - base.inheritance.events[1].to_heirs == V


def test_first_death_half_to_spouse_half_in_decedent_estate() -> None:
    base, with_prop = _run([]), _run([_prop()])
    assert base.inheritance and with_prop.inheritance
    b0, w0 = base.inheritance.events[0], with_prop.inheritance.events[0]
    assert w0.gross_estate - b0.gross_estate == V / 2
    assert w0.to_spouse - b0.to_spouse == V / 2
    assert w0.to_heirs == b0.to_heirs  # nothing leaves the household at the first death
    # The survivor owns the whole property by then: the final estate holds all of it.
    w1, b1 = with_prop.inheritance.events[1], base.inheritance.events[1]
    assert w1.gross_estate - b1.gross_estate == V


def test_net_to_heirs_rises_by_the_value() -> None:
    base, with_prop = _run([]), _run([_prop()])
    nb, nw = base.summary.net_to_heirs, with_prop.summary.net_to_heirs
    assert nb is not None and nw is not None
    assert nw - nb == V  # no estate tax at this size, no income tax on stepped-up real estate


def test_two_properties_add() -> None:
    one = _run([_prop()])
    two = _run([_prop(), _prop("lot2", label="Second lot")])
    assert two.inheritance and one.inheritance
    assert two.inheritance.gross_estate - one.inheritance.gross_estate == V


def _property_lines(res: ProjectionResult) -> list[str]:
    assert res.inheritance
    return [
        a.account_id
        for e in res.inheritance.events
        for h in e.heirs
        for a in h.accounts
        if a.kind == "property"
    ]


def test_sold_before_death_is_excluded_and_rented_is_counted() -> None:
    # K2 changed this test: a sold property used to vanish (estate == base); now its net proceeds
    # (400,000 less 6% selling costs = 376,000, a loss so no tax) sit in the brokerage account, so
    # the estate is HIGHER than base, but the property itself is no longer in it.
    base = _run([])
    sold = _run(
        [_prop(sold_year=2040, sale_proceeds_to="brokerage")]
    )  # rented too: no tax drag before the sale
    rented = _run([_prop()])
    assert sold.inheritance and base.inheritance and rented.inheritance
    assert _property_lines(sold) == [] and _property_lines(rented) != []
    assert sold.inheritance.gross_estate > base.inheritance.gross_estate
    assert rented.inheritance.gross_estate - base.inheritance.gross_estate == V


def test_sold_in_the_death_year_is_excluded() -> None:
    # sold_year <= death year: the property is not in the estate. K2 changed this test: the net
    # proceeds (400,000 - 24,000 selling costs, a loss so no tax) are deposited in the brokerage
    # at the end of the sale year, with no growth that year, so they are in the estate instead.
    base, sold = _run([]), _run([_prop(sold_year=2050, sale_proceeds_to="brokerage")])
    assert sold.inheritance and base.inheritance
    assert _property_lines(sold) == []
    assert sold.inheritance.events[0].gross_estate - base.inheritance.events[0].gross_estate == D(
        "376000.00"
    )


def test_value_is_indexed_to_the_death_year() -> None:
    res, base = _run([_prop(growth="0.03")]), _run([])
    assert res.inheritance and base.inheritance
    first = res.inheritance.events[0].gross_estate - base.inheritance.events[0].gross_estate
    years = 2050 - res.start_year + 1
    assert first == (V * (D("1.03") ** years) / 2).quantize(D("0.01"))


def test_owned_not_rented_property_is_a_line_in_the_heirs_breakdown() -> None:
    res = _run([_prop(rented=False)])
    assert res.inheritance
    lines = [a for h in res.inheritance.events[1].heirs for a in h.accounts if a.kind == "property"]
    assert sum(a.value for a in lines) == V and {a.account_id for a in lines} == {"property:lot"}


def test_death_notes_list_each_property() -> None:
    res = _run([_prop()])
    assert res.inheritance
    for e in res.inheritance.events:
        notes = " ".join(e.notes)
        assert "Properties: Synthetic lot" in notes and "step-up" in notes
        assert "sale not modelled" in notes


def test_estate_tax_rises_when_the_property_crosses_the_exclusion() -> None:
    # Both die the same year: each estate uses its own exclusion, no portability.
    assert _run([], 2050, 2050).inheritance.estate_tax == 0  # type: ignore[union-attr]
    big = _run([_prop(value="100000000.00")], 2050, 2050)
    assert big.inheritance and big.inheritance.estate_tax > 0


def test_no_properties_is_unchanged() -> None:
    assert _run([]).model_dump_json() == _run([]).model_dump_json()
    assert all(not any("Properties:" in n for n in e.notes) for e in _run([]).inheritance.events)  # type: ignore[union-attr]
