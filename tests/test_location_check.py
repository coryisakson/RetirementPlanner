"""L3: check and repair a pasted AI reply. SYNTHETIC replies only (a made-up town); nothing is
written to the database."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.location_check import check_reply
from planner_api.main import create_app

AI = "Provided by AI chat (unverified): Springfield Revenue Dept tax rates page"
TODAY = date(2026, 12, 8)


def leaf(value: Any, **extra: Any) -> dict[str, Any]:
    return {"value": value, "source": AI, "verified": False, **extra}


def reply(**over: Any) -> dict[str, Any]:
    """A clean synthetic profile for a made-up US town with a flat 4% local tax."""
    income = {
        t: {"method": "schedule", "credit": "none"}
        for t in (
            "wages",
            "pensions",
            "pretax_distributions",
            "roth_distributions",
            "roth_conversions",
            "social_security",
            "interest_dividends",
            "capital_gains",
        )
    }
    base: dict[str, Any] = {
        "id": "us-zz-springfield",
        "name": "Springfield (synthetic)",
        "country": "US",
        "region": "ZZ",
        "currency": "USD",
        "us_resident": True,
        "fpl_area": "contiguous_48_and_dc",
        "medicaid_expansion": leaf(True),
        "local_tax": {
            "base": "federal_taxable_income",
            "tables": [
                {
                    "tax_year": 2026,
                    "schedule": leaf({"kind": "brackets", "brackets": [{"over": 0, "rate": 0.04}]}),
                }
            ],
            "income": income,
        },
        "asset_taxes": {"home_property_rate": leaf(0.011, estimate=True)},
        "health": {"kind": "us_cliffs"},
        "notes": "Unresolved: inheritance tax.",
    }
    base.update(over)
    return base


def text_of(data: dict[str, Any]) -> str:
    return json.dumps(data, indent=2)


def paths(items: list[Any]) -> list[str]:
    return [i.path for i in items]


def test_clean_reply_is_ok_and_lists_unknowns() -> None:
    r = check_reply(text_of(reply()), set(), TODAY)
    assert r.ok and r.errors == []
    assert r.profile is not None and r.profile["id"] == "us-zz-springfield"
    # The only repair is the dates: false -> the date entered, still unverified.
    assert paths(r.repairs) == ["(all values)"]
    assert "2026-12-08" in r.repairs[0].message
    assert r.profile["medicaid_expansion"]["source"].startswith("Provided by AI chat (unverified)")
    kinds = {u.path: u.kind for u in r.unresolved}
    assert kinds == {"asset_taxes.home_property_rate": "estimate"}
    assert r.unresolved[0].label == "Home property tax rate"


def test_fenced_reply_with_prose_and_braces() -> None:
    body = (
        "Sure! Here is {your} profile:\n```json\n" + text_of(reply()) + "\n```\nHope it helps {}."
    )
    r = check_reply(body, set(), TODAY)
    assert r.ok and r.profile is not None and r.profile["name"] == "Springfield (synthetic)"


def test_forged_verified_true_is_reset_and_listed() -> None:
    data = reply(medicaid_expansion={"value": True, "source": AI, "verified": True})
    r = check_reply(text_of(data), set(), TODAY)
    assert r.ok and r.profile is not None
    assert r.profile["medicaid_expansion"]["verified"] == "2026-12-08"
    assert any(x.path == "medicaid_expansion" and "verified: true" in x.message for x in r.repairs)


def test_official_url_and_missing_source_are_marked_unverified() -> None:
    data = reply(
        medicaid_expansion={"value": False, "source": "https://example.gov/medicaid"},
        asset_taxes={"home_property_rate": {"value": 0.01}},
    )
    r = check_reply(text_of(data), set(), TODAY)
    assert r.ok and r.profile is not None
    assert r.profile["medicaid_expansion"]["source"] == (
        "Provided by AI chat (unverified): https://example.gov/medicaid"
    )
    assert r.profile["asset_taxes"]["home_property_rate"]["source"] == (
        "Provided by AI chat (unverified): source not given"
    )
    assert {"medicaid_expansion", "asset_taxes.home_property_rate"} <= set(paths(r.repairs))


def test_missing_medicaid_becomes_null_leaf() -> None:
    data = reply()
    del data["medicaid_expansion"]
    r = check_reply(text_of(data), set(), TODAY)
    assert r.ok and r.profile is not None
    assert r.profile["medicaid_expansion"]["value"] is None
    assert "medicaid_expansion" in paths(r.repairs)
    assert [u.path for u in r.unresolved] == [
        "medicaid_expansion",
        "asset_taxes.home_property_rate",
    ]
    assert r.unresolved[0].kind == "unknown" and "blocks only the runs" in r.unresolved[0].affects


def test_bad_number_replaced_by_null_leaf() -> None:
    data = reply(asset_taxes={"home_property_rate": leaf(5)})  # 500%: a rate above 1
    r = check_reply(text_of(data), set(), TODAY)
    assert r.ok and r.profile is not None
    assert r.profile["asset_taxes"]["home_property_rate"]["value"] is None
    replaced = [x for x in r.repairs if x.path == "asset_taxes.home_property_rate"]
    assert replaced and "replaced with unknown" in replaced[0].message
    assert "asset_taxes.home_property_rate" in paths(r.unresolved)


def test_bare_number_where_a_leaf_belongs() -> None:
    r = check_reply(text_of(reply(asset_taxes={"home_property_rate": 0.011})), set(), TODAY)
    assert r.ok and r.profile is not None
    leaf_ = r.profile["asset_taxes"]["home_property_rate"]
    assert leaf_["value"] is None and "0.011" in leaf_["todo"]


def test_extra_key_dropped_and_listed() -> None:
    data = reply(population=1234)
    data["health"]["monthly_cost"] = 500
    r = check_reply(text_of(data), set(), TODAY)
    assert r.ok and r.profile is not None
    assert "population" not in r.profile and "monthly_cost" not in r.profile["health"]
    assert {"population", "health.monthly_cost"} <= set(paths(r.repairs))


def test_duplicate_id_gets_suffix_and_slug_cleanup() -> None:
    r = check_reply(text_of(reply()), {"us-zz-springfield", "us-zz-springfield-2"}, TODAY)
    assert r.ok and r.profile is not None and r.profile["id"] == "us-zz-springfield-3"
    messy = check_reply(
        text_of(reply(id="US ZZ / Spring Field!", country="us", currency="usd")), set()
    )
    assert messy.ok and messy.profile is not None
    assert messy.profile["id"] == "us-zz-spring-field"
    assert messy.profile["country"] == "US" and messy.profile["currency"] == "USD"
    assert {"id", "country", "currency"} <= set(paths(messy.repairs))


def test_unreadable_block_is_dropped_to_its_safe_default() -> None:
    data = reply()
    del data["local_tax"]["income"]["wages"]  # a local tax must treat every income type
    r = check_reply(text_of(data), set(), TODAY)
    assert r.ok and r.profile is not None and r.profile["local_tax"] is None
    assert "local_tax" in paths(r.repairs)


def test_still_invalid_after_repair_is_an_error_with_a_path() -> None:
    r = check_reply(text_of(reply(fpl_area="Mars")), set(), TODAY)
    assert not r.ok and r.profile is not None
    assert [e.path for e in r.errors] == ["fpl_area"]


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("I could not find that place, sorry.", "No JSON object found"),
        ("", "No JSON object found"),
        ('```json\n{"id": "us-zz-x", "name": "Cut off", "local_tax": {"base": ', "cut off"),
        ("{'id': 'single quotes'}", "could not be read"),
    ],
)
def test_garbage_and_truncated_text_never_raise(text: str, message: str) -> None:
    r = check_reply(text, set(), TODAY)
    assert not r.ok and r.profile is None
    assert message in r.errors[0].message


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def test_endpoint_writes_nothing_and_knows_seed_and_saved_ids(client: TestClient) -> None:
    before = client.get("/api/locations").json()
    r = client.post("/api/locations/check", json={"text": text_of(reply(id="us-id-mccall"))})
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] and body["profile"]["id"] == "us-id-mccall-2"
    assert client.get("/api/locations").json() == before

    created = client.post("/api/locations", json=body["profile"])
    assert created.status_code == 201
    again = client.post("/api/locations/check", json={"text": text_of(reply(id="us-id-mccall-2"))})
    assert again.json()["profile"]["id"] == "us-id-mccall-2-2"

    garbage = client.post("/api/locations/check", json={"text": "not json at all"})
    assert garbage.status_code == 200 and garbage.json()["ok"] is False
