"""Recommendation engine (step 12b): the hand-worked scoring example, properties of every run
(the winner is a candidate the engine ran and scores at least as well as every other one, the
runner-up is second, the gap math, paired paths, determinism), truncation, weights changing the
ranking, the household allocation in the projection, and acceptance 19 (no mega-backdoor
candidate when the plan does not allow after-tax contributions)."""

from __future__ import annotations

import copy
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

import pytest

from planner_api.projection import rules_dir, verified_rules
from planner_api.sample import sample_scenario
from planner_api.simulation import history
from planner_engine.accounts.models import EmployerPlan, RothIra, TaxableAccount, TraditionalIra
from planner_engine.markets.allocation import AllocationPlan, year_mixes
from planner_engine.markets.returns import YearlyPath
from planner_engine.projection import Scenario, project
from planner_engine.projection.models import WEIGHT_PRESETS, RecommendationWeights
from planner_engine.recommend.advisor import (
    diff_recommendations,
    paths_hash,
    recommend,
    serial_evaluator,
)
from planner_engine.recommend.candidates import decision_specs
from planner_engine.recommend.models import Decision, RecommendationResult, RecommendRequest
from planner_engine.recommend.score import CLOSE_CALL, Metrics, rank_key, score
from planner_engine.simulate.models import PathOutcome

D = Decimal
RULES = verified_rules(rules_dir())


def worker() -> dict[str, Any]:
    """One person still working to 2029, a 401(k) with deferrals, a Roth IRA and brokerage;
    a short horizon so a whole recommendation run takes seconds."""
    return {
        "name": "Worker",
        "start_year": 2026,
        "end_year": 2050,
        "filing_status": "single",
        "taxpayer": {
            "name": "Pat",
            "birth_date": "1966-05-01",
            "retirement_date": "2030-01-01",
            "wages": "120000.00",
            "social_security": {"pia_monthly": "2500.00", "claim_age_years": 67},
        },
        "accounts": [
            {
                "account": {
                    "kind": "employer_plan",
                    "id": "k401",
                    "name": "Pat 401(k)",
                    "pre_tax": "400000.00",
                    "roth_percentage": "0.2",
                },
                "asset_mix": {"stocks": "0.6", "bonds": "0.4"},
                "contributions": {"employee_deferral": "20000.00", "employer": "6000.00"},
                "current_employer": True,
            },
            {
                "account": {
                    "kind": "roth_ira",
                    "id": "roth",
                    "contributions": "40000.00",
                    "earnings": "20000.00",
                    "first_contribution_year": 2015,
                },
                "asset_mix": {"stocks": "0.9", "bonds": "0.1"},
            },
            {
                "account": {
                    "kind": "taxable",
                    "id": "brokerage",
                    "balance": "150000.00",
                    "cost_basis": "100000.00",
                },
                "asset_mix": {"stocks": "0.7", "bonds": "0.3"},
            },
        ],
        "spending": {"annual": "60000.00"},
    }


def _run(data: dict[str, Any], **req: Any) -> RecommendationResult:
    request = RecommendRequest(**{"paths": 3, "seed": 11, **req})
    return recommend(Scenario.model_validate(data), RULES, history(), request)


def _decisions(r: RecommendationResult) -> list[Decision]:
    out = list(r.working.decisions)
    for loc in r.retirement:
        out.extend(loc.decisions)
    return out


@pytest.fixture(scope="module")
def result() -> RecommendationResult:
    return _run(worker())


# --- golden: three candidates, hand-worked ------------------------------------------------------


def _m(spending: int, success: str, stability: str, heirs: int, worst: int) -> Metrics:
    return Metrics(
        spending=D(spending),
        success=D(success),
        stability=D(stability),
        heirs=D(heirs),
        worst_case=D(worst),
    )


def test_golden_three_candidates_normalisation_and_ranking() -> None:
    """Scale S = $1,000,000 (the plan's lifetime spending). Scaled metrics (dollars / S):
      A: spending 1.00, success 0.90, stability 0.95, heirs 0.50, worst 0.10
      B: spending 1.05, success 0.85, stability 0.90, heirs 0.40, worst 0.05
      C: spending 0.98, success 0.95, stability 1.00, heirs 0.45, worst 0.15
    Balanced weights (1 each, sum 5): A = 3.45 / 5 = 0.69, B = 3.25 / 5 = 0.65,
    C = 3.53 / 5 = 0.706. Ranking C, A, B; gap C - A = 0.016, relative 0.016 / 0.69 = 2.32%.
    "Max spending" (3, 1, 0.5, 0, 0.5; sum 5):
      A = (3.00 + 0.90 + 0.475 + 0 + 0.05) / 5 = 0.885
      B = (3.15 + 0.85 + 0.450 + 0 + 0.025) / 5 = 0.895
      C = (2.94 + 0.95 + 0.500 + 0 + 0.075) / 5 = 0.893
    Ranking B, C, A; gap 0.002 < 0.005: a close call."""
    scale = D(1_000_000)
    cands = {
        "A": _m(1_000_000, "0.90", "0.95", 500_000, 100_000),
        "B": _m(1_050_000, "0.85", "0.90", 400_000, 50_000),
        "C": _m(980_000, "0.95", "1.00", 450_000, 150_000),
    }
    order = {"A": 0, "B": 1, "C": 2}

    def ranked(w: RecommendationWeights) -> list[tuple[str, Decimal]]:
        scored = {k: score(m, scale, w).score for k, m in cands.items()}
        keys = sorted(cands, key=lambda k: rank_key(scored[k], True, order[k]))
        return [(k, scored[k]) for k in keys]

    balanced = ranked(WEIGHT_PRESETS["balanced"])
    assert balanced == [("C", D("0.706")), ("A", D("0.69")), ("B", D("0.65"))]
    assert balanced[0][1] - balanced[1][1] == D("0.016")
    assert ((balanced[0][1] - balanced[1][1]) / balanced[1][1]).quantize(D("0.0001")) == D("0.0232")
    assert score(cands["A"], scale, WEIGHT_PRESETS["balanced"]).normalised == {
        "spending": D(1),
        "success": D("0.9"),
        "stability": D("0.95"),
        "heirs": D("0.5"),
        "worst_case": D("0.1"),
    }
    spend = ranked(WEIGHT_PRESETS["max_spending"])
    assert spend == [("B", D("0.895")), ("C", D("0.893")), ("A", D("0.885"))]
    assert spend[0][1] - spend[1][1] < CLOSE_CALL


def test_hard_constraint_ranks_infeasible_last_and_ties_keep_the_earlier() -> None:
    scale = D(1_000_000)
    w = WEIGHT_PRESETS["balanced"]
    a = _m(1_200_000, "0.80", "1", 0, 0)  # (1.2 + 0.8 + 1) / 5 = 0.60 vs b: 0.57
    b = _m(900_000, "0.95", "1", 0, 0)
    sa, sb = score(a, scale, w).score, score(b, scale, w).score
    assert sa > sb  # higher spending wins on score...
    floor = D("0.9")
    keys = sorted(
        [("a", sa, a.success >= floor, 0), ("b", sb, b.success >= floor, 1)],
        key=lambda t: rank_key(t[1], t[2], t[3]),
    )
    assert keys[0][0] == "b"  # ...but misses the 90% floor
    tie = sorted([("x", sa, True, 1), ("y", sa, True, 0)], key=lambda t: rank_key(t[1], t[2], t[3]))
    assert tie[0][0] == "y"


# --- properties of a run -------------------------------------------------------------------------


def test_every_recommended_value_was_run_and_wins(result: RecommendationResult) -> None:
    searched = [d for d in _decisions(result) if d.status == "searched"]
    assert searched, "the run searched no decision"
    for d in searched:
        keys = [c.key for c in d.candidates]
        assert d.chosen in keys
        chosen = next(c for c in d.candidates if c.key == d.chosen)
        assert chosen.value == d.chosen_value and chosen.label == d.chosen_label
        assert d.candidates[0].key == d.chosen
        for c in d.candidates[1:]:
            assert (not c.feasible and chosen.feasible) or chosen.score >= c.score
        if len(d.candidates) > 1:
            runner = d.candidates[1]
            assert d.runner_up == runner.key
            assert d.score_gap == chosen.score - runner.score
            assert d.score_gap is not None and d.score_gap >= 0
            if runner.score:
                assert d.relative_gap == (d.score_gap / abs(runner.score)).quantize(D("0.0001"))
            assert d.close_call == (d.score_gap < CLOSE_CALL)
            assert d.reason and runner.label in d.reason
        assert [c.rank for c in d.candidates] == list(range(1, len(d.candidates) + 1))
        assert len({c.key for c in d.candidates}) == len(d.candidates)


def test_all_candidates_ran_on_the_same_paths(result: RecommendationResult) -> None:
    hashes = {c.paths_hash for d in _decisions(result) for c in d.candidates}
    assert hashes == {result.snapshot.paths_hash}
    assert result.snapshot.paths == 3 and result.snapshot.seed == 11
    assert all(c.metrics.paths == 3 for d in _decisions(result) for c in d.candidates)


def test_paired_paths_asserted_at_the_evaluator() -> None:
    """The evaluator sees one path list: hash every call's paths and compare."""
    seen: list[str] = []
    inner = serial_evaluator(RULES)

    def spy(s: Scenario, paths: Sequence[YearlyPath]) -> list[PathOutcome]:
        seen.append(paths_hash(paths))
        return inner(s, paths)

    r = recommend(
        Scenario.model_validate(worker()),
        RULES,
        history(),
        RecommendRequest(paths=2, seed=3, max_candidates=12),
        evaluate=spy,
    )
    assert len(seen) == r.evaluations > 1
    assert set(seen) == {r.snapshot.paths_hash}


def test_same_seed_same_recommendation(result: RecommendationResult) -> None:
    again = _run(worker())
    assert again.model_dump() == result.model_dump()
    other = _run(worker(), seed=12)
    assert other.snapshot.paths_hash != result.snapshot.paths_hash


def test_recommended_plan_is_a_run_candidate(result: RecommendationResult) -> None:
    final = Scenario.model_validate(result.recommended_scenario)
    assert final.market == Scenario.model_validate(worker()).market
    last = [d for d in _decisions(result) if d.chosen is not None]
    # The recommended plan carries every chosen setting...
    for d in last:
        if d.key.startswith("roth_split:"):
            acct = next(p.account for p in final.accounts if p.account.id == "k401")
            assert isinstance(acct, EmployerPlan)
            assert str(acct.roth_percentage) == d.chosen_value
        if d.key == "spending_strategy":
            assert final.spending.strategy.model_dump(mode="json") == d.chosen_value
    # ...and its metrics are those of the last decision's winner.
    winner = next(c for c in last[-1].candidates if c.key == last[-1].chosen)
    assert winner.metrics == result.recommended
    assert result.recommended_score == winner.score
    assert result.recommended_score >= result.reference_score


def test_truncation_flag_and_unreached_decisions() -> None:
    calls = [0]

    def stop() -> bool:
        calls[0] += 1
        return calls[0] > 4

    r = recommend(
        Scenario.model_validate(worker()),
        RULES,
        history(),
        RecommendRequest(paths=2, seed=1),
        should_stop=stop,
    )
    assert r.truncated and r.truncated_reason and "time limit" in r.truncated_reason
    assert r.evaluations <= 5
    statuses = {d.status for d in _decisions(r)}
    assert "not_searched" in statuses
    capped = _run(worker(), max_candidates=3, paths=2)
    assert capped.truncated and capped.evaluations == 3
    assert "3 candidate runs" in (capped.truncated_reason or "")
    full = _run(worker(), paths=2, max_candidates=400)
    assert not full.truncated and full.truncated_reason is None


def test_weights_change_scores_and_diff(result: RecommendationResult) -> None:
    safety = _run(worker(), weights=WEIGHT_PRESETS["safety_first"])
    assert safety.snapshot.weights == WEIGHT_PRESETS["safety_first"]
    assert safety.reference.model_dump() == result.reference.model_dump()  # same paths, same plan
    assert safety.reference_score != result.reference_score
    diff = diff_recommendations(result, safety, "balanced", "safety")
    assert diff.weights_changed and not diff.inputs_changed and not diff.seed_changed
    assert {c.key for c in diff.decisions} >= {d.key for d in _decisions(result)}
    assert diff.score_change == safety.recommended_score - result.recommended_score


def test_snapshot_and_location_cards(result: RecommendationResult) -> None:
    snap = result.snapshot
    assert snap.scenario == Scenario.model_validate(worker()).model_dump(mode="json")
    assert snap.rules_years and all(" " in y for y in snap.rules_years)
    assert snap.market_model == "lognormal"  # a "fixed" plan runs the Monte Carlo
    assert len(result.retirement) == 1
    card = result.retirement[0]
    keys = {d.key for d in card.decisions}
    assert {"spending_strategy", "withdrawal:us", "conversion:us"} <= keys
    assert any(k.startswith("social_security:") for k in keys)
    assert card.spending_settings and card.spending_settings[0].value is not None
    working = {d.key for d in result.working.decisions}
    assert {"allocation.mix", "allocation.placement", "roth_split:k401", "savings"} <= working
    b = result.working.bridge
    assert b.needed is False  # Pat is 59½ in 2025, before retiring in 2030


def test_bridge_needed_before_59_and_a_half() -> None:
    data = worker()
    data["taxpayer"]["birth_date"] = "1976-05-01"  # retires 2030 at 53: 59½ in 2035
    data["end_year"] = 2045
    s = Scenario.model_validate(data)
    from planner_engine.recommend.advisor import bridge_target

    b = bridge_target(s, project(s, RULES))
    assert b.needed and b.first_retired_year == 2030 and b.access_year == 2036
    assert b.years == tuple(range(2030, 2036))
    assert b.need_real == sum((t.value or D(0) for t in b.trace), D(0))
    assert b.need_real > 0 and b.shortfall_real == max(b.need_real - b.available_real, D(0))


# --- acceptance 19 -------------------------------------------------------------------------------


def _with_features(after_tax: bool, in_plan: bool) -> dict[str, Any]:
    data = worker()
    data["accounts"][0]["account"]["features"] = {
        "allows_after_tax": after_tax,
        "allows_in_plan_roth_conversion": in_plan,
    }
    return data


def test_acceptance_19_unticked_after_tax_removes_mega_backdoor() -> None:
    rules = max(RULES, key=lambda r: r.tax_year)
    on_plan = Scenario.model_validate(_with_features(True, True))
    ticked = {s.key: s for s in decision_specs(on_plan, rules)}
    spec = ticked["after_tax:k401"]
    assert spec.not_applicable is None
    amounts = [o.value for o in spec.options(Scenario.model_validate(_with_features(True, True)))]
    assert len(amounts) == 3 and D(amounts[-1]) > 0
    for after_tax, in_plan in ((False, True), (False, False), (True, False)):
        s = Scenario.model_validate(_with_features(after_tax, in_plan))
        spec = {x.key: x for x in decision_specs(s, rules)}["after_tax:k401"]
        assert spec.not_applicable is not None and "unticked" in spec.not_applicable
    # In a whole run: ticked -> after-tax candidates ran; unticked -> none, and none chosen.
    on = _run(_with_features(True, True), paths=2, max_candidates=14)
    d_on = next(d for d in on.working.decisions if d.key == "after_tax:k401")
    assert d_on.status == "searched" and len(d_on.candidates) == 3
    off = _run(_with_features(False, True), paths=2, max_candidates=14)
    d_off = next(d for d in off.working.decisions if d.key == "after_tax:k401")
    assert d_off.status == "not_applicable" and not d_off.candidates
    assert not any(c.key.startswith("after_tax:") for d in _decisions(off) for c in d.candidates)
    final = Scenario.model_validate(off.recommended_scenario)
    plan = next(p for p in final.accounts if p.account.id == "k401")
    assert plan.contributions is not None and plan.contributions.after_tax == 0


# --- allocation in the projection ----------------------------------------------------------------


def test_year_mixes_uniform_and_tax_efficient() -> None:
    accounts = [
        TraditionalIra(id="ira", balance=D(600)),
        RothIra(id="roth", contributions=D(200), first_contribution_year=2020),
        TaxableAccount(id="tax", balance=D(200), cost_basis=D(200)),
    ]
    mixes = {
        "ira": {"stocks": D("0.5"), "bonds": D("0.5")},
        "roth": {"stocks": D("0.5"), "bonds": D("0.5")},
        "tax": {"stocks": D("0.4"), "bonds": D("0.4"), "cash": D("0.2")},
    }
    u = year_mixes(D("0.6"), "uniform", accounts, mixes)
    assert u["ira"] == {"stocks": D("0.6"), "bonds": D("0.4")}
    assert u["tax"] == {"cash": D("0.2"), "stocks": D("0.48"), "bonds": D("0.32")}
    # Stock-and-bond dollars: ira 600, roth 200, tax 160 = 960; stocks 0.5 x 960 = 480.
    # Roth first (200), then taxable (160), then the IRA the rest (120 of 600).
    t = year_mixes(D("0.5"), "tax_efficient", accounts, mixes)
    assert t["roth"] == {"stocks": D(1), "bonds": D(0)}
    assert t["tax"] == {"cash": D("0.2"), "stocks": D("0.8"), "bonds": D(0)}
    assert t["ira"] == {"stocks": D("0.2"), "bonds": D("0.8")}
    for mix in (*u.values(), *t.values()):
        assert sum(mix.values()) == 1


def test_glide_share_and_projection_effect() -> None:
    plan = AllocationPlan(stock_share=D("0.8"), retirement_stock_share=D("0.4"))
    assert plan.share(2026, 2026, 2030) == D("0.8")
    assert plan.share(2028, 2026, 2030) == D("0.6")
    assert plan.share(2030, 2026, 2030) == D("0.4")
    assert plan.share(2045, 2026, 2030) == D("0.4")
    base = Scenario.model_validate(worker())
    a = project(base, RULES)
    b = project(base.model_copy(update={"allocation": plan}), RULES)
    assert a.rows[0].end_total != b.rows[0].end_total  # 80% stocks earn more than the 64% mix
    none = project(base.model_copy(update={"allocation": None}), RULES)
    assert none.rows == a.rows


def test_withdrawal_by_location_only_in_that_locations_years() -> None:
    data = copy.deepcopy(sample_scenario())
    s = Scenario.model_validate(data)
    w = {"us-id-mccall": {"kind": "pretax_first"}}
    data["strategy"]["withdrawal_by_location"] = w
    t = Scenario.model_validate(data)
    a, b = project(s, RULES), project(t, RULES)
    assert a.rows != b.rows
    data["strategy"]["withdrawal_by_location"] = {"nowhere": {"kind": "pretax_first"}}
    with pytest.raises(ValueError, match="unknown location"):
        Scenario.model_validate(data)
