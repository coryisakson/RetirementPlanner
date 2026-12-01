"""Requests and results of the recommendation engine (step 12b)."""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import Field

from planner_engine.markets.models import MarketSettings
from planner_engine.projection.models import RecommendationWeights
from planner_engine.recommend.score import Metrics
from planner_engine.tax.common import Frozen, TraceEntry

Section = Literal["working", "retirement"]
DecisionStatus = Literal["searched", "not_applicable", "not_searched"]


class RecommendRequest(Frozen):
    """A recommendation run. Unset fields come from the version's `recommendation` settings and
    market model."""

    weights: RecommendationWeights | None = None
    min_success_rate: Annotated[Decimal, Field(ge=0, le=1)] | None = None
    market: MarketSettings | None = None
    paths: Annotated[int, Field(ge=1, le=2000)] | None = None
    seed: Annotated[int, Field(ge=0, le=2**63 - 1)] | None = None
    passes: Annotated[int, Field(ge=1, le=3)] = 1  # coordinate-search sweeps over the decisions
    max_candidates: Annotated[int, Field(ge=1, le=2000)] = 400  # projections of candidates


class Candidate(Frozen):
    """One candidate the engine ran on the shared paths."""

    key: str  # unique in the run: "<decision>=<value id>"
    decision: str
    label: str
    value: Any  # the setting, for display and diffs
    order: int  # listing order in the decision (0 = the setting as entered)
    as_entered: bool
    scenario_hash: str
    paths_hash: str  # hash of the path set it ran on (identical for every candidate)
    metrics: Metrics
    normalised: dict[str, Decimal]
    contributions: dict[str, Decimal]
    score: Decimal
    feasible: bool
    rank: int = 0


class Decision(Frozen):
    key: str  # e.g. "roth_split:alex-401k", "withdrawal:us-id-mccall"
    section: Section
    location_id: str | None = None  # retirement decisions scoped to (or shown at) a location
    title: str
    status: DecisionStatus
    not_applicable: str | None = None  # why there are no candidates
    as_entered: str = ""  # label of the plan's own setting
    chosen: str | None = None  # candidate key
    chosen_label: str | None = None
    chosen_value: Any = None
    changed: bool = False  # chosen differs from the setting as entered
    runner_up: str | None = None
    runner_up_label: str | None = None
    score_gap: Decimal | None = None  # winner - runner-up
    relative_gap: Decimal | None = None  # gap / |runner-up score|
    close_call: bool = False
    reason: str = ""
    candidates: tuple[Candidate, ...] = ()  # ranked, best first
    grid: str = ""  # the candidate grid, documented


class TargetLine(Frozen):
    key: str
    label: str
    value: Decimal | None = None
    note: str = ""


class BridgeTarget(Frozen):
    """Brokerage (and cash) needed at the retirement date to fund the years until retirement
    money can be drawn without the 10% additional tax."""

    needed: bool
    first_retired_year: int | None
    access_year: int | None  # first year someone with retirement money is 59½ on January 1
    years: tuple[int, ...]
    need_real: Decimal  # start-year dollars
    available_real: Decimal  # taxable + cash at the end of the last working year, start-year $
    shortfall_real: Decimal  # need - available, when positive
    penalty_years: tuple[int, ...]  # years the chosen plan pays the 10% additional tax
    explanation: str
    trace: tuple[TargetLine, ...] = ()


class CliffTarget(Frozen):
    key: str  # aca_cliff, irmaa_1, medicaid, health_contributions
    label: str
    years: tuple[int, ...]
    limit_note: str
    min_headroom: Decimal | None  # smallest (limit - MAGI) over the years; negative: over
    over_years: tuple[int, ...]
    amount: Decimal | None = None  # e.g. health contributions paid (USD) for that location


class LocationRecommendation(Frozen):
    location_id: str | None
    name: str
    currency: str
    first_year: int
    last_year: int
    us_resident: bool
    decisions: tuple[Decision, ...]
    spending_settings: tuple[TargetLine, ...]  # the chosen strategy in the local currency
    cliff_targets: tuple[CliffTarget, ...]
    notes: tuple[str, ...] = ()


class WorkingRecommendation(Frozen):
    decisions: tuple[Decision, ...]
    bridge: BridgeTarget
    notes: tuple[str, ...] = ()


class InputSnapshot(Frozen):
    scenario_hash: str
    scenario: dict[str, Any]
    rules_years: tuple[str, ...]  # "2026 verified", ...
    seed: int
    market_model: str
    paths: int
    paths_hash: str
    weights: RecommendationWeights
    min_success_rate: Decimal | None
    passes: int


class RecommendationResult(Frozen):
    method: str
    algorithm: str
    snapshot: InputSnapshot
    scale: Decimal  # the dollar scale S of the normalisation
    reference: Metrics  # the plan as entered
    recommended: Metrics  # the plan with every recommendation applied
    reference_score: Decimal
    recommended_score: Decimal
    working: WorkingRecommendation
    retirement: tuple[LocationRecommendation, ...]
    recommended_scenario: dict[str, Any]  # "apply as new version"
    recommended_hash: str
    changes: tuple[str, ...]  # one line per decision whose setting changes
    evaluations: int  # candidate runs (each on every path)
    projections: int  # path projections
    truncated: bool
    truncated_reason: str | None = None
    disclaimer: str = "Planning estimates, not personalised financial advice."
    trace: tuple[TraceEntry, ...] = ()
    runtime_seconds: Decimal | None = None  # filled in by the caller


class DecisionChange(Frozen):
    key: str
    title: str
    old: str | None
    new: str | None
    old_score: Decimal | None
    new_score: Decimal | None
    changed: bool


class RecommendationDiff(Frozen):
    older: str  # labels of the two runs
    newer: str
    inputs_changed: bool
    weights_changed: bool
    seed_changed: bool
    decisions: tuple[DecisionChange, ...]
    score_change: Decimal  # recommended score, newer - older
    summary: str


__all__ = [
    "BridgeTarget",
    "Candidate",
    "CliffTarget",
    "Decision",
    "DecisionChange",
    "InputSnapshot",
    "LocationRecommendation",
    "RecommendRequest",
    "RecommendationDiff",
    "RecommendationResult",
    "TargetLine",
    "WorkingRecommendation",
]
