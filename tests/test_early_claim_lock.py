"""Claim-age tools while claiming is locked to 62 (`ss_claim_early_reinvest`). Synthetic only.

With the setting on the projection overrides the saved claim ages, so every tool that varies them
reports "not applicable" with the lock reason and runs no claim-age projection. With it off the
tools behave as before.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from planner_engine.projection import Scenario
from planner_engine.projection.models import SS_EARLY_LOCKED
from planner_engine.recommend.levers import LeverRow
from planner_engine.rules import TaxRules, load_rules_file
from test_ss_early_reinvest import household

ROOT = Path(__file__).resolve().parents[1]
REASON = "claim age is locked to 62 by the early-claim setting"


@pytest.fixture(scope="module")
def rules() -> list[TaxRules]:
    return [load_rules_file(ROOT / "rules" / "2026.yaml")]


def couple(on: bool) -> Scenario:
    return household(on=on, years=6)


def test_constant_text() -> None:
    assert SS_EARLY_LOCKED == REASON


def test_levers_skip_delay_with_the_lock_reason(rules: list[TaxRules]) -> None:
    from planner_engine.recommend.levers import analyze_levers

    def delays(on: bool) -> list[LeverRow]:
        r = analyze_levers(couple(on), rules)
        return [x for x in r.rows if x.lever == "delay_social_security"]

    on = delays(True)
    assert len(on) == 2 and all(not x.ran and x.not_applicable == REASON for x in on)
    assert any(x.ran for x in delays(False))


def test_claiming_comparison_and_cumulative_are_empty(rules: list[TaxRules]) -> None:
    from planner_engine.recommend.levers import compare_claiming, cumulative_social_security

    c = compare_claiming(couple(True), rules)
    assert c.rows == () and c.best is None and REASON in c.reason
    assert cumulative_social_security(couple(True), rules).series == ()
    assert compare_claiming(couple(False), rules).rows
    assert cumulative_social_security(couple(False), rules).series


def test_recommender_candidates_are_not_applicable(rules: list[TaxRules]) -> None:
    from planner_engine.recommend.candidates import decision_specs

    for on in (True, False):
        specs = [
            d for d in decision_specs(couple(on), rules[0]) if d.key.startswith("social_security:")
        ]
        assert len(specs) == 2
        for d in specs:
            assert d.not_applicable == (REASON if on else None)


def test_optimizer_ignores_claiming_with_the_reason() -> None:
    from planner_engine.optimize import OptimizerRequest, optimize_roth
    from planner_engine.optimize.roth import _outers
    from planner_engine.strategies.models import ConversionLimits
    from test_optimizer import RULES, retiree

    req = OptimizerRequest(
        limits=ConversionLimits(irmaa_tier=1),
        optimize_claiming=True,
        claim_ages=(62, 70),
        max_evaluations=20,
        max_passes=1,
    )
    s = retiree(years=4)
    assert len(_outers(s, req)) > 1
    locked = s.model_copy(update={"ss_claim_early_reinvest": True})
    assert len(_outers(locked, req)) == 1
    res = optimize_roth(locked, RULES, req)
    assert res.claim_ages is None
    assert "claim ages" not in res.search_space
    assert REASON in res.reason and "claiming" in res.reason
