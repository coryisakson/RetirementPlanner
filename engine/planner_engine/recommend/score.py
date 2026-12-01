"""Recommendation metrics, normalisation and ranking (step 12b). Pure.

Metrics of one candidate, from its paths (all candidates of a run share one path set):
- spending: lifetime after-tax spending, real; the mean over paths of the sum of each year's
  funded spending (the spending strategy's amount less any shortfall, in start-year dollars).
- success: share of paths with no shortfall year.
- stability: 1 - the mean over paths of each path's deepest year-over-year real spending cut
  (1 = never cut; 0.8 = the average path's worst cut was 20%).
- heirs: value to heirs, real, median path: net to heirs after estate, inheritance and the
  heirs' income tax where every path has it, else the ending balance.
- worst_case: the 10th-percentile ending balance, real.

Normalisation: dollar metrics are divided by one scale `S` per run, the lifetime real spending
of the plan as entered (fallback: the starting portfolio; then 1). So 0.01 of score is 1% of the
plan's lifetime spending, a 1-point change in the success rate, or a 1-point change in
stability: the weights compare like with like, and the scale is the same for every decision
of the run (scores of different decisions are comparable). Score = sum(w_i x n_i) / sum(w_i);
higher is better.

Ranking: candidates meeting the hard constraint (success >= the floor, if set) first, then by
score (higher first), then by the order the candidates were listed (the plan as entered comes
first, so an exact tie keeps the current setting). A gap below `CLOSE_CALL` (0.005 = half a
percent of lifetime spending) is a close call.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from planner_engine.accounts.money import ZERO
from planner_engine.projection.models import RecommendationWeights
from planner_engine.simulate.models import PathOutcome
from planner_engine.simulate.run import percentile
from planner_engine.tax.common import Frozen

METRICS: tuple[str, ...] = ("spending", "success", "stability", "heirs", "worst_case")
METRIC_LABELS: dict[str, str] = {
    "spending": "lifetime after-tax spending",
    "success": "success rate",
    "stability": "spending stability",
    "heirs": "value to heirs",
    "worst_case": "worst case (10th-percentile ending balance)",
}
DOLLAR_METRICS = frozenset({"spending", "heirs", "worst_case"})
CLOSE_CALL = Decimal("0.005")
Q6 = Decimal("0.000001")
Q2 = Decimal("0.01")

METHOD = (
    "Every candidate runs the full projection on the same return paths (one seed). Metrics: "
    "lifetime after-tax spending (real, mean of paths), success rate, spending stability (1 - "
    "average deepest real cut), value to heirs (real, median) and the 10th-percentile ending "
    "balance (real). Dollar metrics are divided by the lifetime spending of the plan as entered, "
    "so 0.01 of score = 1% of lifetime spending = 1 point of success rate. Score = weighted mean "
    "of the scaled metrics; higher is better. Candidates below the success-rate floor rank last. "
    f"Ties keep the earlier-listed candidate (the plan as entered first). A gap under {CLOSE_CALL} "
    "is a close call."
)


class Metrics(Frozen):
    spending: Decimal
    success: Decimal
    stability: Decimal
    heirs: Decimal
    worst_case: Decimal
    heirs_measure: str = "net_to_heirs"  # or "ending_balance"
    paths: int = 0
    median_lifetime_federal_tax: Decimal = ZERO
    median_ending_balance: Decimal = ZERO


class Scored(Frozen):
    normalised: dict[str, Decimal]
    contributions: dict[str, Decimal]  # w_i x n_i / sum(w)
    score: Decimal


def metrics(outcomes: Sequence[PathOutcome]) -> Metrics:
    if not outcomes:
        raise ValueError("no paths evaluated")
    n = Decimal(len(outcomes))
    spending = sum((sum(o.spending_real, ZERO) for o in outcomes), ZERO) / n
    success = Decimal(sum(1 for o in outcomes if o.success)) / n
    stability = 1 - sum((min(o.deepest_cut, Decimal(1)) for o in outcomes), ZERO) / n
    heirs_known = [o.net_to_heirs_real for o in outcomes if o.net_to_heirs_real is not None]
    if len(heirs_known) == len(outcomes):
        heirs_values = sorted(h for h in heirs_known if h is not None)
        measure = "net_to_heirs"
    else:
        heirs_values = sorted(o.ending_balance_real for o in outcomes)
        measure = "ending_balance"
    ending = sorted(o.ending_balance_real for o in outcomes)
    tax = sorted(o.lifetime_federal_tax for o in outcomes)
    return Metrics(
        spending=spending.quantize(Q2),
        success=success.quantize(Q6),
        stability=stability.quantize(Q6),
        heirs=percentile(heirs_values, 50).quantize(Q2),
        worst_case=percentile(ending, 10).quantize(Q2),
        heirs_measure=measure,
        paths=len(outcomes),
        median_lifetime_federal_tax=percentile(tax, 50).quantize(Q2),
        median_ending_balance=percentile(ending, 50).quantize(Q2),
    )


def scale_of(reference: Metrics, start_portfolio: Decimal) -> Decimal:
    if reference.spending > 0:
        return reference.spending
    if start_portfolio > 0:
        return start_portfolio
    return Decimal(1)


def normalise(m: Metrics, scale: Decimal) -> dict[str, Decimal]:
    out: dict[str, Decimal] = {}
    for k in METRICS:
        v: Decimal = getattr(m, k)
        out[k] = (v / scale if k in DOLLAR_METRICS else v).quantize(Q6)
    return out


def score(m: Metrics, scale: Decimal, weights: RecommendationWeights) -> Scored:
    n = normalise(m, scale)
    total_w = sum((getattr(weights, k) for k in METRICS), ZERO)
    if total_w <= 0:
        raise ValueError("give at least one recommendation weight above 0")
    contrib = {k: (getattr(weights, k) * n[k] / total_w).quantize(Q6) for k in METRICS}
    return Scored(
        normalised=n,
        contributions=contrib,
        score=sum(contrib.values(), ZERO).quantize(Q6),
    )


def feasible(m: Metrics, min_success: Decimal | None) -> bool:
    return min_success is None or m.success >= min_success


def rank_key(score_value: Decimal, is_feasible: bool, order: int) -> tuple[bool, Decimal, int]:
    return (not is_feasible, -score_value, order)


def drivers(winner: dict[str, Decimal], runner: dict[str, Decimal]) -> list[tuple[str, Decimal]]:
    """Metrics that drove the win: the positive contribution differences, largest first, that
    together make at least 75% of the positive total (at most three)."""
    diffs = sorted(
        ((k, winner[k] - runner[k]) for k in METRICS if winner[k] - runner[k] > 0),
        key=lambda t: (-t[1], METRICS.index(t[0])),
    )
    total = sum((d for _, d in diffs), ZERO)
    out: list[tuple[str, Decimal]] = []
    acc = ZERO
    for k, d in diffs:
        out.append((k, d))
        acc += d
        if acc >= total * Decimal("0.75") or len(out) == 3:
            break
    return out


def describe_change(key: str, a: Metrics, b: Metrics) -> str:
    """How metric `key` of `a` compares with `b`, in its own unit."""
    va: Decimal = getattr(a, key)
    vb: Decimal = getattr(b, key)
    if key in DOLLAR_METRICS:
        return f"{METRIC_LABELS[key]} {va - vb:+,.0f} (today's $)"
    return f"{METRIC_LABELS[key]} {(va - vb) * 100:+.1f} points"


__all__ = [
    "CLOSE_CALL",
    "METHOD",
    "METRICS",
    "METRIC_LABELS",
    "Metrics",
    "Scored",
    "describe_change",
    "drivers",
    "feasible",
    "metrics",
    "normalise",
    "rank_key",
    "scale_of",
    "score",
]
