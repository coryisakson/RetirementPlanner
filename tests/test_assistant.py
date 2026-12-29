"""Command layer for chat: add_account, update_account, set_parameter, undo, get_summary,
get_inputs. Synthetic plans only (the app's sample). Each write is checked against the same edit
made through the UI's draft route, and answers with changes, revision and headline deltas."""

from __future__ import annotations

import copy
import json
import re
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api.assistant import Assistant, Conflict, Invalid, NotFound
from planner_api.assistant import fields as F
from planner_api.main import create_app
from planner_api.sample import sample_scenario


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


def _plan(client: TestClient, name: str = "Chat") -> int:
    r = client.post("/api/plans", json={"name": name, "scenario": sample_scenario()})
    assert r.status_code == 201, r.text
    return int(r.json()["id"])


def _assistant(client: TestClient) -> Assistant:
    return client.app.state.assistant  # type: ignore[no-any-return,attr-defined]


def _draft(client: TestClient, pid: int) -> dict[str, Any] | None:
    d = client.get(f"/api/plans/{pid}").json()["draft"]
    return None if d is None else d["scenario"]  # type: ignore[no-any-return]


def _canon(x: Any) -> str:
    return json.dumps(x, sort_keys=True)


# --- allowlist and parsing ----------------------------------------------------------------------


def test_every_allowed_path_is_a_scenario_field() -> None:
    assert len(F.ALLOWED) == 21
    assert all(F.resolves(p) for p in F.ALLOWED)
    assert not F.resolves("spending.nonsense")
    assert not F.resolves("taxpayer.social_security.pia_monthly.x")


def test_kind_labels_match_labels_ts() -> None:
    ts = Path(__file__).resolve().parents[1] / "web" / "src" / "labels.ts"
    if not ts.exists():
        pytest.skip("web sources are not in this checkout")
    block = re.search(r"KIND_LABELS[^{]*\{(.*?)\n\};", ts.read_text(), re.S)
    assert block is not None
    found = dict(re.findall(r'^\s*(\w+):\s*"([^"]*)"', block.group(1), re.M))
    assert found == F.KIND_LABELS


@pytest.mark.parametrize(
    ("raw", "money"),
    [("$40,000", "40000.00"), (40000, "40000.00"), ("1234.567", "1234.57"), ("0", "0.00")],
)
def test_money_parses(raw: Any, money: str) -> None:
    assert str(F.parse_money(raw)) == money


@pytest.mark.parametrize("raw", ["abc", "", None, True, "NaN", "inf"])
def test_bad_money_is_refused(raw: Any) -> None:
    with pytest.raises(F.BadValue):
        F.parse_money(raw)


@pytest.mark.parametrize(
    ("raw", "fraction"), [(5, "0.05"), ("5%", "0.05"), ("0.5", "0.005"), (8.25, "0.0825"), (0, "0")]
)
def test_rates_are_percent(raw: Any, fraction: str) -> None:
    assert format(F.parse_rate(raw), "f") == fraction


def test_relative_dates_shift_by_calendar_months() -> None:
    assert F.parse_date("+6 months", "2030-07-01") == date(2031, 1, 1)
    assert F.parse_date("+6 months", "2030-08-31") == date(2031, 2, 28)
    assert F.parse_date("-1 year", "2030-07-01") == date(2029, 7, 1)
    assert F.parse_date("2031-02-03", None) == date(2031, 2, 3)
    with pytest.raises(F.BadValue):
        F.parse_date("+6 months", None)
    with pytest.raises(F.BadValue):
        F.parse_date("next spring", "2030-07-01")


# --- add_account --------------------------------------------------------------------------------


def test_add_roth_ira_reads_back_and_shows_in_the_draft(client: TestClient) -> None:
    pid = _plan(client)
    seen: list[dict[str, Any]] = []
    bus = client.app.state.events  # type: ignore[attr-defined]
    orig = bus.publish
    bus.publish = lambda t, d: seen.append({"type": t, **d}) or orig(t, d)

    out = _assistant(client).add_account(None, kind="roth_ira", balance="$40,000", name="Roth IRA")
    assert out["plan_id"] == pid and out["rev"] == 1
    assert out["summary"] == "added a Roth IRA, $40,000"
    (c,) = out["changes"]
    assert (c["field"], c["before"], c["after"]) == (
        "New account: Roth IRA",
        "not in plan",
        "Roth IRA, $40,000",
    )
    assert any("first contribution" in n for n in out["notes"])
    assert set(out["deltas"]) == {
        "net_to_heirs",
        "ending_balance",
        "lifetime_federal_tax",
        "first_shortfall_year",
    }
    ending = out["deltas"]["ending_balance"]
    assert float(ending["after"]) > float(ending["before"])
    assert float(ending["change"]) == pytest.approx(
        float(ending["after"]) - float(ending["before"])
    )

    accounts = _draft(client, pid)["accounts"]  # type: ignore[index]
    new = accounts[-1]["account"]
    assert (
        new["kind"] == "roth_ira" and new["id"] == "roth-ira" and new["contributions"] == "40000.00"
    )
    assert accounts[-1]["asset_mix"] == {"stocks": "0.60", "bonds": "0.40"}
    log = client.get(f"/api/plans/{pid}/changes").json()
    assert log[0]["source"] == "chat" and log[0]["summary"] == out["summary"]
    (event,) = [e for e in seen if e["type"] == "draft.changed"]
    assert event["source"] == "chat" and event["rev"] == 1 and event["deltas"] == out["deltas"]
    assert event["paths"] == ["accounts[roth-ira]"]


def test_undo_removes_the_account_cleanly(client: TestClient) -> None:
    pid = _plan(client)
    a = _assistant(client)
    a.add_account(pid, kind="roth_ira", balance=40000)
    out = a.undo(pid)
    assert out["rev"] == 2 and out["summary"].startswith("Undid: added a Roth IRA")
    d = client.get(f"/api/plans/{pid}").json()
    assert d["draft"] is None and d["has_draft"] is False  # back to the saved version exactly
    assert float(out["deltas"]["ending_balance"]["change"]) < 0
    redo = a.undo(pid)
    assert redo["rev"] == 3
    assert _draft(client, pid)["accounts"][-1]["account"]["id"] == "roth-ira"  # type: ignore[index]


def test_bare_contribution_is_per_year_and_says_so(client: TestClient) -> None:
    pid = _plan(client)
    out = _assistant(client).add_account(
        pid, kind="traditional_ira", name="Spare IRA", balance=10000, contribution_per_year=100
    )
    assert (
        out["summary"]
        == 'added a Traditional IRA named "Spare IRA", $10,000, contributing $100 per year'
    )
    assert out["changes"][1]["after"] == "$100 per year"
    assert any("per year" in n for n in out["notes"])
    item = _draft(client, pid)["accounts"][-1]  # type: ignore[index]
    assert item["contributions"] == {"amount": "100.00"}


def test_ids_stay_unique_and_kinds_are_checked(client: TestClient) -> None:
    pid = _plan(client)
    a = _assistant(client)
    a.add_account(pid, kind="cash", balance=1, name="Savings")
    out = a.add_account(pid, kind="cash", balance=2, name="Savings")
    assert _draft(client, pid)["accounts"][-1]["account"]["id"] == "savings-2"  # type: ignore[index]
    assert out["changes"][0]["path"] == "accounts[savings-2]"
    with pytest.raises(Invalid, match="kind is one of"):
        a.add_account(pid, kind="crypto", balance=1)
    with pytest.raises(Invalid, match="negative"):
        a.add_account(pid, kind="cash", balance=-5)


def test_a_spouse_account_needs_a_spouse(client: TestClient) -> None:
    s = copy.deepcopy(sample_scenario())
    s["spouse"] = None
    s["filing_status"] = "single"
    s["accounts"] = [a for a in s["accounts"] if a["account"].get("owner") != "spouse"]
    s["health"]["coverage"] = [c for c in s["health"]["coverage"] if c["person"] != "spouse"]
    pid = int(client.post("/api/plans", json={"name": "Solo", "scenario": s}).json()["id"])
    with pytest.raises(Invalid, match="owner"):
        _assistant(client).add_account(pid, kind="cash", balance=5, owner="spouse")


def test_invalid_edit_is_refused_and_leaves_the_draft_alone(client: TestClient) -> None:
    pid = _plan(client)
    with pytest.raises(Invalid) as err:
        _assistant(client).add_account(pid, kind="taxable", balance=5, asset_mix={"stocks": 70})
    assert "100" in err.value.message
    assert _draft(client, pid) is None
    assert client.get(f"/api/plans/{pid}").json()["draft_rev"] == 0


# --- set_parameter ------------------------------------------------------------------------------


def test_set_parameter_equals_the_same_edit_through_the_draft_route(client: TestClient) -> None:
    a, b = _plan(client, "Chat"), _plan(client, "UI")
    out = _assistant(client).set_parameter(a, "spending.annual", "$99,000")
    assert out["changes"] == [
        {
            "field": "Yearly spending (today's $)",
            "path": "spending.annual",
            "before": "$105,000 per year",
            "after": "$99,000 per year",
        }
    ]
    stored = client.get(f"/api/plans/{b}/versions/1").json()["scenario"]
    stored["spending"]["annual"] = "99000.00"
    assert (
        client.put(
            f"/api/plans/{b}/draft", json={"scenario": stored, "base_version": 1}
        ).status_code
        == 200
    )
    assert _canon(_draft(client, a)) == _canon(_draft(client, b))
    assert float(out["deltas"]["lifetime_federal_tax"]["after"]) >= 0


def test_set_rate_and_retirement_shift(client: TestClient) -> None:
    pid = _plan(client)
    a = _assistant(client)
    out = a.set_parameter(pid, "assumptions.inflation", "3%")
    assert (out["changes"][0]["before"], out["changes"][0]["after"]) == ("2.5%", "3%")
    assert _draft(client, pid)["assumptions"]["inflation"] == "0.03"  # type: ignore[index]
    out = a.set_parameter(pid, "taxpayer.retirement_date", "+6 months")
    assert out["changes"][0]["field"] == "Alex's retirement date"
    assert (out["changes"][0]["before"], out["changes"][0]["after"]) == ("2030-07-01", "2031-01-01")
    assert out["rev"] == 2


def test_set_health_inflation_and_clear_it(client: TestClient) -> None:
    pid = _plan(client)
    a = _assistant(client)
    out = a.set_parameter(pid, "assumptions.health_inflation", "5%")
    assert out["changes"][0]["field"] == "Health cost inflation rate"
    assert (out["changes"][0]["before"], out["changes"][0]["after"]) == ("not set", "5%")
    assert _draft(client, pid)["assumptions"]["health_inflation"] == "0.05"  # type: ignore[index]
    out = a.set_parameter(pid, "assumptions.health_inflation", "")
    assert (out["changes"][0]["before"], out["changes"][0]["after"]) == ("5%", "not set")
    # Cleared back to the saved version's value: no draft is left (UX I-S0, I9).
    assert _draft(client, pid) is None
    with pytest.raises(Invalid, match="percentage"):
        a.set_parameter(pid, "assumptions.inflation", "")  # not nullable


def test_set_parameter_refuses_unlisted_paths_and_bad_values(client: TestClient) -> None:
    pid = _plan(client)
    a = _assistant(client)
    with pytest.raises(Invalid, match="cannot be set from chat"):
        a.set_parameter(pid, "estate.heirs", [])
    with pytest.raises(Invalid, match="dollar amount"):
        a.set_parameter(pid, "spending.annual", "lots")
    with pytest.raises(Invalid, match="invalid"):
        a.set_parameter(pid, "taxpayer.life_expectancy", 300)
    with pytest.raises(Invalid, match="nothing to set"):
        s = copy.deepcopy(sample_scenario())
        s["taxpayer"]["social_security"] = None
        other = int(client.post("/api/plans", json={"name": "NoSS", "scenario": s}).json()["id"])
        a.set_parameter(other, "taxpayer.social_security.claim_age_years", 68)
    assert _draft(client, pid) is None


def test_a_stale_snapshot_is_a_conflict_not_an_overwrite(client: TestClient) -> None:
    pid = _plan(client)
    a = _assistant(client)
    snap = a.snapshot(pid)
    a.set_parameter(pid, "spending.annual", 90000)
    with pytest.raises(Conflict):
        a._commit(snap, snap.scenario, ops=[], summary="x", deltas=None)


# --- update_account -----------------------------------------------------------------------------


def test_update_account_balance_and_contribution(client: TestClient) -> None:
    pid = _plan(client)
    a = _assistant(client)
    out = a.update_account(pid, "brokerage", balance="$400,000", cost_basis=300000)
    assert [(c["field"], c["before"], c["after"]) for c in out["changes"]] == [
        ("Joint brokerage: balance", "$380,000", "$400,000"),
        ("Joint brokerage: cost basis", "$240,000", "$300,000"),
    ]
    # That 401(k) does not take after-tax money: the engine's own rule is the answer, and nothing
    # is written.
    rev = client.get(f"/api/plans/{pid}").json()["draft_rev"]
    with pytest.raises(Invalid, match="does not allow after-tax"):
        a.update_account(pid, "alex-401k", after_tax_contribution_per_year=100)
    assert client.get(f"/api/plans/{pid}").json()["draft_rev"] == rev
    out = a.update_account(pid, "alex-401k", employer_contribution_per_year=8000)
    assert out["changes"][0]["after"] == "$8,000 per year"


def test_update_account_names_unknown_accounts_and_fields(client: TestClient) -> None:
    pid = _plan(client)
    a = _assistant(client)
    with pytest.raises(NotFound, match="alex-401k"):
        a.update_account(pid, "nope", balance=1)
    with pytest.raises(Invalid, match="cannot update: color"):
        a.update_account(pid, "cash", color="red")
    with pytest.raises(Invalid, match="cost_basis applies"):
        a.update_account(pid, "cash", cost_basis=1)


# --- reading ------------------------------------------------------------------------------------


def test_summary_and_inputs(client: TestClient) -> None:
    pid = _plan(client)
    a = _assistant(client)
    s = a.get_summary()
    assert s["plan"] == {"id": pid, "name": "Chat", "draft_rev": 0, "unsaved_changes": False}
    assert s["plans"] == [{"id": pid, "name": "Chat"}]
    assert {x["id"] for x in s["accounts"]} >= {"alex-401k", "sam-roth", "brokerage", "cash"}
    assert s["people"][0]["name"] == "Alex" and s["headline"]["net_to_heirs"] is not None
    assert a.get_inputs(pid)["sections"][0] == "accounts"
    assert a.get_inputs(pid, "spending")["annual"] == "105000.00"
    assert a.get_inputs(pid, "accounts.sam-roth")["account"]["kind"] == "roth_ira"
    with pytest.raises(NotFound, match="Available"):
        a.get_inputs(pid, "spending.nope")
    with pytest.raises(NotFound):
        a.get_summary(999)
    a.set_parameter(pid, "spending.annual", 90000)
    assert a.get_summary()["plan"]["unsaved_changes"] is True
    assert a.get_inputs(pid, "spending")["annual"] == "90000.00"


def test_no_plans_is_a_clear_error(client: TestClient) -> None:
    with pytest.raises(NotFound, match="no plans"):
        _assistant(client).get_summary()
