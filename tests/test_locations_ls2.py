"""L-S2 (locations-ui.md): plain labels wherever places appear. The API gives every unverified,
disputed, repair, unresolved and error item a `label` with no dots or brackets; the browser's copy
of the label table (web/src/placeLabels.ts) matches the engine's. No results change: the sample
still projects byte-identically (tests/test_locations_ls1.py pins its hash)."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from planner_api.location_check import check_reply
from planner_api.main import create_app
from planner_engine.locations.labels import _TABLE, value_label

ROOT = Path(__file__).resolve().parents[1]
CODE = re.compile(r"[a-z_]+(\.[a-z_]+|\[\d+\])+")


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


@pytest.mark.parametrize(
    ("path", "label"),
    [
        ("medicaid_expansion", "Medicaid expansion status"),
        ("local_tax.surcharges[0].rate", "Income tax surcharge rate (1)"),
        ("inheritance.exemptions[6].exemption", "Inheritance allowance (7)"),
        ("local_tax.income.capital_gains.share", "Share of capital gains taxed"),
        ("location:de-stuttgart.inheritance.bands", "Inheritance tax bands"),
        ("local_tax.something_new[2].odd_value", "Odd value"),
        ("(profile)", "The place"),
    ],
)
def test_value_label(path: str, label: str) -> None:
    assert value_label(path) == label


def test_web_table_matches_engine_table() -> None:
    ts = (ROOT / "web/src/placeLabels.ts").read_text()
    web = re.findall(r'\[/(.+?)/, "(.+?)"\],', ts)
    assert [(p.replace("\\/", "/"), t) for p, t in web] == list(_TABLE)


def test_library_items_carry_plain_labels(client: TestClient) -> None:
    entries = client.get("/api/locations").json()
    items = [i for e in entries for i in e["unverified"] + e["disputed"]]
    assert items, "the seeds have unverified and disputed values"
    for i in items:
        assert i["label"] == value_label(i["path"])
        assert not CODE.search(i["label"])
    sul = next(e for e in entries if e["profile"]["id"] == "it-sulmona")
    assert [d["label"] for d in sul["disputed"]] == [
        "Income tax surcharge rate (1)",
        "Income tax surcharge rate (2)",
    ]


def test_check_report_messages_have_no_paths() -> None:
    reply = {
        "id": "Springfield",
        "name": "Springfield (synthetic)",
        "country": "us",
        "currency": "USD",
        "us_resident": True,
        "fpl_area": "contiguous_48_and_dc",
        "asset_taxes": {
            "home_property_rate": {"value": 0.01, "source": "https://example.gov/x"},
            "financial_assets_rate": 0.002,
        },
        "health": {"kind": "us_cliffs"},
        "bogus_field": 1,
    }
    r = check_reply(json.dumps(reply), set(), date(2026, 12, 8))
    assert r.repairs
    for x in [*r.repairs, *r.unresolved]:
        assert x.label and not CODE.search(x.label)
    for x in r.repairs:
        assert x.message.startswith(x.label), x.message
        assert not CODE.search(x.message), x.message
    bad = check_reply("no json here", set())
    assert bad.errors[0].label == "The reply"
