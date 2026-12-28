"""Scenario comparison: N projections side by side, the winner of each metric, and an overall
winner by user-set weights (`ComparisonWeights`, saved with each version).

Overall score: each weighted metric is scaled across the scenarios, 0 for the best value and 1
for the worst (all equal: 0), and the scores are summed with the weights; the lowest total wins
(ties: the first listed). Real values divide by the last year's deflator (start-year dollars).
Success rate (step 12) comes from each version's latest Monte Carlo or replay run, passed in by
the caller; None where none has run. It has a winner (higher is better) but no weight yet.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from decimal import Decimal
from typing import Literal

from planner_engine.accounts.money import ZERO, cents
from planner_engine.projection.models import (
    BUCKET_KEYS,
    ComparisonWeights,
    ProjectionResult,
    cost_buckets,
)
from planner_engine.tax.common import Frozen

Better = Literal["lower", "higher"]
Unit = Literal["usd", "count", "year", "share"]


class MetricRow(Frozen):
    key: str
    label: str
    unit: Unit
    better: Better | None  # None: shown, no winner
    values: tuple[Decimal | None, ...]  # one per scenario, in column order
    winners: tuple[int, ...]  # column indexes with the best value (ties share)
    weight_key: str | None = None  # the ComparisonWeights field this metric feeds


class AcaMetrics(Frozen):
    """What one projection means for the ACA subsidy and the Roth conversions behind it: the
    numbers for judging a 400% cap against a 250% cap and no cap."""

    lifetime_aca_credit: Decimal  # premium tax credit received
    lifetime_aca_cliff_loss: Decimal  # credit lost to the 400% line
    over_aca_cliff_years: tuple[int, ...]
    over_aca_target_years: tuple[int, ...]  # over the strategy's own cap (empty: no cap set)
    lifetime_tax: Decimal  # federal income tax
    ending_balance: Decimal
    total_conversions: Decimal
    working_year_conversions: Decimal  # converted in years someone is still working
    retired_year_conversions: Decimal  # the rest


def aca_metrics(result: ProjectionResult) -> AcaMetrics:
    s = result.summary
    working = sum((r.conversions for r in result.rows if any(r.working.values())), ZERO)
    return AcaMetrics(
        lifetime_aca_credit=s.lifetime_aca_credit,
        lifetime_aca_cliff_loss=s.lifetime_aca_cliff_loss,
        over_aca_cliff_years=s.over_aca_cliff_years,
        over_aca_target_years=s.over_aca_target_years,
        lifetime_tax=s.lifetime_federal_tax,
        ending_balance=s.ending_balance,
        total_conversions=s.lifetime_conversions,
        working_year_conversions=working,
        retired_year_conversions=s.lifetime_conversions - working,
    )


class FeieCompareYear(Frozen):
    """One year in which a compared scenario claims FEIE: tax per column, nominal dollars
    (None: the scenario does not reach that year)."""

    year: int
    excluded: tuple[Decimal | None, ...]  # Schedule 1 line 8d
    federal_tax: tuple[Decimal | None, ...]
    foreign_tax_credit: tuple[Decimal | None, ...]
    local_tax: tuple[Decimal | None, ...]
    us_and_local_tax: tuple[Decimal | None, ...]  # federal - credit + local income tax


class ScenarioComparison(Frozen):
    columns: tuple[str, ...]
    metrics: tuple[MetricRow, ...]
    weights: ComparisonWeights
    overall: tuple[Decimal, ...]  # weighted scaled score per column, lower is better
    overall_winner: int | None
    reason: str
    method: str
    # Years in which any scenario claims the foreign earned income exclusion (tax with vs
    # without FEIE, when one column is a scenario's "without FEIE" copy).
    feie_years: tuple[FeieCompareYear, ...] = ()


METHOD = (
    "Each weighted metric is scaled across the scenarios (0 = best, 1 = worst); the overall "
    "score is the weighted sum and the lowest wins. Real = start-year dollars."
)

Getter = Callable[[ProjectionResult], Decimal | None]


def _real(r: ProjectionResult, x: Decimal) -> Decimal:
    return cents(x / r.rows[-1].deflator)


def _net_worth(r: ProjectionResult) -> Decimal:
    return r.summary.ending_balance - r.summary.mortgage_end_balance


def _bucket(key: str) -> Getter:
    """One lifetime cost bucket (major-costs §6.1), nominal; None without the S9 budget."""

    def get(r: ProjectionResult) -> Decimal | None:
        b = r.summary.lifetime_budget
        buckets = cost_buckets(b) if b is not None else None
        return buckets[key] if buckets is not None else None

    return get


# The five lifetime cost buckets (S9, D3): shown, no winner and no weight, so the overall score
# is unchanged. Spending more is not better or worse in itself.
_BUCKETS: tuple[tuple[str, str, Unit, Better | None, str | None, Getter], ...] = (
    (
        "lifetime_costs",
        "Lifetime yearly costs (nominal)",
        "usd",
        None,
        None,
        lambda r: r.summary.lifetime_budget.total if r.summary.lifetime_budget else None,
    ),
    *(
        (f"lifetime_{k}", f"  {label}", "usd", None, None, _bucket(k))
        for k, label in zip(
            BUCKET_KEYS, ("Living", "Health care", "Housing", "Taxes", "Other"), strict=True
        )
    ),
)

METRICS: tuple[tuple[str, str, Unit, Better | None, str | None, Getter], ...] = (
    *_BUCKETS,
    (
        "lifetime_federal_tax",
        "Lifetime federal tax",
        "usd",
        "lower",
        None,
        lambda r: r.summary.lifetime_federal_tax,
    ),
    (
        "lifetime_local_tax",
        "Lifetime local tax",
        "usd",
        "lower",
        None,
        lambda r: r.summary.lifetime_local_tax,
    ),
    (
        "lifetime_tax",
        "Lifetime federal + local tax (less foreign tax credit)",
        "usd",
        "lower",
        "tax",
        lambda r: r.summary.lifetime_us_and_local_tax,
    ),
    (
        "lifetime_cliff_costs",
        "Lifetime income-cliff effect (lost subsidy + IRMAA, inside health care)",
        "usd",
        "lower",
        "cliff_costs",
        lambda r: r.summary.lifetime_cliff_costs,
    ),
    (
        "lifetime_aca_cliff_loss",
        "  ACA subsidy lost to the cliff",
        "usd",
        "lower",
        None,
        lambda r: r.summary.lifetime_aca_cliff_loss,
    ),
    (
        "lifetime_irmaa_surcharge",
        "  IRMAA surcharges",
        "usd",
        "lower",
        None,
        lambda r: r.summary.lifetime_irmaa_surcharge,
    ),
    ("ending_net_worth", "Ending net worth (nominal)", "usd", "higher", None, _net_worth),
    (
        "ending_net_worth_real",
        "Ending net worth (today's $)",
        "usd",
        "higher",
        "ending_net_worth",
        lambda r: _real(r, _net_worth(r)),
    ),
    (
        "after_tax_value",
        "After-tax value to heirs (nominal)",
        "usd",
        "higher",
        None,
        lambda r: r.summary.after_tax_ending_balance,
    ),
    (
        "after_tax_value_real",
        "After-tax value to heirs (today's $)",
        "usd",
        "higher",
        "after_tax_value",
        lambda r: _real(r, r.summary.after_tax_ending_balance),
    ),
    (
        "net_to_heirs",
        "Net to heirs after all tax (nominal)",
        "usd",
        "higher",
        None,
        lambda r: r.summary.net_to_heirs,
    ),
    (
        "net_to_heirs_real",
        "Net to heirs after all tax (today's $)",
        "usd",
        "higher",
        "net_to_heirs",
        lambda r: r.summary.net_to_heirs_real,
    ),
    (
        "tax_on_heirs",
        "  Tax on heirs (estate + inheritance + heirs' income tax)",
        "usd",
        "lower",
        None,
        lambda r: r.summary.tax_on_heirs,
    ),
    (
        "shortfall_years",
        "Years of shortfall",
        "count",
        "lower",
        "shortfall_years",
        lambda r: Decimal(len(r.summary.shortfall_years)),
    ),
    (
        "lifetime_conversions",
        "Roth conversions (lifetime)",
        "usd",
        None,
        None,
        lambda r: r.summary.lifetime_conversions,
    ),
    (
        "working_year_conversions",
        "  Roth conversions while still working",
        "usd",
        None,
        None,
        lambda r: aca_metrics(r).working_year_conversions,
    ),
    (
        "lifetime_aca_credit",
        "ACA premium tax credit received (lifetime)",
        "usd",
        "higher",
        None,
        lambda r: r.summary.lifetime_aca_credit,
    ),
    (
        "over_aca_target_years",
        "Years over the ACA MAGI cap",
        "count",
        "lower",
        None,
        lambda r: Decimal(len(r.summary.over_aca_target_years)),
    ),
    (
        "first_rmd_year",
        "First RMD year",
        "year",
        None,
        None,
        lambda r: Decimal(r.summary.first_rmd_year) if r.summary.first_rmd_year else None,
    ),
    (
        "rmd_threshold_balance",
        "RMD tax threshold balance (today's $)",
        "usd",
        None,
        None,
        lambda r: r.rmd_outlook.threshold_balance_real,
    ),
    (
        "lifetime_feie_exclusion",
        "Foreign earned income excluded (Form 2555, lifetime)",
        "usd",
        None,
        None,
        lambda r: r.summary.lifetime_feie_exclusion,
    ),
    ("success_rate", "Success rate (Monte Carlo)", "share", "higher", None, lambda r: None),
)


def _feie_years(results: Sequence[ProjectionResult]) -> tuple[FeieCompareYear, ...]:
    years = sorted({row.year for r in results for row in r.rows if row.feie is not None})
    out: list[FeieCompareYear] = []
    for y in years:
        rows = [next((row for row in r.rows if row.year == y), None) for r in results]
        out.append(
            FeieCompareYear(
                year=y,
                excluded=tuple(
                    (x.feie.excluded if x.feie is not None else ZERO) if x else None for x in rows
                ),
                federal_tax=tuple(x.federal_tax if x else None for x in rows),
                foreign_tax_credit=tuple(x.foreign_tax_credit if x else None for x in rows),
                local_tax=tuple(x.local_tax if x else None for x in rows),
                us_and_local_tax=tuple(x.us_tax + x.local_tax if x else None for x in rows),
            )
        )
    return tuple(out)


def _winners(values: Sequence[Decimal | None], better: Better | None) -> tuple[int, ...]:
    known = [(i, v) for i, v in enumerate(values) if v is not None]
    if better is None or not known:
        return ()
    best = min(v for _, v in known) if better == "lower" else max(v for _, v in known)
    return tuple(i for i, v in known if v == best)


def _scaled(values: Sequence[Decimal | None], better: Better) -> list[Decimal]:
    known = [v for v in values if v is not None]
    if not known:
        return [ZERO for _ in values]
    lo, hi = min(known), max(known)
    out: list[Decimal] = []
    for v in values:
        if v is None or hi == lo:
            out.append(ZERO)
            continue
        x = (v - lo) / (hi - lo)
        out.append(x if better == "lower" else 1 - x)
    return out


def compare_scenarios(
    entries: Sequence[tuple[str, ProjectionResult]],
    weights: ComparisonWeights,
    success_rates: Sequence[Decimal | None] | None = None,
) -> ScenarioComparison:
    """Compare projections (label, result) already run. Pure. `success_rates` (one per entry)
    fills the Monte Carlo success rate."""
    if len(entries) < 2:
        raise ValueError("compare at least two scenarios")
    if success_rates is not None and len(success_rates) != len(entries):
        raise ValueError("give one success rate (or None) per scenario")
    labels = tuple(label for label, _ in entries)
    rows: list[MetricRow] = []
    totals = [ZERO for _ in entries]
    for key, label, unit, better, weight_key, get in METRICS:
        values = tuple(get(r) for _, r in entries)
        if key == "success_rate" and success_rates is not None:
            values = tuple(success_rates)
        rows.append(
            MetricRow(
                key=key,
                label=label,
                unit=unit,
                better=better,
                values=values,
                winners=_winners(values, better),
                weight_key=weight_key,
            )
        )
        if weight_key is not None and better is not None:
            w: Decimal = getattr(weights, weight_key)
            if w:
                for i, s in enumerate(_scaled(values, better)):
                    totals[i] += w * s
    overall = tuple(x.quantize(Decimal("0.0001")) for x in totals)
    winner = (
        min(range(len(overall)), key=lambda i: (overall[i], i))
        if any(getattr(weights, k) for k in ComparisonWeights.model_fields)
        else None
    )
    if winner is None:
        reason = "Every weight is 0: no overall winner."
    else:
        wins = [r.label.strip() for r in rows if r.weight_key and winner in r.winners]
        reason = (
            f"{labels[winner]} has the lowest weighted score ({overall[winner]}) of "
            f"{len(labels)} scenarios" + (f"; best on: {', '.join(wins)}" if wins else "")
        )
    return ScenarioComparison(
        columns=labels,
        metrics=tuple(rows),
        weights=weights,
        overall=overall,
        overall_winner=winner,
        reason=reason,
        method=METHOD,
        feie_years=_feie_years([r for _, r in entries]),
    )


def comparison_rows(c: ScenarioComparison) -> list[list[str]]:
    """The comparison as CSV rows: a header, one row per metric (plus its winners), and the
    overall score."""
    out = [["metric", "unit", "better", *c.columns, "winner"]]
    for m in c.metrics:
        out.append(
            [
                m.label.strip(),
                m.unit,
                m.better or "",
                *("" if v is None else str(v) for v in m.values),
                "; ".join(c.columns[i] for i in m.winners),
            ]
        )
    out.append(
        [
            "Overall weighted score",
            "score",
            "lower",
            *(str(x) for x in c.overall),
            c.columns[c.overall_winner] if c.overall_winner is not None else "",
        ]
    )
    return out


__all__ = [
    "METHOD",
    "AcaMetrics",
    "FeieCompareYear",
    "MetricRow",
    "ScenarioComparison",
    "aca_metrics",
    "compare_scenarios",
    "comparison_rows",
]
