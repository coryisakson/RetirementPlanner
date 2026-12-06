"""Inputs and outputs of the Roth-conversion optimizer (`planner_engine.optimize.roth`)."""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import Field

from planner_engine.projection.models import ProjectionSummary
from planner_engine.strategies.models import (
    FILL_LEVELS,
    ConversionLimits,
    FillLevel,
    StrategyPlan,
    WithdrawalStrategy,
)
from planner_engine.tax.common import ZERO, Frozen, TraceEntry

ConstraintKey = Literal["bracket", "irmaa", "aca_cliff", "aca_cap", "medicaid", "max_per_year"]


class OptimizerRequest(Frozen):
    """What to search and under which constraints.

    `limits` are the constraints (bracket top, IRMAA tier with the 2-year lookback, ACA cliff,
    Medicaid line, max per year, conversion tax from taxable only). Conversions are searched in
    `start_year`..`end_year` (default: the scenario start to the year before the later owner's
    first RMD year). The objective blends the lifetime cost (`ProjectionSummary.score`:
    federal tax + IRMAA - ACA credit + terminal tax + local net cost) with the after-tax ending
    balance: (1 - w) x cost - w x ending balance, w = `ending_value_weight`. w = 0 minimizes tax
    and cliff costs alone (nominal dollars: paying tax early can "save" tax and still leave the
    household poorer, flagged as `trade_off`); w = 1 maximizes the after-tax ending balance,
    which already nets every tax paid.
    """

    limits: ConversionLimits = ConversionLimits()
    start_year: int | None = None
    end_year: int | None = None
    ending_value_weight: Annotated[Decimal, Field(ge=0, le=1)] = ZERO
    # Step 11: the value the weight applies to: the after-tax ending balance (terminal rate), or
    # net to heirs after estate, inheritance and the heirs' own income tax (needs heirs entered;
    # falls back to the ending balance when the plan has none).
    value_measure: Literal["after_tax_ending_balance", "net_to_heirs"] = "after_tax_ending_balance"
    levels: tuple[FillLevel, ...] = FILL_LEVELS  # per-year fill levels searched (plus "none")
    optimize_claiming: bool = False
    claim_ages: tuple[Annotated[int, Field(ge=62, le=70)], ...] = (62, 67, 70)
    optimize_withdrawal: bool = False
    max_evaluations: Annotated[int, Field(ge=1, le=5000)] = 400
    max_passes: Annotated[int, Field(ge=0, le=10)] = 3


class Breach(Frozen):
    """A year where a constraint is not met in a projection."""

    year: int
    constraint: ConstraintKey
    label: str
    value: Decimal
    limit: Decimal
    conversion: Decimal  # converted that year
    # Also over in the plan without any conversions: not caused by conversions.
    unavoidable: bool = False


class Candidate(Frozen):
    """One plan the engine ran during the search."""

    label: str
    source: Literal["plan", "no_conversions", "uniform", "lever", "search"]
    objective: Decimal
    score: Decimal
    lifetime_federal_tax: Decimal
    lifetime_cliff_costs: Decimal
    lifetime_conversions: Decimal
    after_tax_ending_balance: Decimal
    shortfall_years: int
    feasible: bool
    net_to_heirs: Decimal | None = None
    infeasible_reason: str | None = None
    claim_ages: dict[str, int] | None = None
    withdrawal: WithdrawalStrategy | None = None


class ScheduleYear(Frozen):
    year: int
    action: str  # what the search set: "none", a fill level, or "fixed"
    conversion: Decimal  # nominal dollars converted
    conversion_real: Decimal  # start-year dollars
    deflator: Decimal  # nominal / deflator = start-year dollars
    before: Decimal  # converted that year in the plan as entered
    ordinary_taxable_income: Decimal
    taxable_income: Decimal
    irmaa_magi: Decimal
    aca_magi: Decimal
    federal_tax: Decimal
    marginal_rate: Decimal
    limits: dict[str, Decimal]  # constraint label -> the year's dollar limit
    trace: list[TraceEntry]  # the step's Roth conversion entry: the math of the amount


class OptimizerResult(Frozen):
    objective: str
    algorithm: str
    search_space: str
    limits_text: str
    request: OptimizerRequest
    years: tuple[int, ...]  # the conversion years searched
    schedule: tuple[ScheduleYear, ...]  # every projection year
    strategy: StrategyPlan  # "apply to plan": a fixed schedule with the limits kept
    claim_ages: dict[str, int] | None  # when claiming was searched: the ages chosen
    before: ProjectionSummary  # the plan as entered
    after: ProjectionSummary  # the re-verified run of `strategy`
    before_objective: Decimal
    after_objective: Decimal
    no_conversions: Candidate
    best_lever: Candidate | None  # best feasible 9a conversion policy under the same limits
    candidates: tuple[Candidate, ...]  # best first (top of the search)
    evaluations: int
    truncated: bool
    truncated_reason: str | None
    breaches: tuple[Breach, ...]  # in the re-verified run
    verified: bool  # no breach that the plan without conversions does not have too
    # The after-tax ending balance falls by more than the lifetime cost saved (against the plan
    # as entered): the schedule pays tax early and leaves less (step 9a trap).
    trade_off: bool
    reason: str
    runner_up: str | None
    score_gap: Decimal | None
    input_snapshot: dict[str, Any]
    input_hash: str


__all__ = [
    "Breach",
    "Candidate",
    "ConstraintKey",
    "OptimizerRequest",
    "OptimizerResult",
    "ScheduleYear",
]
