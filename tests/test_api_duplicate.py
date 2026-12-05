"""Duplicating a plan: create-with-note, lineage (`copied_from`), copy integrity of fields the UI
does not show yet, and no side effects on the source plan's versions or draft."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.sample import sample_scenario


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


LABEL = "Kids' Roth IRAs (4 × IRA limit)"  # noqa: RUF001 -- plan 8's real label


def _plan(scenario: dict[str, Any]) -> dict[str, Any]:
    plans: list[dict[str, Any]] = scenario["accounts"]
    return next(p for p in plans if p["account"]["id"] == "alex-401k")


def _hidden_field_scenario() -> dict[str, Any]:
    """The sample plus the fields the UI shows only partly: plan features, after-tax
    contributions and basis, and labelled one-off spending."""
    s = copy.deepcopy(sample_scenario())
    s["name"] = "Source"
    acct = _plan(s)
    acct["contributions"]["after_tax"] = "12345.00"
    acct["account"]["after_tax_basis"] = "40000.00"
    acct["account"]["after_tax_earnings"] = "2500.00"
    acct["account"]["features"] = {
        "allows_after_tax": True,
        "allows_in_plan_roth_conversion": True,
        "allows_roth_employer_contributions": True,
    }
    s["spending"]["one_off"] = [
        {"year": 2027 + i, "amount": f"{30000 + 100 * i}.00", "label": LABEL} for i in range(3)
    ]
    return s


def _create(
    client: TestClient, name: str, scenario: dict[str, Any], **extra: Any
) -> dict[str, Any]:
    r = client.post("/api/plans", json={"name": name, "scenario": scenario, **extra})
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


def _version(client: TestClient, pid: int, n: int) -> dict[str, Any]:
    r = client.get(f"/api/plans/{pid}/versions/{n}")
    assert r.status_code == 200, r.text
    return r.json()  # type: ignore[no-any-return]


def test_create_with_note_makes_one_version_with_that_note(client: TestClient) -> None:
    plan = _create(client, "Noted", _hidden_field_scenario(), note="branched from baseline")
    assert [v["number"] for v in plan["versions"]] == [1]
    assert _version(client, plan["id"], 1)["note"] == "branched from baseline"
    assert plan["copied_from"] is None


def test_lineage_round_trip(client: TestClient) -> None:
    src = _create(client, "Source", _hidden_field_scenario())
    copy_ = _create(
        client,
        "Copy of Source",
        _hidden_field_scenario(),
        copied_from={"plan_id": src["id"], "version": 1},
    )
    assert copy_["copied_from"] == {"plan_id": src["id"], "version": 1, "name": "Source"}
    got = client.get(f"/api/plans/{copy_['id']}").json()
    assert got["copied_from"] == {"plan_id": src["id"], "version": 1, "name": "Source"}
    listed = {p["id"]: p for p in client.get("/api/plans").json()}
    assert listed[copy_["id"]]["copied_from"]["plan_id"] == src["id"]
    assert listed[src["id"]]["copied_from"] is None
    # Renaming the source shows its current name; deleting it keeps the record without a name.
    client.patch(f"/api/plans/{src['id']}", json={"name": "Renamed"})
    assert client.get(f"/api/plans/{copy_['id']}").json()["copied_from"]["name"] == "Renamed"
    assert client.delete(f"/api/plans/{src['id']}").status_code == 204
    assert client.get(f"/api/plans/{copy_['id']}").json()["copied_from"] == {
        "plan_id": src["id"],
        "version": 1,
        "name": None,
    }


def test_copied_from_rejects_bad_shape(client: TestClient) -> None:
    r = client.post(
        "/api/plans",
        json={
            "name": "x",
            "scenario": _hidden_field_scenario(),
            "copied_from": {"plan_id": 1, "version": 0},
        },
    )
    assert r.status_code == 422


def test_copy_keeps_hidden_fields_exactly(client: TestClient) -> None:
    src = _create(client, "Source", _hidden_field_scenario())
    original = _version(client, src["id"], 1)["scenario"]
    # What the UI does: send the raw JSON it fetched, with only `name` changed.
    sent = copy.deepcopy(original)
    sent["name"] = "Copy of Source"
    dup = _create(client, "Copy of Source", sent, copied_from={"plan_id": src["id"], "version": 1})
    assert [v["number"] for v in dup["versions"]] == [1]
    got = _version(client, dup["id"], 1)["scenario"]
    assert got["name"] == "Copy of Source"
    assert {k: v for k, v in got.items() if k != "name"} == {
        k: v for k, v in original.items() if k != "name"
    }
    acct = _plan(got)
    assert acct["contributions"]["after_tax"] == "12345.00"
    assert acct["account"]["after_tax_basis"] == "40000.00"
    assert acct["account"]["after_tax_earnings"] == "2500.00"
    assert acct["account"]["features"]["allows_roth_employer_contributions"] is True
    assert [o["label"] for o in got["spending"]["one_off"]] == [LABEL] * 3


def test_duplicating_leaves_source_versions_and_draft_alone(client: TestClient) -> None:
    src = _create(client, "Source", _hidden_field_scenario())
    pid = src["id"]
    v1 = _version(client, pid, 1)["scenario"]
    edited = copy.deepcopy(v1)
    edited["spending"]["one_off"][0]["label"] = "edited, unsaved"
    r = client.put(f"/api/plans/{pid}/draft", json={"scenario": edited, "base_version": 1})
    assert r.status_code == 200, r.text
    before = client.get(f"/api/plans/{pid}").json()

    sent = copy.deepcopy(v1)
    sent["name"] = "Copy of Source"
    _create(client, "Copy of Source", sent, copied_from={"plan_id": pid, "version": 1})

    after = client.get(f"/api/plans/{pid}").json()
    assert after == before
    assert after["draft"]["scenario"] == edited
    assert [v["number"] for v in after["versions"]] == [1]
    assert _version(client, pid, 1)["scenario"] == v1
