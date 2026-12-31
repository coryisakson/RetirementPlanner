"""Run a plan on many return paths and summarize the distribution (pure).

Each path is the full projection (`project`) on a `YearlyPath`: the same tax engine, cliffs,
RMDs and estate as the year table, so a path's numbers are exactly what the year table would
show on that path. Speed comes from (1) process-wide caches of projected rule years and of the
rule checks (projection/run.py, rules/requirements.py), (2) a compact `PathOutcome` per path
instead of the full result, and (3) the caller evaluating paths in parallel (`evaluate_many`;
the API uses a process pool). A tax-minimizing withdrawal search runs once on the fixed returns
and its chosen policy is used on every path.

Determinism: the paths depend only on the seed (markets/paths.py), each path's projection is
deterministic, and results are assembled in path order, so the same request gives the same
result however the paths were scheduled. A time bound may stop the run early: the result then
covers the first `paths_completed` paths and says so (`truncated`).
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from decimal import Decimal
from itertools import pairwise

from planner_engine.accounts.money import ZERO, cents
from planner_engine.markets.history import HistoricalSeries
from planner_engine.markets.models import MarketSettings
from planner_engine.markets.paths import (
    STRESS,
    STRESS_WINDOWS,
    default_parameters,
    model_paths,
    stress_path,
)
from planner_engine.markets.returns import YearlyPath
from planner_engine.projection import Scenario, project
from planner_engine.projection.models import ProjectionResult
from planner_engine.rules import TaxRules
from planner_engine.simulate.models import (
    Band,
    HistogramBin,
    PairedComparison,
    PathOutcome,
    PathSummary,
    Percentiles,
    SimulationRequest,
    SimulationResult,
    SpendingStability,
    StrategyRun,
    StressRow,
    TracedPath,
    YearShare,
)
from planner_engine.withdrawals.models import SpendingStrategy

CUT_THRESHOLD = Decimal("0.01")  # a real year-over-year drop above 1% counts as a cut
HISTOGRAM_BINS = 20
Q4 = Decimal("0.0001")

ShouldStop = Callable[[], bool]
Progress = Callable[[int, int], None]
# (scenario, rules, paths, should_stop, progress) -> outcomes for a prefix of `paths`, in order
EvaluateMany = Callable[
    [Scenario, Sequence[TaxRules], Sequence[YearlyPath], ShouldStop, Progress],
    list[PathOutcome],
]

METHOD = (
    "Each path runs the full projection (tax engine, cliffs, RMDs, estate) on that path's "
    "returns, inflation and exchange-rate changes. Success = no shortfall year. Bands are "
    "percentiles across paths in start-year dollars (each path deflated by its own inflation). "
    "Spending = the strategy's amount less any shortfall. A cut = real spending down more than "
    "1% on the year before (strategy years only). Same seed = same paths, so strategies run with "
    "one seed are compared path by path. Return and volatility parameters are assumptions, not "
    "forecasts."
)


ALT_NOTE_NOISE = (
    " Alternative holdings earn their assumption return (inflation + real return - holding cost) "
    "with independent annual noise at the preset volatility (mean preserved), not history."
)
ALT_NOTE_NO_HISTORY = (
    " Alternative holdings use assumptions, not history: each earns inflation + real return - "
    "holding cost every year."
)


def _alt_note(scenario: Scenario, model: str) -> str:
    if not any(p.account.kind == "alternative" for p in scenario.accounts):
        return ""
    return ALT_NOTE_NOISE if model == "lognormal" else ALT_NOTE_NO_HISTORY


def with_strategy(scenario: Scenario, strategy: SpendingStrategy) -> Scenario:
    spending = scenario.spending.model_copy(update={"strategy": strategy})
    return scenario.model_copy(update={"spending": spending})


def fixed_search(scenario: Scenario, rules: Sequence[TaxRules]) -> Scenario:
    """A tax-minimizing withdrawal search runs once (fixed returns); paths use its pick."""
    if scenario.strategy.withdrawal.kind != "tax_minimizing":
        return scenario
    base = project(scenario, rules)
    search = base.strategy_search
    assert search is not None
    chosen = next(c for c in search.candidates if c.label == search.chosen)
    return scenario.model_copy(update={"strategy": chosen.strategy})


def outcome(index: int, path: YearlyPath, res: ProjectionResult) -> PathOutcome:
    """Compact figures of one projected path."""
    end_real: list[Decimal] = []
    spend_real: list[Decimal] = []
    strategy_spend: list[Decimal] = []
    for r in res.rows:
        end_real.append(cents(r.end_total / r.deflator))
        funded = max(r.base_spending - r.shortfall, ZERO)
        s = cents(funded / r.deflator)
        spend_real.append(s)
        if r.spending_rule != "fixed":
            strategy_spend.append(s)
    series = strategy_spend or spend_real
    cuts = 0
    deepest = ZERO
    for prev, cur in pairwise(series):
        if prev > 0:
            change = (cur - prev) / prev
            if change < -CUT_THRESHOLD:
                cuts += 1
            deepest = max(deepest, -change)
    summary = res.summary
    return PathOutcome(
        index=index,
        label=path.label,
        origin_year=path.origin_year,
        success=not summary.shortfall_years,
        first_shortfall_year=summary.shortfall_years[0] if summary.shortfall_years else None,
        shortfall_years=len(summary.shortfall_years),
        end_real=tuple(end_real),
        spending_real=tuple(spend_real),
        strategy_years=len(strategy_spend),
        ending_balance_real=summary.ending_balance_real,
        net_to_heirs_real=summary.net_to_heirs_real,
        lifetime_federal_tax=summary.lifetime_federal_tax,
        lowest_spending_real=min(series) if series else ZERO,
        cut_years=cuts,
        deepest_cut=deepest.quantize(Q4),
    )


def evaluate_path(
    scenario: Scenario, rules: Sequence[TaxRules], index: int, path: YearlyPath
) -> PathOutcome:
    return outcome(index, path, project(scenario, rules, path))


def evaluate_serial(
    scenario: Scenario,
    rules: Sequence[TaxRules],
    paths: Sequence[YearlyPath],
    should_stop: ShouldStop,
    progress: Progress,
) -> list[PathOutcome]:
    out: list[PathOutcome] = []
    for i, p in enumerate(paths):
        if should_stop():
            break
        out.append(evaluate_path(scenario, rules, i, p))
        progress(len(out), len(paths))
    return out


# --- statistics -----------------------------------------------------------------------------------


def percentile(sorted_values: Sequence[Decimal], p: int) -> Decimal:
    """Linear interpolation between closest ranks (p in 0..100) of sorted values."""
    if not sorted_values:
        raise ValueError("no values")
    pos = Decimal(p) / 100 * (len(sorted_values) - 1)
    lo = int(pos)
    hi = min(lo + 1, len(sorted_values) - 1)
    frac = pos - lo
    return sorted_values[lo] + (sorted_values[hi] - sorted_values[lo]) * frac


def percentiles(values: Sequence[Decimal], q: Decimal = Decimal("0.01")) -> Percentiles:
    v = sorted(values)
    return Percentiles(
        p10=percentile(v, 10).quantize(q),
        p25=percentile(v, 25).quantize(q),
        p50=percentile(v, 50).quantize(q),
        p75=percentile(v, 75).quantize(q),
        p90=percentile(v, 90).quantize(q),
    )


def _bands(start_year: int, columns: Sequence[Sequence[Decimal]]) -> tuple[Band, ...]:
    out: list[Band] = []
    for k in range(len(columns[0])):
        p = percentiles([c[k] for c in columns])
        out.append(Band(year=start_year + k, **p.model_dump()))
    return tuple(out)


def _histogram(values: Sequence[Decimal]) -> tuple[HistogramBin, ...]:
    lo, hi = min(values), max(values)
    if lo == hi:
        return (HistogramBin(low=lo, high=hi, count=len(values)),)
    width = (hi - lo) / HISTOGRAM_BINS
    counts = [0] * HISTOGRAM_BINS
    for v in values:
        counts[min(int((v - lo) / width), HISTOGRAM_BINS - 1)] += 1
    return tuple(
        HistogramBin(low=cents(lo + width * i), high=cents(lo + width * (i + 1)), count=counts[i])
        for i in range(HISTOGRAM_BINS)
    )


def _summary(o: PathOutcome) -> PathSummary:
    return PathSummary(
        index=o.index,
        label=o.label,
        origin_year=o.origin_year,
        success=o.success,
        first_shortfall_year=o.first_shortfall_year,
        ending_balance_real=o.ending_balance_real,
        lowest_spending_real=o.lowest_spending_real,
        net_to_heirs_real=o.net_to_heirs_real,
    )


def worst_key(o: PathOutcome) -> tuple[bool, int, Decimal, int]:
    """Worst first: failed, earliest shortfall, lowest ending balance."""
    return (o.success, o.first_shortfall_year or 10**6, o.ending_balance_real, o.index)


def _stability(outcomes: Sequence[PathOutcome]) -> SpendingStability:
    changes: list[Decimal] = []
    for o in outcomes:
        s = o.spending_real[len(o.spending_real) - o.strategy_years :] or o.spending_real
        changes.extend(((cur - prev) / prev) for prev, cur in pairwise(s) if prev > 0)
    n = len(outcomes)
    return SpendingStability(
        share_of_paths_with_a_cut=(Decimal(sum(1 for o in outcomes if o.cut_years)) / n).quantize(
            Q4
        ),
        mean_cut_years=(Decimal(sum(o.cut_years for o in outcomes)) / n).quantize(Decimal("0.01")),
        deepest_cut=max(o.deepest_cut for o in outcomes),
        deepest_cut_p90=percentile(sorted(o.deepest_cut for o in outcomes), 90).quantize(Q4),
        lowest_spending_real=min(o.lowest_spending_real for o in outcomes),
        lowest_spending_real_p10=percentile(
            sorted(o.lowest_spending_real for o in outcomes), 10
        ).quantize(Decimal("0.01")),
        yearly_change=percentiles(changes or [ZERO], Q4),
        explanation=(
            "Year-over-year change in real funded spending during the strategy years; a cut is a "
            "drop of more than 1%. Lowest spending is the smallest real amount in any year."
        ),
    )


def summarize(
    strategy: SpendingStrategy, start_year: int, outcomes: Sequence[PathOutcome]
) -> StrategyRun:
    if not outcomes:
        raise ValueError("no paths finished before the time limit; allow more time or fewer paths")
    n = len(outcomes)
    years = len(outcomes[0].end_real)
    short = []
    for k in range(years):
        y = start_year + k
        hit = sum(
            1
            for o in outcomes
            if o.first_shortfall_year is not None and o.first_shortfall_year <= y
        )
        short.append(YearShare(year=y, share=(Decimal(hit) / n).quantize(Q4)))
    heirs = [o.net_to_heirs_real for o in outcomes]
    known = [h for h in heirs if h is not None]
    ordered = sorted(outcomes, key=worst_key)
    return StrategyRun(
        strategy=strategy,
        description=strategy.describe(),
        paths=n,
        success_rate=(Decimal(sum(1 for o in outcomes if o.success)) / n).quantize(Q4),
        balance_bands=_bands(start_year, [o.end_real for o in outcomes]),
        spending_bands=_bands(start_year, [o.spending_real for o in outcomes]),
        short_by_year=tuple(short),
        ending_balance=percentiles([o.ending_balance_real for o in outcomes]),
        ending_histogram=_histogram([o.ending_balance_real for o in outcomes]),
        net_to_heirs=percentiles(known) if len(known) == n else None,
        lifetime_federal_tax=percentiles([o.lifetime_federal_tax for o in outcomes]),
        stability=_stability(outcomes),
        worst=_summary(ordered[0]),
        path_summaries=tuple(_summary(o) for o in outcomes),
    )


def pick_traced(outcomes: Sequence[PathOutcome], traced: Sequence[int]) -> list[tuple[str, int]]:
    """(name, path index) for each requested percentile of the ending balance, and the worst."""
    by_end = sorted(outcomes, key=lambda o: (o.ending_balance_real, o.index))
    out: list[tuple[str, int]] = []
    for p in traced:
        rank = round(p / 100 * (len(by_end) - 1))
        out.append((f"p{p}", by_end[rank].index))
    out.append(("worst", min(outcomes, key=worst_key).index))
    return out


def paired(
    a: StrategyRun, b: StrategyRun, oa: Sequence[PathOutcome], ob: Sequence[PathOutcome]
) -> PairedComparison:
    n = min(len(oa), len(ob))
    pairs = list(zip(oa[:n], ob[:n], strict=True))
    return PairedComparison(
        a=a.description,
        b=b.description,
        both_succeed=sum(1 for x, y in pairs if x.success and y.success),
        only_a=sum(1 for x, y in pairs if x.success and not y.success),
        only_b=sum(1 for x, y in pairs if y.success and not x.success),
        neither=sum(1 for x, y in pairs if not x.success and not y.success),
        ending_balance_difference=percentiles(
            [y.ending_balance_real - x.ending_balance_real for x, y in pairs]
        ),
        lowest_spending_difference=percentiles(
            [y.lowest_spending_real - x.lowest_spending_real for x, y in pairs]
        ),
        explanation=(
            "Both strategies ran on the same paths (same seed): each path is compared with "
            "itself. Differences are B - A in start-year dollars."
        ),
    )


# --- the run --------------------------------------------------------------------------------------


def build_paths(
    scenario: Scenario, market: MarketSettings, history: HistoricalSeries
) -> list[YearlyPath]:
    years = scenario.horizon_end - scenario.start_year + 1
    if market.model == "fixed":
        raise ValueError(
            "the market model is 'fixed': pick lognormal, bootstrap or historical to run paths"
        )
    if market.model == "stress":
        return stress_paths(scenario, market, history)
    return model_paths(market, history, scenario.start_year, years)


def stress_paths(
    scenario: Scenario, market: MarketSettings, history: HistoricalSeries
) -> list[YearlyPath]:
    years = scenario.horizon_end - scenario.start_year + 1
    a = scenario.assumptions
    return [
        stress_path(name, history, a.returns, a.inflation, scenario.start_year, years)
        for name in market.stress
    ]


def simulate(
    scenario: Scenario,
    rules: Sequence[TaxRules],
    history: HistoricalSeries,
    request: SimulationRequest,
    *,
    evaluate_many: EvaluateMany = evaluate_serial,
    should_stop: ShouldStop = lambda: False,
    progress: Progress = lambda done, total: None,
) -> SimulationResult:
    """Run the request's market model (and stress tests) on `scenario`."""
    market = request.market or scenario.market
    update: dict[str, object] = {}
    if request.paths is not None:
        update["paths"] = request.paths
    if request.seed is not None:
        update["seed"] = request.seed
    market = market.model_copy(update=update) if update else market
    strategy = request.strategy or scenario.spending.strategy
    base = fixed_search(
        with_strategy(scenario.model_copy(update={"market": market}), strategy), rules
    )
    paths = build_paths(base, market, history)
    runs = [(strategy, base)]
    if request.compare_strategy is not None:
        runs.append((request.compare_strategy, with_strategy(base, request.compare_strategy)))
    total = len(paths) * len(runs)
    done_before = [0]

    def prog(done: int, _n: int) -> None:
        progress(done_before[0] + done, total)

    results: list[tuple[StrategyRun, list[PathOutcome], Scenario]] = []
    for strat, sc in runs:
        # Paired: the second strategy runs only the paths the first one finished.
        todo = paths[: len(results[0][1])] if results else paths
        outs = evaluate_many(sc, rules, todo, should_stop, prog)
        done_before[0] += len(paths)
        run = summarize(strat, scenario.start_year, outs)
        traced = tuple(
            TracedPath(name=name, index=i, result=project(sc, rules, paths[i]))
            for name, i in pick_traced(outs, request.traced)
        )
        results.append((run.model_copy(update={"traced": traced}), list(outs), sc))
    completed = len(results[-1][1])
    if len(results) == 2 and len(results[0][1]) > completed:
        first, outs0, sc0 = results[0]
        outs0 = outs0[:completed]
        results[0] = (
            summarize(first.strategy, scenario.start_year, outs0).model_copy(
                update={"traced": first.traced}
            ),
            outs0,
            sc0,
        )
    stress: list[StressRow] = []
    if request.stress and market.model != "stress":
        for name, p in zip(market.stress, stress_paths(base, market, history), strict=True):
            if should_stop():
                break
            o = evaluate_path(base, rules, 0, p)
            label, description = STRESS[name]
            stress.append(
                StressRow(
                    name=name,
                    label=label,
                    description=description,
                    success=o.success,
                    first_shortfall_year=o.first_shortfall_year,
                    shortfall_years=o.shortfall_years,
                    ending_balance_real=o.ending_balance_real,
                    lowest_spending_real=o.lowest_spending_real,
                    net_to_heirs_real=o.net_to_heirs_real,
                )
            )
    parameters = None
    if market.model == "lognormal":
        parameters = market.parameters or default_parameters(history)
    from_dataset = market.model in ("bootstrap", "historical", "stress") or (
        market.model == "lognormal" and market.parameters is None
    )
    if stress and any(n in STRESS_WINDOWS for n in market.stress):
        from_dataset = True
    main = results[0][0]
    comparison = results[1][0] if len(results) == 2 else None
    return SimulationResult(
        model=market.model,
        market=market,
        seed=market.seed,
        paths_requested=len(paths),
        paths_completed=completed,
        truncated=completed < len(paths),
        dataset=history.source if from_dataset else None,
        parameters=parameters,
        start_year=scenario.start_year,
        end_year=scenario.horizon_end,
        main=main,
        comparison=comparison,
        paired=paired(main, comparison, results[0][1], results[1][1]) if comparison else None,
        stress=tuple(stress),
        method=METHOD + _alt_note(scenario, market.model),
    )
