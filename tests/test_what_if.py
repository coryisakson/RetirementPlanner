"""`what_if`: the three questions the chat feature is built around, answered with deltas on
synthetic plans, and the rule that a what-if never writes the draft. The variants run on the
projection pool; four or more start worker processes, fewer run in this one."""

from __future__ import annotations

import copy
from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api import pool
from planner_api.assistant import Assistant, Invalid
from planner_api.main import create_app
from planner_api.sample import sample_scenario


def _scenario() -> dict[str, Any]:
    """The sample, with after-tax contributions allowed in Alex's 401(k) and a traditional IRA."""
    s = copy.deepcopy(sample_scenario())
    s["accounts"][0]["account"]["features"] = {"allows_after_tax": True}
    s["accounts"].append(
        {
            "account": {
                "kind": "traditional_ira",
                "id": "sam-ira",
                "name": "Sam IRA",
                "owner": "spouse",
                "balance": "150000.00",
            },
            "asset_mix": {"stocks": "0.60", "bonds": "0.40"},
        }
    )
    return s


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


@pytest.fixture
def plan(client: TestClient) -> int:
    r = client.post("/api/plans", json={"name": "What if", "scenario": _scenario()})
    assert r.status_code == 201, r.text
    return int(r.json()["id"])


def _a(client: TestClient) -> Assistant:
    return client.app.state.assistant  # type: ignore[no-any-return,attr-defined]


def _untouched(client: TestClient, pid: int) -> None:
    d = client.get(f"/api/plans/{pid}").json()
    assert d["draft"] is None and d["draft_rev"] == 0
    assert client.get(f"/api/plans/{pid}/changes").json() == []


def _money(x: str | None) -> Decimal:
    assert x is not None
    return Decimal(x)


def test_100_more_a_year_after_tax_for_two_years(client: TestClient, plan: int) -> None:
    out = _a(client).what_if(
        plan,
        changes=[
            {
                "op": "update_account",
                "account_id": "alex-401k",
                "extra_contribution": {"per_year": 100, "years": 2, "type": "after_tax"},
            }
        ],
    )
    (v,) = out["variants"]
    assert v["reading"] == (
        "updated Alex 401(k): extra after-tax none to $100 per year, 2026 to 2027"
    )
    assert any("per year" in n for n in v["notes"])
    d = v["delta"]
    assert set(d) == {
        "net_to_heirs",
        "ending_balance",
        "lifetime_federal_tax",
        "first_shortfall_year",
    }
    assert _money(d["ending_balance"]["change"]) > 0  # the extra money stays in the plan
    assert d["first_shortfall_year"]["before"] == d["first_shortfall_year"]["after"]
    assert out["draft_unchanged"] is True and out["rev"] == 0
    assert out["view"]["subject"] == "account" and out["view"]["tab"] == "projection"
    _untouched(client, plan)


def test_retire_six_months_later(client: TestClient, plan: int) -> None:
    out = _a(client).what_if(
        None,
        changes=[{"op": "set_parameter", "path": "taxpayer.retirement_date", "value": "+6 months"}],
    )
    (v,) = out["variants"]
    assert v["changes"][0]["before"] == "2030-07-01" and v["changes"][0]["after"] == "2031-01-01"
    assert v["reading"] == "set Alex's retirement date to 2031-01-01"
    assert _money(v["delta"]["lifetime_federal_tax"]["change"]) > 0  # six more months of wages
    assert _money(v["delta"]["ending_balance"]["change"]) > 0
    assert out["view"]["subject"] == "retirement"
    _untouched(client, plan)


def test_five_vs_eight_percent_on_the_traditional_ira(client: TestClient, plan: int) -> None:
    def fixed(pct: int) -> list[dict[str, Any]]:
        return [{"op": "update_account", "account_id": "sam-ira", "fixed_return": pct}]

    out = _a(client).what_if(
        plan,
        variants=[
            {"label": "5%", "changes": fixed(5)},
            {"label": "8%", "changes": fixed(8)},
        ],
    )
    five, eight = out["variants"]
    assert five["reading"] == "updated Sam IRA: return the asset mix to 5% a year"
    end5, end8 = (
        _money(five["headline"]["ending_balance"]),
        _money(eight["headline"]["ending_balance"]),
    )
    assert end8 > end5
    assert "delta_vs_first_variant" not in five
    assert _money(eight["delta_vs_first_variant"]["ending_balance"]["change"]) == end8 - end5
    assert out["view"]["subject"] == "returns" and out["view"]["account_ids"] == ["sam-ira"]
    # The base is the plan as it is: its own mix-based return sits between 5% and 8% or near it.
    base_end = _money(out["base"]["headline"]["ending_balance"])
    assert end5 < base_end or end8 > base_end
    _untouched(client, plan)


def test_a_bad_variant_does_not_sink_the_others(client: TestClient) -> None:
    # This plan's 401(k) does not take after-tax money (the sample as it is).
    body = {"name": "Plain", "scenario": sample_scenario()}
    plan = int(client.post("/api/plans", json=body).json()["id"])
    out = _a(client).what_if(
        plan,
        variants=[
            {
                "label": "ok",
                "changes": [{"op": "set_parameter", "path": "spending.annual", "value": 90000}],
            },
            {
                "label": "no such account",
                "changes": [{"op": "update_account", "account_id": "zzz", "balance": 1}],
            },
            {
                "label": "not allowed",
                "changes": [{"op": "set_parameter", "path": "estate", "value": 1}],
            },
            {
                "label": "engine refuses",
                "changes": [
                    {
                        "op": "update_account",
                        "account_id": "alex-401k",
                        "after_tax_contribution_per_year": 5,
                    }
                ],
            },
        ],
    )
    ok, missing, banned, refused = out["variants"]
    assert "headline" in ok and "error" not in ok
    assert "alex-401k" in missing["error"]
    assert "cannot be set from chat" in banned["error"]
    assert "does not allow after-tax" in refused["error"]
    _untouched(client, plan)


def test_a_single_bad_change_is_an_error_not_an_empty_answer(client: TestClient, plan: int) -> None:
    with pytest.raises(Invalid, match="dollar amount"):
        _a(client).what_if(
            plan, changes=[{"op": "set_parameter", "path": "spending.annual", "value": "lots"}]
        )


@pytest.mark.parametrize(
    "kwargs",
    [
        {},
        {
            "changes": [{"op": "set_parameter", "path": "spending.annual", "value": 1}],
            "variants": [],
        },
        {"changes": []},
        {"changes": [{"op": "frobnicate"}]},
        {
            "variants": [
                {"label": "a", "changes": [{"op": "x"}]},
                {"label": "a", "changes": [{"op": "x"}]},
            ]
        },
        {"variants": [{"label": str(i), "changes": [{"op": "x"}]} for i in range(9)]},
    ],
)
def test_malformed_requests_are_refused(
    client: TestClient, plan: int, kwargs: dict[str, Any]
) -> None:
    with pytest.raises(Invalid):
        _a(client).what_if(plan, **kwargs)
    _untouched(client, plan)


def test_keep_applies_a_variant_as_an_undoable_edit(client: TestClient, plan: int) -> None:
    a = _a(client)
    ops = [{"op": "set_parameter", "path": "spending.annual", "value": 95000}]
    out = a.what_if(plan, variants=[{"label": "lean", "changes": ops}], keep="lean")
    assert out["kept"] == "lean" and out["draft_unchanged"] is False and out["rev"] == 1
    assert out["applied"]["summary"] == "set Yearly spending (today's $) to $95,000 per year"
    d = client.get(f"/api/plans/{plan}").json()
    assert d["draft"]["scenario"]["spending"]["annual"] == "95000.00"
    assert client.get(f"/api/plans/{plan}/changes").json()[0]["source"] == "chat"
    a.undo(plan)
    assert client.get(f"/api/plans/{plan}").json()["draft"] is None
    with pytest.raises(Invalid, match="keep names no variant"):
        a.what_if(plan, variants=[{"label": "lean", "changes": ops}], keep="other")


def test_what_if_reads_the_draft_not_just_the_saved_version(client: TestClient, plan: int) -> None:
    a = _a(client)
    a.set_parameter(plan, "spending.annual", 80000)
    out = a.what_if(
        plan, changes=[{"op": "set_parameter", "path": "spending.annual", "value": 70000}]
    )
    (v,) = out["variants"]
    assert v["changes"][0]["before"] == "$80,000 per year"
    assert out["rev"] == 1  # the draft is as the write left it


def test_four_variants_run_on_worker_processes_with_the_same_numbers(
    client: TestClient, plan: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    a = _a(client)
    variants = [
        {
            "label": f"{k}",
            "changes": [{"op": "set_parameter", "path": "spending.annual", "value": k}],
        }
        for k in (80000, 85000, 90000, 95000)
    ]
    serial = a.what_if(plan, variants=variants)
    used: list[int] = []
    real = pool.ProjectionPool.__call__

    def spy(self: pool.ProjectionPool, fn: Any, scenarios: Any, rules: Any) -> Any:
        used.append(self.n)
        return real(self, fn, scenarios, rules)

    monkeypatch.setattr(pool, "workers", lambda: 2)
    monkeypatch.setattr(pool.ProjectionPool, "__call__", spy)
    parallel = a.what_if(plan, variants=variants)
    assert used == [2]
    assert [v["headline"] for v in parallel["variants"]] == [
        v["headline"] for v in serial["variants"]
    ]
    _untouched(client, plan)
