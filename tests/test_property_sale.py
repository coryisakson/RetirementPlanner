"""K2: sale of a property or the home: gain, sec.121, LTCG tax, proceeds (synthetic values only).

Base case (all hand-computed, 2026 verified rules, single filer, no state tax, all returns 0):
the household lives on a cash account (50,000 spending, no income, so no tax) and owns a 500,000
property (growth 0) bought for 300,000, sold in 2026 with 6% selling costs.

    price                 500,000
    selling costs 6%      -30,000       (price x 0.06)
    basis                -300,000
    gain                  170,000       long term
    standard deduction    -16,100       (single, rules/2026.yaml)
    taxable income        153,900       all of it preferential
    0% up to 49,450       0
    15% on 153,900 - 49,450 = 104,450   -> 15,667.50 -> Form 1040 line 16 rounds to 15,668
    NIIT: MAGI 170,000 is under the single threshold 200,000 -> 0
    net proceeds          500,000 - 30,000 - 15,668 = 454,332  (deposited, basis = net proceeds)
"""

from __future__ import annotations

import copy
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_engine.projection import ProjectionResult, Scenario, project

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)


def _scenario(
    *,
    prop: dict[str, Any] | None = None,
    home: dict[str, Any] | None = None,
    filing: str = "single",
) -> dict[str, Any]:
    data = sample_scenario()
    data["name"] = "synthetic sale"
    data["end_year"] = 2028
    data["filing_status"] = filing
    data["taxpayer"].update(
        birth_date="1968-03-15", retirement_date="2020-01-01", wages="0.00", social_security=None
    )
    if filing == "single":
        data["spouse"] = None
    else:
        data["spouse"].update(wages="0.00", social_security=None)
    data["accounts"] = [
        {
            "account": {"kind": "cash", "id": "cash", "owner": "taxpayer", "balance": "1000000"},
        },
        {
            "account": {
                "kind": "taxable",
                "id": "brokerage",
                "owner": "taxpayer",
                "balance": "10000",
                "cost_basis": "10000",
            },
            "asset_mix": {"stocks": "1"},
        },
    ]
    data["spending"] = {"annual": "50000", "indexed": False, "one_off": []}
    data["assumptions"]["returns"] = {k: "0" for k in ("stocks", "bonds", "cash", "real_estate")}
    data["assumptions"]["inflation"] = "0"
    data["health"] = {"coverage": [], "household_size": None, "prior_magi": {}}
    data["location"] = None
    data["locations"] = [
        loc for loc in sample_scenario()["locations"] if loc["id"] == "us-id-mccall"
    ]
    data["properties"] = []
    data["home"] = None
    if prop is not None:
        data["properties"] = [
            {
                "id": "lot",
                "label": "Synthetic lot",
                "location_id": "us-id-mccall",
                "value": "500000",
                "growth": "0",
                # Proceeds are spent unless a target is set (S1b); these tests pin the deposit.
                "sale_proceeds_to": "brokerage",
                **prop,
            }
        ]
    if home is not None:
        data["home"] = {
            "location_id": "us-id-mccall",
            "value": "500000",
            "growth": "0",
            "sale_proceeds_to": "brokerage",
            **home,
        }
    return data


def _run(data: dict[str, Any]) -> ProjectionResult:
    return project(Scenario.model_validate(copy.deepcopy(data)), RULES)


def _lines(res: ProjectionResult, year: int, step: str) -> dict[str, Decimal]:
    row = next(r for r in res.rows if r.year == year)
    entry = next(t for t in row.trace if t.step == step)
    return dict(entry.lines)


def test_property_sale_hand_computed() -> None:
    res = _run(_scenario(prop={"sold_year": 2026, "purchase_basis": "300000"}))
    row = res.rows[0]
    assert row.income.capital_gains == D(170000)
    assert row.taxable_income == D(153900)
    assert row.income_tax == D(15668) and row.niit == 0
    assert row.federal_tax == D(15668)
    # Proceeds: cash pays the 50,000 of spending; the brokerage gets the net proceeds with basis.
    assert row.end_balances["cash"] == D(950000)
    assert row.end_balances["brokerage"] == D(10000) + D(454332)
    assert row.shortfall == 0
    t = _lines(res, 2026, "property_sale:lot")
    assert t["price"] == D(500000) and t["selling_costs"] == D(30000)
    assert t["basis"] == D(300000) and t["exclusion"] == 0 and t["gain"] == D(170000)
    assert t["taxable_gain"] == D(170000) and t["tax"] == D(15668)
    assert t["net_proceeds"] == D(454332)


def test_basis_of_proceeds_equals_net_proceeds() -> None:
    # Selling the deposited money again later realizes no gain: draw the brokerage down.
    data = _scenario(prop={"sold_year": 2026, "purchase_basis": "300000"})
    data["accounts"][0]["account"]["balance"] = "0"
    data["spending"]["annual"] = "100000"
    res = _run(data)
    later = res.rows[1]
    assert later.income.capital_gains == 0
    assert later.federal_tax == 0


def test_loss_is_not_taxed_and_not_carried() -> None:
    res = _run(_scenario(prop={"sold_year": 2026, "purchase_basis": "600000"}))
    row = res.rows[0]
    assert row.income.capital_gains == 0 and row.federal_tax == 0
    t = _lines(res, 2026, "property_sale:lot")
    assert t["gain"] == D(-130000) and t["taxable_gain"] == 0 and t["tax"] == 0
    assert t["net_proceeds"] == D(470000)
    assert res.rows[1].income.capital_gains == 0  # no carryover


def test_home_below_exclusion_no_tax() -> None:
    # single exclusion 250,000; gain 170,000
    res = _run(_scenario(home={"sold_year": 2026, "purchase_basis": "300000"}))
    row = res.rows[0]
    assert row.federal_tax == 0 and row.income.capital_gains == 0
    t = _lines(res, 2026, "property_sale:home")
    assert t["gain"] == D(170000) and t["exclusion"] == D(170000) and t["taxable_gain"] == 0
    assert t["net_proceeds"] == D(470000)
    assert row.end_balances["brokerage"] == D(10000) + D(470000)


def test_home_above_exclusion_taxes_the_excess() -> None:
    # basis 100,000: gain 500,000 - 30,000 - 100,000 = 370,000; less 250,000 = 120,000 taxable.
    # Taxable income 120,000 - 16,100 = 103,900; 15% on 103,900 - 49,450 = 54,450 is 8,167.50,
    # which line 16 rounds to 8,168.
    res = _run(_scenario(home={"sold_year": 2026, "purchase_basis": "100000"}))
    row = res.rows[0]
    assert row.income.capital_gains == D(120000)
    assert row.federal_tax == D(8168)
    t = _lines(res, 2026, "property_sale:home")
    assert t["gain"] == D(370000) and t["exclusion"] == D(250000)
    assert t["net_proceeds"] == D(470000) - D(8168)


def test_home_joint_exclusion_500k() -> None:
    res = _run(_scenario(home={"sold_year": 2026, "purchase_basis": "0"}, filing="mfj"))
    t = _lines(res, 2026, "property_sale:home")
    assert t["gain"] == D(470000) and t["exclusion"] == D(470000) and t["tax"] == 0


def test_home_not_primary_residence_gets_no_exclusion() -> None:
    res = _run(
        _scenario(home={"sold_year": 2026, "purchase_basis": "300000", "primary_residence": False})
    )
    assert _lines(res, 2026, "property_sale:home")["exclusion"] == 0
    assert res.rows[0].federal_tax == D(15668)


def test_property_never_gets_the_exclusion() -> None:
    res = _run(_scenario(prop={"sold_year": 2026, "purchase_basis": "450000"}))
    t = _lines(res, 2026, "property_sale:lot")
    assert t["exclusion"] == 0 and t["gain"] == D(20000)


def test_basis_defaults_to_start_value_and_growth_is_the_gain() -> None:
    # No basis: start value 500,000, growth 10% a year, sold 2028 (two years in): price
    # 500,000 x 1.1^2 = 605,000, costs 36,300, gain 605,000 - 36,300 - 500,000 = 68,700.
    data = _scenario(prop={"sold_year": 2028, "growth": "0.10"})
    t = _lines(_run(data), 2028, "property_sale:lot")
    assert t["price"] == D("605000.00") and t["selling_costs"] == D("36300.00")
    assert t["basis"] == D(500000) and t["gain"] == D("68700.00")


def test_destination_account_gets_the_money() -> None:
    data = _scenario(
        prop={"sold_year": 2026, "purchase_basis": "300000", "sale_proceeds_to": "cash"}
    )
    row = _run(data).rows[0]
    assert row.end_balances["cash"] == D(950000) + D(454332)
    assert row.end_balances["brokerage"] == D(10000)


def test_property_tax_and_estate_after_sale() -> None:
    data = _scenario(prop={"sold_year": 2026, "purchase_basis": "300000"})
    data["taxpayer"]["death_year"] = 2028
    res = _run(data)
    assert all(r.asset_tax == 0 for r in res.rows)
    assert res.inheritance is not None
    assert all(p.id != "lot" for e in res.inheritance.events for p in getattr(e, "properties", ()))


def test_sale_raises_magi_in_the_sale_year() -> None:
    sold = _run(_scenario(prop={"sold_year": 2026, "purchase_basis": "300000"}))
    kept = _run(_scenario(prop={"purchase_basis": "300000"}))
    assert sold.rows[0].cliffs.magi["aca"] - kept.rows[0].cliffs.magi["aca"] == D(170000)
    assert sold.rows[0].agi - kept.rows[0].agi == D(170000)


def test_no_sale_fields_means_identical_results() -> None:
    plain = _run(_scenario(prop={"purchase_basis": "300000"}))
    assert [r.federal_tax for r in plain.rows] == [D(0)] * len(plain.rows)
    explicit = _run(
        _scenario(prop={"purchase_basis": "300000", "selling_cost_pct": "0.1", "sold_year": None})
    )
    assert explicit.model_dump(mode="json") == plain.model_dump(mode="json")


def test_destination_account_missing_from_the_plan_is_a_validation_error() -> None:
    data = _scenario(prop={"sold_year": 2026})
    data["accounts"] = []
    with pytest.raises(ValidationError, match="not a taxable or cash account"):
        Scenario.model_validate(data)
