"""The tax-minimizing withdrawal policy: run candidate fixed policies through the real engine
and keep the lowest score (`ProjectionSummary.score`: federal tax + IRMAA - ACA credit + tax on
pre-tax money left, at the scenario's terminal rate).

Search space (a grid, not an optimizer; step 10 adds one):
1. Orderings: baseline, proportional, pre-tax first, and bracket fill at each ceiling from
   "deduction" to the top of the 24% bracket, each with and without filling past the need in
   years before RMDs (13 runs).
2. The three best of those with the 0% gains harvest switched to the other setting (3 runs).
Roth conversions and QCDs stay as the scenario sets them. Candidates with more shortfall years
than the fewest any candidate has are never chosen, nor (while another qualifies) one whose
after-tax ending balance falls by more than the score it saves against the baseline order
(`trade_off`: paying tax early or parking money in cash can lower lifetime tax and still leave
the household poorer).
"""

from __future__ import annotations

from collections.abc import Sequence

from planner_engine.markets.returns import ReturnPath
from planner_engine.projection.models import (
    CandidateRun,
    ProjectionResult,
    Scenario,
    StrategySearch,
)
from planner_engine.projection.run import project_fixed
from planner_engine.projection.strategy import aca_cap, describe
from planner_engine.rules.models import TaxRules
from planner_engine.strategies.models import BracketCeiling, StrategyPlan, WithdrawalStrategy

OBJECTIVE = (
    "lifetime federal tax + IRMAA surcharges - ACA premium tax credit received + tax on pre-tax "
    "money left at the end (terminal rate); lower is better"
)
SEARCH_CEILINGS: tuple[BracketCeiling, ...] = (
    "deduction",
    "bracket_10",
    "bracket_12",
    "bracket_22",
    "bracket_24",
)
SEARCH_SPACE = (
    "baseline, proportional, pre-tax first, bracket fill to the deduction / 10% / 12% / 22% / 24% "
    "tops (each with and without filling past the need before RMDs); then the 3 best with the 0% "
    "gains harvest toggled. Roth conversions and QCDs as set in the scenario."
)
CAP_SEARCH_SPACE = (
    " With an ACA MAGI cap set, a cap-fill candidate joins and years over the cap rank before "
    "score."
)


def candidate_withdrawals(cap: tuple[int, int] | None = None) -> list[WithdrawalStrategy]:
    """The orderings searched. With a MAGI `cap` (percent of the poverty line, buffer dollars) every
    candidate carries it, so its over-cap years are counted, and a cap_fill candidate joins."""
    out = [
        WithdrawalStrategy(kind="baseline"),
        WithdrawalStrategy(kind="proportional"),
        WithdrawalStrategy(kind="pretax_first"),
    ]
    for c in SEARCH_CEILINGS:
        for beyond in (False, True):
            out.append(WithdrawalStrategy(kind="bracket_fill", ceiling=c, fill_beyond_need=beyond))
    if cap is None:
        return out
    pct, buffer = cap
    out.append(WithdrawalStrategy(kind="cap_fill"))
    return [w.model_copy(update={"magi_cap_fpl_pct": pct, "magi_buffer_usd": buffer}) for w in out]


def candidate(result: ProjectionResult, strategy: StrategyPlan) -> CandidateRun:
    s = result.summary
    return CandidateRun(
        label=describe(strategy),
        strategy=strategy,
        score=s.score,
        lifetime_federal_tax=s.lifetime_federal_tax,
        lifetime_cliff_costs=s.lifetime_cliff_costs,
        lifetime_aca_credit=s.lifetime_aca_credit,
        ending_balance=s.ending_balance,
        after_tax_ending_balance=s.after_tax_ending_balance,
        shortfall_years=len(s.shortfall_years),
        over_target_years=len(s.over_aca_target_years),
    )


def rank(runs: Sequence[CandidateRun]) -> list[CandidateRun]:
    """Fewest shortfall years first, then fewest years over the ACA cap (a cheaper plan that
    breaks the cap does not beat one that keeps it), then no trade-off, then by score, then by
    label."""
    return sorted(
        runs, key=lambda c: (c.shortfall_years, c.over_target_years, c.trade_off, c.score, c.label)
    )


def with_trade_off(c: CandidateRun, base: CandidateRun) -> CandidateRun:
    saved = base.score - c.score
    lost = base.after_tax_ending_balance - c.after_tax_ending_balance
    return c.model_copy(update={"trade_off": lost > saved})


def tax_minimizing(
    scenario: Scenario, verified_rules: Sequence[TaxRules], returns: ReturnPath | None = None
) -> ProjectionResult:
    base = scenario.strategy
    results: dict[str, tuple[ProjectionResult, CandidateRun]] = {}

    def run(strategy: StrategyPlan) -> CandidateRun:
        label = describe(strategy)
        if label not in results:
            r = project_fixed(
                scenario.model_copy(update={"strategy": strategy}), verified_rules, returns
            )
            results[label] = (r, candidate(r, strategy))
        return results[label][1]

    cap = aca_cap(base)
    stage1 = [run(base.model_copy(update={"withdrawal": w})) for w in candidate_withdrawals(cap)]
    reference = stage1[0]  # the baseline order
    for label, (res, c) in list(results.items()):
        results[label] = (res, with_trade_off(c, reference))
    stage1 = [with_trade_off(c, reference) for c in stage1]
    for c in rank(stage1)[:3]:
        extra = run(c.strategy.model_copy(update={"ltcg_harvest": not c.strategy.ltcg_harvest}))
        results[extra.label] = (results[extra.label][0], with_trade_off(extra, reference))
    ranked = rank([c for _, c in results.values()])
    best, runner = ranked[0], ranked[1] if len(ranked) > 1 else None
    gap = (runner.score - best.score) if runner is not None else None
    reason = f"Lowest score of {len(ranked)} candidates run: {best.label} ({best.score:,.0f})"
    if runner is not None and gap is not None:
        reason += f"; runner-up {runner.label} is {gap:,.0f} higher"
    if best.trade_off:
        reason += "; every candidate trades ending balance for the tax saved"
    if best.shortfall_years:
        reason += f"; every candidate has shortfall years (best: {best.shortfall_years})"
    if best.over_target_years:
        reason += f"; every candidate has years over the ACA cap (best: {best.over_target_years})"
    chosen = results[best.label][0]
    return chosen.model_copy(
        update={
            "strategy_search": StrategySearch(
                objective=OBJECTIVE,
                candidates=tuple(ranked),
                chosen=best.label,
                runner_up=runner.label if runner is not None else None,
                score_gap=gap,
                reason=reason,
                search_space=SEARCH_SPACE + (CAP_SEARCH_SPACE if cap is not None else ""),
            )
        }
    )


def resolved(scenario: Scenario, verified_rules: Sequence[TaxRules]) -> Scenario:
    """The scenario with a tax-minimizing policy replaced by the fixed policy it picks."""
    if scenario.strategy.withdrawal.kind != "tax_minimizing":
        return scenario
    r = tax_minimizing(scenario, verified_rules)
    assert r.strategy_search is not None
    best = next(c for c in r.strategy_search.candidates if c.label == r.strategy_search.chosen)
    return scenario.model_copy(update={"strategy": best.strategy})


__all__ = ["OBJECTIVE", "SEARCH_SPACE", "candidate", "rank", "resolved", "tax_minimizing"]
