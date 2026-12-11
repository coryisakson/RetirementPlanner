"""The recommender, the levers and every run type leave alternative holdings alone (A3).

SYNTHETIC plan: the recommender test worker plus a gold, a crypto and an art holding.
"""

from __future__ import annotations

import copy
from decimal import Decimal
from typing import Any

import pytest

from planner_api.simulation import history
from planner_engine.accounts.models import AlternativeAccount
from planner_engine.markets.models import MarketSettings
from planner_engine.projection import Scenario, project
from planner_engine.recommend.advisor import recommend
from planner_engine.recommend.levers import analyze_levers
from planner_engine.recommend.models import RecommendRequest
from planner_engine.simulate.models import SimulationRequest
from planner_engine.simulate.run import simulate
from test_recommend import RULES, worker

IDS = ("gold", "btc", "art")


def with_alternatives() -> dict[str, Any]:
    data = copy.deepcopy(worker())
    for aid, preset, bal, basis in (
        ("gold", "gold", "40000", "25000"),
        ("btc", "crypto", "15000", "3000"),
        ("art", "art_collectibles", "60000", "20000"),
    ):
        data["accounts"].append(
            {
                "account": {
                    "kind": "alternative",
                    "id": aid,
                    "name": aid,
                    "owner": "taxpayer",
                    "preset": preset,
                    "balance": bal,
                    "cost_basis": basis,
                }
            }
        )
    return data


def _alts(s: Scenario) -> dict[str, AlternativeAccount]:
    return {
        p.account.id: p.account for p in s.accounts if isinstance(p.account, AlternativeAccount)
    }


def test_recommend_never_touches_alternatives_and_does_not_crash() -> None:
    base = Scenario.model_validate(with_alternatives())
    r = recommend(base, RULES, history(), RecommendRequest(paths=3, seed=11))
    final = Scenario.model_validate(r.recommended_scenario)
    assert _alts(final) == _alts(base)  # no buy, sell or contribution
    for p in final.accounts:
        if p.account.id in IDS:
            assert p.contributions is None
            assert p.asset_mix is None
    assert not any(aid in change for change in r.changes for aid in IDS)


def test_levers_do_not_crash_and_leave_alternatives_alone() -> None:
    base = Scenario.model_validate(with_alternatives())
    out = analyze_levers(base, RULES)
    assert out.rows
    for row in out.rows:
        assert not any(aid in row.label for aid in IDS)


def test_contributions_and_mixes_are_rejected_on_alternatives() -> None:
    data = with_alternatives()
    data["accounts"][-1]["asset_mix"] = {"stocks": "1"}
    with pytest.raises(ValueError, match="assumption return"):
        Scenario.model_validate(data)
    data = with_alternatives()
    data["accounts"][-1]["contributions"] = {"amount": "100"}
    with pytest.raises(ValueError, match="no contributions"):
        Scenario.model_validate(data)


@pytest.mark.parametrize("model", ["lognormal", "historical", "bootstrap"])
def test_every_run_type_runs_with_alternatives_and_says_what_it_did(model: str) -> None:
    base = Scenario.model_validate(with_alternatives())
    market = MarketSettings(model=model, paths=3, seed=5)
    res = simulate(
        base,
        RULES,
        history(),
        SimulationRequest(market=market, paths=3, seed=5, stress=True),
    )
    assert res.paths_completed >= 1
    if model == "lognormal":
        assert "alternative holdings" in res.method.lower()
        assert "volatility" in res.method
    else:
        assert "alternative holdings use assumptions, not history" in res.method.lower()
    assert Decimal(res.main.success_rate) >= 0


def test_a_plan_without_alternatives_has_the_unchanged_method_text() -> None:
    base = Scenario.model_validate(worker())
    market = MarketSettings(model="lognormal", paths=2, seed=5)
    res = simulate(
        base, RULES, history(), SimulationRequest(market=market, paths=2, seed=5, stress=False)
    )
    assert "alternative" not in res.method.lower()


def test_fixed_projection_has_all_three_holdings() -> None:
    res = project(Scenario.model_validate(with_alternatives()), RULES)
    assert all(set(IDS) <= set(r.end_balances) for r in res.rows)
