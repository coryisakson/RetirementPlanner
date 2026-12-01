"""Monte Carlo, historical replay and stress-test requests and results (step 12).

Real values are start-year dollars: each path's nominal figure divided by that path's own price
index (`YearRow.deflator`). "Spending" is the spending strategy's amount (`base_spending`) less
any shortfall that year: what the portfolio and income actually funded.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated

from pydantic import Field

from planner_engine.markets.models import MAX_PATHS, MarketSettings, MonteCarloParameters
from planner_engine.projection.models import ProjectionResult
from planner_engine.tax.common import Frozen
from planner_engine.withdrawals.models import SpendingStrategy

PERCENTILES = (10, 25, 50, 75, 90)


class SimulationRequest(Frozen):
    """A run of the plan's market model. Unset fields come from the plan version."""

    market: MarketSettings | None = None
    strategy: SpendingStrategy | None = None
    # A second spending strategy on the same paths (paired comparison).
    compare_strategy: SpendingStrategy | None = None
    paths: Annotated[int, Field(ge=1, le=MAX_PATHS)] | None = None
    seed: Annotated[int, Field(ge=0, le=2**63 - 1)] | None = None
    stress: bool = True  # also run the stress scenarios (fixed paths)
    traced: tuple[Annotated[int, Field(ge=0, le=100)], ...] = (10, 50, 90)


class PathOutcome(Frozen):
    """One path, kept small: the per-year figures the bands need and the path's summary."""

    index: int
    label: str
    origin_year: int | None = None  # historical replay start year
    success: bool
    first_shortfall_year: int | None
    shortfall_years: int
    end_real: tuple[Decimal, ...]
    spending_real: tuple[Decimal, ...]
    strategy_years: int  # years the spending strategy ran (stability counts these)
    ending_balance_real: Decimal
    net_to_heirs_real: Decimal | None
    lifetime_federal_tax: Decimal
    lowest_spending_real: Decimal
    cut_years: int  # strategy years with real spending down more than 1% on the year before
    deepest_cut: Decimal  # the largest year-over-year real cut (0.10 = -10%)


class Percentiles(Frozen):
    p10: Decimal
    p25: Decimal
    p50: Decimal
    p75: Decimal
    p90: Decimal


class Band(Frozen):
    year: int
    p10: Decimal
    p25: Decimal
    p50: Decimal
    p75: Decimal
    p90: Decimal


class YearShare(Frozen):
    year: int
    share: Decimal  # of paths


class HistogramBin(Frozen):
    low: Decimal
    high: Decimal
    count: int


class SpendingStability(Frozen):
    share_of_paths_with_a_cut: Decimal
    mean_cut_years: Decimal
    deepest_cut: Decimal  # over all paths
    deepest_cut_p90: Decimal  # 90th percentile of each path's deepest cut
    lowest_spending_real: Decimal  # lowest funded real spend in any year of any path
    lowest_spending_real_p10: Decimal  # 10th percentile of each path's lowest real spend
    yearly_change: Percentiles  # year-over-year real change, pooled over strategy years
    explanation: str


class PathSummary(Frozen):
    index: int
    label: str
    origin_year: int | None
    success: bool
    first_shortfall_year: int | None
    ending_balance_real: Decimal
    lowest_spending_real: Decimal
    net_to_heirs_real: Decimal | None


class TracedPath(Frozen):
    """A path re-run in full for "show the math": the year table with every trace."""

    name: str  # "p10", "p50", "worst", ...
    index: int
    result: ProjectionResult


class StrategyRun(Frozen):
    strategy: SpendingStrategy
    description: str
    paths: int
    success_rate: Decimal
    balance_bands: tuple[Band, ...]  # real end-of-year balance
    spending_bands: tuple[Band, ...]  # real funded spending
    short_by_year: tuple[YearShare, ...]  # share of paths short in or before the year
    ending_balance: Percentiles
    ending_histogram: tuple[HistogramBin, ...]
    net_to_heirs: Percentiles | None  # None: not computed (no heirs, or a null value)
    lifetime_federal_tax: Percentiles
    stability: SpendingStability
    worst: PathSummary
    path_summaries: tuple[PathSummary, ...]
    traced: tuple[TracedPath, ...] = ()


class PairedComparison(Frozen):
    """Two spending strategies on identical paths: how often each succeeds where the other
    fails, and the per-path differences (B - A, real)."""

    a: str
    b: str
    both_succeed: int
    only_a: int
    only_b: int
    neither: int
    ending_balance_difference: Percentiles
    lowest_spending_difference: Percentiles
    explanation: str


class StressRow(Frozen):
    name: str
    label: str
    description: str
    success: bool
    first_shortfall_year: int | None
    shortfall_years: int
    ending_balance_real: Decimal
    lowest_spending_real: Decimal
    net_to_heirs_real: Decimal | None


class SimulationResult(Frozen):
    model: str
    market: MarketSettings
    seed: int
    paths_requested: int
    paths_completed: int
    truncated: bool  # stopped by the time bound: results cover the first `paths_completed`
    dataset: str | None  # source of historical data used, shown with every replay
    parameters: MonteCarloParameters | None  # lognormal: the parameters used
    start_year: int
    end_year: int
    main: StrategyRun
    comparison: StrategyRun | None = None
    paired: PairedComparison | None = None
    stress: tuple[StressRow, ...] = ()
    method: str
    runtime_seconds: Decimal | None = None  # filled in by the caller (the engine has no clock)
