"""K4: sale and rental lines in the results (API response, income lines, notes). Synthetic only."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.sample import seed_locations
from test_property_sale import _run, _scenario

D = Decimal


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _post(client: TestClient, data: dict[str, Any]) -> dict[str, Any]:
    r = client.post("/api/projection/run", json=copy.deepcopy(data))
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


def _rented_then_sold() -> dict[str, Any]:
    return _scenario(
        prop={
            "value": "400000",
            "rented": True,
            "monthly_rent": "5000",
            "growth": "0.1",
            "purchase_basis": "400000",
            "sold_year": 2028,
        }
    )


def test_api_rows_carry_rental_income_recapture_and_trace() -> None:
    res = _run(_rented_then_sold())
    first, sale = res.rows[0], res.rows[2]
    # 60,000 x 0.95 = 57,000 less 1,880 property tax and 11,636.36 depreciation
    assert first.income.rental_income == D("43483.64")
    assert first.income.depreciation_recapture == 0
    assert sale.income.rental_income == 0
    # depreciation 0.8 x 400,000 / 27.5 = 11,636.36 a year, two years taken before the sale
    assert sale.income.depreciation_recapture == D("23272.72")
    assert [t.step for t in first.trace if t.step.startswith("rental")] == [
        "rental:lot",
        "rental_passive",
    ]
    assert any(t.step == "property_sale:lot" for t in sale.trace)


def test_api_response_exposes_the_new_income_lines(client: TestClient) -> None:
    body = _post(client, _rented_then_sold())
    inc = body["rows"][0]["income"]
    assert D(inc["rental_income"]) > 0 and D(inc["depreciation_recapture"]) == 0
    assert D(body["rows"][2]["income"]["depreciation_recapture"]) == D("23272.72")
    steps = [t["step"] for t in body["rows"][2]["trace"]]
    assert "property_sale:lot" in steps and "rental:lot" not in steps


def test_foreign_property_sale_and_rental_say_foreign_tax_is_not_modelled() -> None:
    data = _rented_then_sold()
    stuttgart = next(loc for loc in seed_locations() if loc["id"] == "de-stuttgart")
    data["locations"].append(stuttgart)
    data["properties"][0]["location_id"] = "de-stuttgart"
    res = _run(data)
    rental = next(t for t in res.rows[0].trace if t.step == "rental:lot")
    sale = next(t for t in res.rows[2].trace if t.step == "property_sale:lot")
    assert "foreign tax on this rental is not modelled" in rental.description
    assert "foreign tax on the gain is not modelled" in sale.description


def test_no_sale_or_rental_means_no_new_trace_or_income() -> None:
    res = _run(_scenario(prop={"rented": True}))
    for row in res.rows:
        assert row.income.rental_income == 0 and row.income.depreciation_recapture == 0
        assert not [t for t in row.trace if t.step.startswith(("rental", "property_sale"))]


def test_sale_and_rental_settings_round_trip_through_a_saved_version(client: TestClient) -> None:
    data = _rented_then_sold()
    data["properties"][0].update(
        selling_cost_pct="0.07", sale_proceeds_to="cash", vacancy_pct="0.1", rent_growth="0.02"
    )
    r = client.post("/api/plans", json={"name": "Sale", "scenario": data})
    assert r.status_code == 201, r.text
    v = client.get(f"/api/plans/{r.json()['id']}/versions/1").json()
    assert v["schema_version"] >= 19
    (prop,) = v["scenario"]["properties"]
    assert prop["selling_cost_pct"] == "0.07" and prop["sale_proceeds_to"] == "cash"
    assert prop["monthly_rent"] == "5000" and prop["vacancy_pct"] == "0.1"
    assert prop["rent_growth"] == "0.02" and prop["depreciate"] is True


def test_api_rejects_a_sale_year_without_an_account_to_receive_it(client: TestClient) -> None:
    data = _rented_then_sold()
    data["accounts"] = []
    r = client.post("/api/projection/run", json=data)
    assert r.status_code == 422
    assert "not a taxable or cash account" in " ".join(e["msg"] for e in r.json()["detail"])
