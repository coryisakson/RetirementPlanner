"""`tax_minimizing` and the lever analysis with an ACA MAGI cap set.

Scenario and hand calculation as in test_withdrawal_cap_fill.py (single, 62, FPL $15,650, spending
80,000 from cash 5,000, a traditional IRA and a Roth IRA): the baseline order draws the IRA to a
MAGI near 75,000, over the 400% line (62,600); a cap_fill candidate stays at 62,600.
"""

from __future__ import annotations

from decimal import Decimal

from planner_engine.projection.models import CandidateRun
from planner_engine.projection.run import project
from planner_engine.recommend.levers import analyze_levers
from planner_engine.recommend.search import candidate_withdrawals, rank
from planner_engine.strategies.models import StrategyPlan, WithdrawalStrategy
from test_projection_properties import RULES
from test_withdrawal_cap_fill import build

D = Decimal


def searching(pct: int | None, buffer: int = 0) -> WithdrawalStrategy:
    return WithdrawalStrategy(kind="tax_minimizing", magi_cap_fpl_pct=pct, magi_buffer_usd=buffer)


def test_with_a_cap_the_search_runs_cap_fill_and_picks_a_year_under_the_cap() -> None:
    res = project(build(searching(400)), RULES)
    search = res.strategy_search
    assert search is not None
    assert any("ACA cap fill" in c.label for c in search.candidates)
    # Candidates carry the cap, so their over-cap years are counted.
    baseline = next(c for c in search.candidates if c.label.startswith("Baseline order"))
    assert baseline.over_target_years == 1
    chosen = next(c for c in search.candidates if c.label == search.chosen)
    assert chosen.over_target_years == 0
    assert res.summary.over_aca_target_years == ()
    assert res.rows[0].cliffs.magi["aca"] <= 62_600


def test_a_cheaper_candidate_over_the_cap_does_not_beat_one_under_it() -> None:
    def run(label: str, score: int, over: int, shortfall: int = 0) -> CandidateRun:
        return CandidateRun(
            label=label,
            strategy=StrategyPlan(),
            score=D(score),
            lifetime_federal_tax=D(0),
            lifetime_cliff_costs=D(0),
            lifetime_aca_credit=D(0),
            ending_balance=D(0),
            after_tax_ending_balance=D(0),
            shortfall_years=shortfall,
            over_target_years=over,
        )

    ranked = rank([run("cheap but over", 100, 2), run("under the cap", 900, 0)])
    assert [c.label for c in ranked] == ["under the cap", "cheap but over"]
    # Shortfall years still come first: an infeasible cap_fill does not displace a plan that eats.
    ranked = rank([run("cap_fill short", 100, 0, shortfall=1), run("over but fed", 900, 3)])
    assert ranked[0].label == "over but fed"


def test_no_cap_leaves_the_search_space_unchanged() -> None:
    assert len(candidate_withdrawals()) == 13
    assert all(w.kind != "cap_fill" for w in candidate_withdrawals())
    res = project(build(searching(None)), RULES)
    assert res.strategy_search is not None
    assert len(res.strategy_search.candidates) == 16
    assert all(c.over_target_years == 0 for c in res.strategy_search.candidates)


def test_levers_list_the_cap_lever_with_engine_run_savings() -> None:
    analysis = analyze_levers(build(WithdrawalStrategy()), RULES)
    rows = {r.label: r for r in analysis.rows if r.lever == "withdrawal_order"}
    for pct in (400, 250):
        label = next(k for k in rows if f"{pct}%" in k and "ACA" in k)
        row = rows[label]
        assert row.ran and row.strategy is not None
        assert row.strategy.withdrawal.kind == "cap_fill"
        assert row.strategy.withdrawal.magi_cap_fpl_pct == pct
        assert row.savings is not None  # engine-run score difference against the plan as entered


def test_a_plan_with_its_own_cap_gets_one_cap_lever_at_that_cap() -> None:
    analysis = analyze_levers(build(searching(250, 5_000)), RULES)
    caps = [r for r in analysis.rows if r.lever == "withdrawal_order" and "ACA cap" in r.label]
    assert len(caps) == 1
    assert caps[0].strategy is not None
    assert caps[0].strategy.withdrawal.magi_buffer_usd == 5_000


def test_no_aca_years_means_no_cap_lever_and_a_reason() -> None:
    scenario = build(WithdrawalStrategy())
    health = scenario.health.model_copy(update={"coverage": ()})
    analysis = analyze_levers(scenario.model_copy(update={"health": health}), RULES)
    caps = [r for r in analysis.rows if "ACA cap" in r.label]
    assert caps and not any(r.ran for r in caps)
    assert "no ACA years" in (caps[0].not_applicable or "")
