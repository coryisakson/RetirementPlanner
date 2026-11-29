"""API: sample scenario, run, validation errors (422 with field paths) and blocked rules (409)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    return TestClient(create_app(static_dir=tmp_path))


def _sample(client: TestClient) -> dict[str, Any]:
    r = client.get("/api/projection/sample")
    assert r.status_code == 200
    data: dict[str, Any] = r.json()
    return data


def test_sample_is_a_mfj_couple_with_401k_roth_and_brokerage(client: TestClient) -> None:
    s = _sample(client)
    assert s["filing_status"] == "mfj" and s["spouse"] is not None
    assert s["taxpayer"]["wages"] != "0.00" and s["spouse"]["wages"] == "0.00"
    kinds = {a["account"]["kind"] for a in s["accounts"]}
    assert {"employer_plan", "roth_ira", "taxable"} <= kinds


def test_run_sample_returns_year_table(client: TestClient) -> None:
    r = client.post("/api/projection/run", json=_sample(client))
    assert r.status_code == 200, r.text
    body = r.json()
    rows = body["rows"]
    assert (body["start_year"], body["end_year"], len(rows)) == (2026, 2065, 40)
    first = rows[0]
    for key in (
        "ages",
        "income",
        "withdrawals",
        "rmd_required",
        "taxable_income",
        "federal_tax",
        "effective_rate",
        "marginal_rate",
        "penalties",
        "end_balances",
        "shortfall_flag",
        "trace",
        "deflator",
    ):
        assert key in first
    assert first["rules_status"] == "verified" and rows[1]["rules_status"] == "projected"
    assert first["trace"][0]["step"] == "rules"
    assert body["summary"]["first_rmd_year"] == 2043


def test_validation_error_names_the_field(client: TestClient) -> None:
    s = _sample(client)
    s["filing_status"] = "joint"
    s["accounts"][1]["asset_mix"] = {"stocks": "0.5"}  # does not sum to 1
    r = client.post("/api/projection/run", json=s)
    assert r.status_code == 422
    locs = [tuple(e["loc"]) for e in r.json()["detail"]]
    assert ("body", "filing_status") in locs
    assert any(loc[:3] == ("body", "accounts", 1) for loc in locs)  # the model-level check


def test_missing_required_field(client: TestClient) -> None:
    s = _sample(client)
    del s["spending"]
    r = client.post("/api/projection/run", json=s)
    assert r.status_code == 422
    assert ["body", "spending"] in [e["loc"] for e in r.json()["detail"]]


def test_engine_value_error_is_422(client: TestClient) -> None:
    s = _sample(client)
    s["start_year"] = 2020  # before the first verified rules year
    s["end_year"] = 2030
    r = client.post("/api/projection/run", json=s)
    assert r.status_code == 422
    assert "first verified year is 2026" in r.json()["detail"][0]["msg"]


def test_blocked_rule_is_409_naming_the_null_value(client: TestClient) -> None:
    s = _sample(client)
    s["taxpayer"]["birth_date"] = "1959-05-05"  # RMD applicable age for 1959 is null
    r = client.post("/api/projection/run", json=s)
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert [b["path"] for b in detail["blocked"]] == [
        "rmd.applicable_age_by_birth_date[3].applicable_age"
    ]
    assert "TODO(verify)" in detail["blocked"][0]["todo"]
    assert "Run blocked" in detail["message"]


def test_get_on_run_is_not_the_spa(client: TestClient) -> None:
    assert client.get("/api/projection/run").status_code in (404, 405)
