"""K3: rental income, depreciation, passive-loss limit and recapture (synthetic values only).

Base case (2026 verified rules, single filer, no state tax, all returns and inflation 0): the
household lives on a cash account (50,000 spending) and rents a 400,000 lot in McCall (property tax
rate 0.0047 from the seed profile, so 1,880 a year).

Year 1 by hand, rent 5,000 a month, 5% vacancy, 3,000 expenses:
    rent 5,000 x 12                 60,000.00
    vacancy 5%                      -3,000.00   -> 57,000.00
    expenses                        -3,000.00
    property tax 400,000 x 0.0047   -1,880.00
    depreciation (400,000 x 0.8) / 27.5 = 320,000 / 27.5 = 11,636.36
    net rental income               40,483.64   -> Schedule E, whole dollars 40,484
    standard deduction (single)    -16,100
    taxable income                  24,384
    tax: Tax Table row 24,350-24,400 (midpoint 24,375): 10% x 12,400 = 1,240.00
         + 12% x (24,375 - 12,400) = 1,437.00 -> 2,677
Cash: 57,000 - 3,000 (expenses) = 54,000 in; property tax 1,880 and tax 2,677 out; spending 50,000
-> 54,000 - 1,880 - 2,677 - 50,000 = -557 comes out of cash.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_engine.projection import ProjectionResult
from planner_engine.rules.models import FilingStatus
from planner_engine.tax import compute_federal_tax
from planner_engine.tax.inputs import Person, TaxInput
from test_property_sale import _lines, _run, _scenario

RULES = verified_rules(DEFAULT_RULES_DIR)
D = Decimal
RENT: dict[str, Any] = {
    "value": "400000",
    "rented": True,
    "monthly_rent": "5000",
    "vacancy_pct": "0.05",
    "rental_expenses_annual": "3000",
}


def _rental(prop: dict[str, Any] | None = None, **scenario: Any) -> ProjectionResult:
    data = _scenario(prop={**RENT, **(prop or {})})
    for k, v in scenario.items():
        data[k] = v
    return _run(data)


def test_rental_year_hand_computed() -> None:
    res = _rental()
    row = res.rows[0]
    assert row.taxable_income == D(24384)
    assert row.income_tax == D(2677) and row.niit == 0
    assert row.asset_tax == D("1880.00")  # property tax is charged once there is rent
    # The cash reduces what has to be withdrawn: 54,000 in, 1,880 + 2,677 + 50,000 out.
    assert row.end_balances["cash"] == D(1000000) - D(557)
    t = _lines(res, 2026, "rental:lot")
    assert t["gross_rent"] == D("60000.00") and t["vacancy"] == D("3000.00")
    assert t["expenses"] == D("3000.00") and t["property_tax"] == D("1880.00")
    assert t["depreciation"] == D("11636.36") and t["net_income"] == D("40483.64")
    assert t["taxable_income"] == D("40483.64") and t["cash"] == D("54000.00")


def test_rent_indexes_with_its_own_growth_and_expenses_with_inflation() -> None:
    data = _scenario(prop={**RENT, "rent_growth": "0.10"})
    data["assumptions"]["inflation"] = "0.02"
    t = _lines(_run(data), 2028, "rental:lot")
    assert t["gross_rent"] == D("72600.00")  # 60,000 x 1.1^2
    assert t["expenses"] == D("3121.20")  # 3,000 x 1.02^2


def test_depreciation_off_and_explicit_basis() -> None:
    off = _lines(_rental({"depreciate": False}), 2026, "rental:lot")
    assert off["depreciation"] == 0 and off["net_income"] == D("52120.00")
    explicit = _lines(_rental({"depreciable_basis": "27500"}), 2026, "rental:lot")
    assert explicit["depreciation"] == D("1000.00")


def test_depreciation_stops_when_fully_depreciated() -> None:
    # 5,500 / 27.5 = 200 a year: 27 full years (2026-2052 = 5,400), 100 left in 2053, then none.
    data = _scenario(prop={**RENT, "depreciable_basis": "5500"})
    data["end_year"] = 2054
    data["accounts"][0]["account"]["balance"] = "5000000"
    res = _run(data)
    dep = {r.year: _lines(res, r.year, "rental:lot")["depreciation"] for r in res.rows}
    assert dep[2026] == D(200) and dep[2052] == D(200)
    assert dep[2053] == D(100) and dep[2054] == 0
    assert sum(dep.values()) == D(5500)


def test_loss_is_limited_by_magi_and_carried_forward() -> None:
    # Wages 130,000. Rent 500 a month: 6,000 x 0.95 = 5,700, less 4,000 expenses, 1,880 property
    # tax and 11,636.36 depreciation = -11,816.36.
    # 2026 has no earlier return, so MAGI is the year's wages: 130,000 -> allowance
    # 25,000 - 50% x (130,000 - 100,000) = 10,000. Allowed 10,000, suspended 1,816.36.
    # 2027: MAGI of 2026 = 120,000 -> allowance 15,000 covers the new loss; the old stays suspended.
    prop = {**RENT, "monthly_rent": "500", "rental_expenses_annual": "4000"}
    data = _scenario(prop=prop)
    data["taxpayer"].update(wages="130000", retirement_date="2040-01-01")
    res = _run(data)
    y1, y2 = _lines(res, 2026, "rental:lot"), _lines(res, 2027, "rental:lot")
    assert y1["net_income"] == D("-11816.36")
    p1 = _lines(res, 2026, "rental_passive")
    assert p1["allowance"] == D(10000) and p1["allowed_loss"] == D(10000)
    assert p1["suspended_end"] == D("1816.36")
    assert res.rows[0].agi == D(120000)
    p2 = _lines(res, 2027, "rental_passive")
    assert p2["allowance"] == D(15000) and p2["allowed_loss"] == D("11816.36")
    assert p2["suspended_end"] == D("1816.36")
    assert y2["taxable_income"] == D("-11816.36")


def test_properties_net_against_each_other_before_the_limit() -> None:
    # lot: -11,816.36 (see above); cottage, no depreciation: 9,000 x 12 x 0.95 = 102,600 less
    # 1,880 property tax = 100,720.00. The activity's net 88,903.64 is positive: no limit, no
    # suspended loss.
    loss = {**RENT, "monthly_rent": "500", "rental_expenses_annual": "4000"}
    cottage = {
        "id": "gain",
        "label": "Cottage",
        "location_id": "us-id-mccall",
        "value": "400000",
        "growth": "0",
        "depreciate": False,
        "rented": True,
        "monthly_rent": "9000",
    }
    data = _scenario(prop=loss)
    data["taxpayer"].update(wages="130000", retirement_date="2040-01-01")
    data["properties"].append(cottage)
    p = _lines(_run(data), 2026, "rental_passive")
    assert p["net_income"] == D("88903.64") and p["suspended_end"] == 0
    assert p["taxable_income"] == D("88903.64")


def test_suspended_loss_offsets_later_net_rental_income() -> None:
    # Rent 500 a month growing 50% a year turns the lot profitable; the loss suspended on the way
    # (MAGI over 100,000 shrinks the allowance) is used against the later net income.
    prop = {**RENT, "monthly_rent": "500", "rental_expenses_annual": "4000", "rent_growth": "0.5"}
    data = _scenario(prop=prop)
    data["taxpayer"].update(wages="130000", retirement_date="2040-01-01")
    data["end_year"] = 2040
    res = _run(data)
    suspended = D(0)
    used_any = False
    for r in res.rows:
        p = _lines(res, r.year, "rental_passive")
        loss = max(-p["net_income"], D(0))
        expected = suspended + loss - p["allowed_loss"] - p["used_suspended"] - p["released"]
        assert p["suspended_end"] == expected
        assert p["used_suspended"] <= suspended
        used_any = used_any or p["used_suspended"] > 0
        suspended = p["suspended_end"]
    assert used_any and suspended == 0


def test_suspended_loss_released_in_the_year_of_sale_and_recapture() -> None:
    # Loss property as above, sold in 2028 at 484,000 (growth 10%, two years): no rent in 2028.
    # Suspended at the start of 2028: 1,816.36 (see the carry test), released in the sale year.
    # Depreciation taken 2026-2027: 2 x 11,636.36 = 23,272.72.
    # gain = 484,000 - 29,040 (6%) - (400,000 - 23,272.72) = 78,232.72
    # recaptured (unrecaptured 1250, taxed as ordinary here) = min(gain, 23,272.72) = 23,272.72
    # long-term part = 78,232.72 - 23,272.72 = 54,960.00
    prop = {
        **RENT,
        "monthly_rent": "500",
        "rental_expenses_annual": "4000",
        "growth": "0.10",
        "sold_year": 2028,
        "purchase_basis": "400000",
        "depreciable_basis": "320000",
    }
    data = _scenario(prop=prop)
    data["taxpayer"].update(wages="130000", retirement_date="2040-01-01")
    res = _run(data)
    p = _lines(res, 2028, "rental_passive")
    assert p["released"] == D("1816.36") and p["taxable_income"] == D("-1816.36")
    t = _lines(res, 2028, "property_sale:lot")
    assert t["depreciation_taken"] == D("23272.72")
    assert t["gain"] == D("78232.72") and t["recapture"] == D("23272.72")
    assert t["taxable_gain"] == D("54960.00")
    row = res.rows[2]
    assert row.income.capital_gains == D(54960)
    # no rent, no depreciation and no property tax in the sale year
    assert not [x for x in row.trace if x.step == "rental:lot"]
    assert row.asset_tax == 0


def test_rented_with_zero_rent_is_the_old_behaviour() -> None:
    plain = _run(_scenario())
    rented = _run(_scenario(prop={"rented": True}))
    assert rented.rows[0].asset_tax == 0  # still no property tax
    assert [r.end_balances for r in rented.rows] == [r.end_balances for r in plain.rows]
    assert [r.federal_tax for r in rented.rows] == [r.federal_tax for r in plain.rows]
    assert not [x for x in rented.rows[0].trace if x.step.startswith("rental")]
    for row in rented.rows:
        assert row.income.rental_income == 0 and row.income.depreciation_recapture == 0
        assert not [t for t in row.trace if t.step.startswith("property_sale")]


def test_not_rented_property_with_rent_set_is_ignored() -> None:
    res = _rental({"rented": False})
    assert res.rows[0].income_tax == 0
    assert not [x for x in res.rows[0].trace if x.step.startswith("rental")]


def test_rental_income_is_taxed_by_the_state_too() -> None:
    timeline = [{"location_id": "us-id-mccall", "start_year": 2026}]
    with_rent = _rental(location_timeline=timeline)
    without = _run({**_scenario(prop={"rented": True}), "location_timeline": timeline})
    assert without.rows[0].local_tax == 0
    assert with_rent.rows[0].local_tax > 0


def test_tax_core_rental_and_recapture_are_ordinary_and_net_investment_income() -> None:
    # Single, wages 180,000 + rental 40,000 + recapture 10,000: MAGI 230,000, NII 50,000, the
    # excess over the 200,000 threshold is 30,000 (smaller than NII) -> NIIT 3.8% x 30,000 = 1,140.
    rules = RULES[0]
    base = TaxInput(filing_status=FilingStatus.SINGLE, taxpayer=Person(age=50), wages=D(180000))
    both = base.model_copy(
        update={"rental_income": D(40000), "unrecaptured_section_1250_gain": D(10000)}
    )
    r = compute_federal_tax(both, rules)
    assert r.agi == D(230000) and r.niit.tax == D(1140)
    # the same ordinary tax as 50,000 of other ordinary income
    other = base.model_copy(update={"self_employment_income": D(50000)})
    assert compute_federal_tax(other, rules).income_tax == r.income_tax
    # a loss lowers AGI and never makes net investment income negative
    loss = base.model_copy(update={"rental_income": D(-10000)})
    assert compute_federal_tax(loss, rules).agi == D(170000)
