"""Housing costs and tax homes: the reproductions Ho1, Ho2, Ho3 and T3 of the major-costs UX
review, as the owner ruled them.

- A plan with a location has a timeline. With none saved, the location is one entry with no end
  from the plan's start year (state income tax and home property tax included).
- The home's property tax is charged every year it is owned, at its own location, wherever the
  household lives. Away from it there is no homeowner exemption (Idaho: primary residence only).
- Property tax is charged once: an entered escrow property tax is the real bill and replaces the
  calculated one.
- After the last mortgage payment, the escrow's property tax and insurance are still paid, as
  ownership costs.

Hand figures use the McCall seed (rules/locations/us-id-mccall.yaml): rate 0.47%, homeowner
exemption 50% capped at $125,000; Sulmona's IVIE 1.06% (rules/locations/it-sulmona.yaml)."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.projection import DEFAULT_RULES_DIR, verified_rules
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import upgrade_scenario
from planner_engine.locations import load_location_dir
from planner_engine.projection import Scenario, project

D = Decimal
RULES = verified_rules(DEFAULT_RULES_DIR)
SEEDS = {p.id: p for p in load_location_dir(Path(__file__).parents[1] / "rules" / "locations")}
INFLATION = D("0.025")  # the sample's assumption


def c(v: Decimal) -> Decimal:
    return v.quantize(D("0.01"), rounding=ROUND_HALF_UP)


def scenario(**update: Any) -> Scenario:
    data = sample_scenario()
    data.update(copy.deepcopy(update))
    return Scenario.model_validate(data)


HOME = {"value": "500000.00", "location_id": "us-id-mccall"}
# A loan large enough that Schedule A is tried every year, so its trace shows the SALT paid.
BIG_LOAN = {
    "balance": "600000.00",
    "annual_rate": "0.07",
    "monthly_payment": "4652.00",
    "remaining_months": 240,
}
MCCALL_2026 = [{"location_id": "us-id-mccall", "start_year": 2026}]
MOVE_2035 = [*MCCALL_2026, {"location_id": "it-sulmona", "start_year": 2035}]


def by_year(r: Any) -> dict[int, Any]:
    return {x.year: x for x in r.rows}


def steps(row: Any) -> set[str]:
    return {t.step for t in row.trace}


# T3: a location with no timeline is one open-ended entry from the start year.


def test_sample_location_without_timeline_is_taxed_as_one_open_entry() -> None:
    """The unchanged sample (McCall, empty timeline, no domicile) now pays Idaho income tax and
    projects exactly as an explicit "McCall from 2026" entry."""
    implicit = project(scenario(), RULES)
    explicit = project(scenario(location_timeline=MCCALL_2026), RULES)
    assert implicit.summary.lifetime_local_tax > 0
    assert all(r.location_id == "us-id-mccall" for r in implicit.rows)
    assert implicit.summary == explicit.summary
    assert [r.local_tax for r in implicit.rows] == [r.local_tax for r in explicit.rows]
    assert [r.end_total for r in implicit.rows] == [r.end_total for r in explicit.rows]


def test_years_before_the_first_entry_are_at_the_plan_location() -> None:
    """A timeline that starts late leaves no untaxed gap: the years before it are at `location`."""
    late = project(
        scenario(location_timeline=[{"location_id": "it-sulmona", "start_year": 2035}]), RULES
    )
    full = project(scenario(location_timeline=MOVE_2035), RULES)
    for a, b in zip(late.rows, full.rows, strict=True):
        assert (a.year, a.location_id, a.local_tax) == (b.year, b.location_id, b.local_tax)
    assert by_year(late)[2034].location_id == "us-id-mccall"
    assert by_year(late)[2034].local_tax > 0


def test_domicile_equal_to_the_location_is_charged_once() -> None:
    """The old workaround (State of domicile = McCall, no timeline) still works and does not
    charge Idaho twice: the domicile tax runs only in years at another location."""
    dom = project(scenario(domicile_state_id="us-id-mccall"), RULES)
    explicit = project(scenario(location_timeline=MCCALL_2026), RULES)
    assert [r.local_tax for r in dom.rows] == [r.local_tax for r in explicit.rows]
    assert not any(t.step.startswith("domicile_income_tax:") for t in dom.rows[0].trace)


def test_no_location_and_no_timeline_stays_federal_only() -> None:
    r = project(scenario(location=None), RULES)
    assert r.summary.lifetime_local_tax == 0
    assert all(x.location_id is None for x in r.rows)


# Overlaps: entries are start years, so two entries overlap when they start in the same year.


def test_two_entries_in_the_same_year_are_rejected_plainly() -> None:
    same = [
        {"location_id": "us-id-mccall", "start_year": 2030},
        {"location_id": "it-sulmona", "start_year": 2030},
    ]
    with pytest.raises(ValueError, match=r"2030.*cannot overlap"):
        scenario(location_timeline=same)


# Ho1: the home's property tax every owned year, at its own location.


def test_ho1a_home_without_timeline_pays_its_property_tax() -> None:
    r = project(scenario(home=HOME), RULES)
    y = by_year(r)[2026]
    # (500,000 - min(50% x 500,000, 125,000)) x 0.47% = 375,000 x 0.0047
    assert y.local is not None and y.local.asset_taxes["home_property"] == D("1762.50")
    assert y.budget is not None and y.budget.local_costs == D("1762.50")


def test_ho1b_us_home_keeps_its_tax_after_moving_abroad() -> None:
    r = by_year(project(scenario(home=HOME, location_timeline=MOVE_2035), RULES))
    value_2035 = c(D(500000) * (1 + INFLATION) ** 9)
    loc = r[2035].local
    assert loc is not None and loc.profile_id == "it-sulmona"
    # Not the primary residence any more: no homeowner exemption.
    cent = D("0.01")
    assert loc.asset_taxes["home_property"] == pytest.approx(c(value_2035 * D("0.0047")), abs=cent)
    assert loc.asset_taxes["foreign_property"] == pytest.approx(
        c(value_2035 * D("0.0106")), abs=cent
    )
    assert "home_property_away" in steps(r[2035])


def test_us_home_tax_stays_deductible_while_abroad() -> None:
    """US real property tax is SALT wherever the owner lives: paid in 2028 (in Sulmona), on
    Schedule A in 2029. The domicile-free Italian years add no state income tax to it."""
    move = [*MCCALL_2026, {"location_id": "it-sulmona", "start_year": 2028}]
    r = by_year(project(scenario(home=HOME, location_timeline=move, mortgage=BIG_LOAN), RULES))
    loc = r[2028].local
    assert loc is not None and loc.asset_taxes["home_property"] > 0
    itemized = next(t for t in r[2029].trace if t.step == "itemized")
    assert itemized.lines["salt_paid"] == loc.asset_taxes["home_property"]


def test_foreign_home_tax_away_is_unknown_or_charged_and_never_us_salt() -> None:
    """A home in Sulmona while living in McCall: the Sulmona seed has no property-tax rate (IMU
    is not modelled), so the tax is flagged unknown, not zero. With a rate entered it is charged
    at that rate, and that foreign property tax is not on Schedule A (IRC 164(b)(6))."""
    home = {"value": "300000.00", "location_id": "it-sulmona"}
    r = by_year(project(scenario(home=home, location_timeline=MCCALL_2026), RULES))
    loc = r[2026].local
    assert loc is not None and "home_property" not in loc.asset_taxes
    assert any("UNKNOWN" in u for u in r[2026].unknown_costs)

    sul = SEEDS["it-sulmona"].model_dump(mode="json")
    sul["asset_taxes"]["home_property_rate"] = {
        "value": "0.0076",
        "source": "https://example.invalid/test-fixture",
        "verified": "2026-11-30",
    }
    locations = [p.model_dump(mode="json") for k, p in SEEDS.items() if k != "it-sulmona"]
    s = scenario(
        home=home,
        location_timeline=MCCALL_2026,
        locations=[*locations, sul],
        mortgage=BIG_LOAN,
    )
    r = by_year(project(s, RULES))
    loc = r[2026].local
    assert loc is not None and loc.asset_taxes["home_property"] == D("2280.00")  # 300,000 x 0.76%
    assert "foreign_property" not in loc.asset_taxes  # McCall has no IVIE-style tax
    itemized = next(t for t in r[2027].trace if t.step == "itemized")
    assert itemized.lines["salt_paid"] == loc.income_tax


# Ho2: one property tax. An entered escrow property tax replaces the calculated one.

LOAN = {
    "balance": "200000.00",
    "annual_rate": "0.06",
    "monthly_payment": "1500.00",
    "remaining_months": 240,
    "escrow_annual": "7200.00",
    "escrow_property_tax": "4800.00",
}


def test_ho2_escrow_property_tax_replaces_the_calculated_one() -> None:
    r = by_year(project(scenario(home=HOME, location_timeline=MCCALL_2026, mortgage=LOAN), RULES))
    y = r[2026]
    assert y.budget is not None and y.budget.housing == D(7200) + D(18000)
    assert y.local is not None and "home_property" not in y.local.asset_taxes
    assert y.budget.local_costs == 0
    assert "home_property_in_escrow" in steps(y)
    # SALT counts the escrow's tax once: 4,800 indexed + last year's Idaho income tax.
    big = {**BIG_LOAN, "escrow_annual": "7200.00", "escrow_property_tax": "4800.00"}
    r = by_year(project(scenario(home=HOME, location_timeline=MCCALL_2026, mortgage=big), RULES))
    prev = r[2026].local
    assert prev is not None
    itemized = next(t for t in r[2027].trace if t.step == "itemized")
    assert itemized.lines["salt_paid"] == c(D(4800) * (1 + INFLATION)) + prev.income_tax


def test_ho2_control_no_escrow_tax_keeps_the_calculated_one() -> None:
    loan = {**LOAN, "escrow_property_tax": "0.00"}
    y = by_year(project(scenario(home=HOME, location_timeline=MCCALL_2026, mortgage=loan), RULES))
    assert y[2026].local is not None and y[2026].local.asset_taxes["home_property"] == D("1762.50")
    assert "home_property_in_escrow" not in steps(y[2026])


# Ho3a: after the last payment, property tax and insurance are ownership costs.

SHORT = {
    "balance": "30000.00",
    "annual_rate": "0.06",
    "monthly_payment": "1330.00",
    "remaining_months": 24,
    "escrow_annual": "7200.00",
    "escrow_property_tax": "4800.00",
}


def test_ho3a_payoff_ends_payments_but_not_tax_and_insurance() -> None:
    r = by_year(project(scenario(mortgage=SHORT), RULES))
    assert "mortgage" in steps(r[2027]) and "ownership_costs" not in steps(r[2027])
    y = r[2028]
    assert y.mortgage is not None and y.mortgage.payments == 0
    assert y.housing_cost == c(D(7200) * (1 + INFLATION) ** 2)
    assert "mortgage" not in steps(y)
    own = next(t for t in y.trace if t.step == "ownership_costs")
    assert own.lines["property_tax"] == c(D(4800) * (1 + INFLATION) ** 2)
    assert own.lines["insurance"] == c(D(2400) * (1 + INFLATION) ** 2)


def test_home_sale_behaviour_is_unchanged() -> None:
    """Out of scope (Ho3b): payments and escrow still run after a sale, as before; the escrow's
    tax replaces the home's calculated tax only while the home is owned (none is calculated
    after the sale anyway)."""
    home = {**HOME, "sold_year": 2035, "sale_proceeds_to": "brokerage"}
    r = by_year(project(scenario(home=home, location_timeline=MCCALL_2026, mortgage=LOAN), RULES))
    escrow_2036 = c(D(7200) * (1 + INFLATION) ** 10)
    assert r[2036].housing_cost == escrow_2036 + D(18000)
    assert r[2036].local is not None and "home_property" not in r[2036].local.asset_taxes


# API: overlaps are rejected with the plain message; a plan saved before timelines still loads.


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def test_api_rejects_overlapping_entries_plainly(client: TestClient) -> None:
    s = sample_scenario()
    s["location_timeline"] = [
        {"location_id": "us-id-mccall", "start_year": 2030},
        {"location_id": "it-sulmona", "start_year": 2030},
    ]
    r = client.post("/api/plans", json={"name": "Overlap", "scenario": s})
    assert r.status_code == 422
    assert "two entries start in 2030. Entries cannot overlap" in r.text


def test_api_plan_without_timeline_runs_with_state_tax(client: TestClient) -> None:
    created = client.post("/api/plans", json={"name": "Old", "scenario": sample_scenario()})
    run = client.post(f"/api/plans/{created.json()['id']}/versions/1/run")
    assert run.status_code == 200, run.text
    body = run.json()
    assert D(body["summary"]["lifetime_local_tax"]) > 0
    assert body["rows"][0]["location_id"] == "us-id-mccall"


def test_schema_3_plan_still_loads_and_gets_the_open_entry() -> None:
    """A plan saved before timelines existed (schema 3) upgrades as before (empty timeline, no
    profile copies) and projects as one open McCall entry. Its `location` is the stub with no tax
    tables, so it pays no Idaho tax, but its rows now say where it is."""
    data = sample_scenario()
    for k in ("locations", "location_timeline", "mortgage", "home"):
        data.pop(k)
    old = Scenario.model_validate(upgrade_scenario(data, 3))
    r = project(old, RULES)
    assert old.location_timeline == ()
    assert all(x.location_id == "us-id-mccall" for x in r.rows)
