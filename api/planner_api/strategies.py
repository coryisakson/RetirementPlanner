"""Strategy routes: list the strategies, run a scenario with a strategy, compare two strategies,
the lever analysis and the Social Security claiming comparison.

The `/api/strategies/*` routes run unsaved inputs and store nothing. The `/api/plans/.../levers`
and `/social-security` routes run a saved version and store the analysis (ranked candidates,
recommendation with reason, runner-up and score gap, input snapshot) in `analysis_run`; GET
returns the latest stored one for the current engine and rule files.
"""

from __future__ import annotations

import json
from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select

from planner_api.db.models import AnalysisRun
from planner_api.plans import Db, _stored_scenario, _version
from planner_api.projection import call_engine, rules_dir, rules_hash, verified_rules
from planner_engine import engine_version
from planner_engine.projection import ProjectionResult, Scenario, project
from planner_engine.projection.models import LawScenario, ProjectionSummary
from planner_engine.recommend.compare import AcaMetrics, aca_metrics
from planner_engine.recommend.early_claim import EarlyClaimComparison, compare_early_claim
from planner_engine.recommend.levers import (
    ClaimingComparison,
    LeverAnalysis,
    analyze_levers,
    compare_claiming,
    snapshot,
)
from planner_engine.recommend.search import OBJECTIVE, SEARCH_SPACE
from planner_engine.recommend.timelines import (
    TimelineCandidate,
    TimelineComparison,
    compare_timelines,
)
from planner_engine.strategies.models import (
    BRACKET_CEILINGS,
    CEILING_LABELS,
    THRESHOLD_LABELS,
    WITHDRAWAL_LABELS,
    StrategyPlan,
)
from planner_engine.strategies.presets import PRESETS, StrategyPreset

router = APIRouter(prefix="/api/strategies", tags=["strategies"])
saved_router = APIRouter(prefix="/api/plans", tags=["strategies"])

AnalysisKind = Literal["levers", "social_security", "timelines"]


class Option(BaseModel):
    key: str
    label: str


class StrategyCatalog(BaseModel):
    withdrawal: list[Option]
    ceilings: list[Option]
    conversion_kinds: list[Option]
    thresholds: list[Option]
    presets: list[StrategyPreset]
    objective: str
    search_space: str


class RunBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: Scenario
    strategy: StrategyPlan | None = None  # default: the scenario's own


class CompareBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: Scenario
    a: StrategyPlan
    b: StrategyPlan
    # Per-side law overrides, merged onto the scenario's law (see `compare_strategies`).
    law_a: LawScenario | None = None
    law_b: LawScenario | None = None


class CompareSide(BaseModel):
    strategy: StrategyPlan
    summary: ProjectionSummary
    chosen: str | None  # tax-minimizing: the candidate it kept
    aca: AcaMetrics | None = None  # ACA credit, cliff loss, over-cap years, conversion split


class CompareOut(BaseModel):
    a: CompareSide
    b: CompareSide
    score_difference: str  # b - a (negative: b costs less)
    better: Literal["a", "b", "same"]


class ScenarioBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: Scenario


def _rules() -> Any:
    return verified_rules(rules_dir())


@router.get("", response_model=StrategyCatalog)
def list_strategies() -> StrategyCatalog:
    return StrategyCatalog(
        withdrawal=[Option(key=k, label=v) for k, v in WITHDRAWAL_LABELS.items()],
        ceilings=[Option(key=k, label=CEILING_LABELS[k]) for k in BRACKET_CEILINGS],
        conversion_kinds=[
            Option(key="none", label="No Roth conversions"),
            Option(key="fixed", label="Fixed amount a year (today's dollars)"),
            Option(key="fill_to_bracket", label="Fill to a bracket"),
            Option(key="fill_to_threshold", label="Fill to a threshold"),
        ],
        thresholds=[Option(key=k, label=v) for k, v in THRESHOLD_LABELS.items()],
        presets=list(PRESETS),
        objective=OBJECTIVE,
        search_space=SEARCH_SPACE,
    )


@router.post("/run", response_model=ProjectionResult)
def run_strategy(body: RunBody) -> ProjectionResult:
    s = body.scenario
    if body.strategy is not None:
        s = s.model_copy(update={"strategy": body.strategy})
    return call_engine(lambda: project(s, _rules()))


@router.post("/compare", response_model=CompareOut)
def compare_strategies(body: CompareBody) -> CompareOut:
    """Project the same scenario under strategy `a` and strategy `b`.

    `law_a` / `law_b` override the scenario's law flags for that side only. Only the override's
    non-None fields are merged, so an override can turn a flag ON but a `None` never switches a
    base flag OFF.
    """

    def side(strategy: StrategyPlan, law: LawScenario | None) -> CompareSide:
        s = body.scenario.model_copy(update={"strategy": strategy})
        if law is not None:
            fields = {k: v for k, v in law.model_dump().items() if v is not None}
            s = s.model_copy(update={"law": s.law.model_copy(update=fields)})
        r = call_engine(lambda: project(s, _rules()))
        return CompareSide(
            strategy=strategy,
            summary=r.summary,
            chosen=r.strategy_search.chosen if r.strategy_search else None,
            aca=aca_metrics(r),
        )

    a, b = side(body.a, body.law_a), side(body.b, body.law_b)
    diff = b.summary.score - a.summary.score
    return CompareOut(
        a=a,
        b=b,
        score_difference=str(diff),
        better="same" if diff == 0 else ("b" if diff < 0 else "a"),
    )


@router.post("/levers", response_model=LeverAnalysis)
def run_levers(body: ScenarioBody) -> LeverAnalysis:
    return call_engine(lambda: analyze_levers(body.scenario, _rules()))


class TimelinesBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: Scenario
    # None: the plan's own timeline and each of its profiles for the whole horizon.
    candidates: list[TimelineCandidate] | None = None


@router.post("/timelines", response_model=TimelineComparison)
def run_timelines(body: TimelinesBody) -> TimelineComparison:
    return call_engine(lambda: compare_timelines(body.scenario, _rules(), body.candidates))


@router.post("/social-security", response_model=ClaimingComparison)
def run_claiming(body: ScenarioBody) -> ClaimingComparison:
    return call_engine(lambda: compare_claiming(body.scenario, _rules()))


@router.post("/early-claim-compare", response_model=EarlyClaimComparison)
def run_early_claim_compare(body: ScenarioBody) -> EarlyClaimComparison:
    """Baseline (the plan's own claim ages, benefit spent) against claiming at 62 and investing the
    net benefit in the brokerage account: total portfolio at the primary person's 75, 85 and 95,
    year by year, and the breakeven age. Runs the unsaved scenario given; stores nothing (there is
    no stored-version variant: the two runs take seconds, so the UI just re-runs them)."""
    return call_engine(lambda: compare_early_claim(body.scenario, _rules()))


# --- stored analyses of saved versions -----------------------------------------------------------


def _analysis(kind: AnalysisKind, scenario: Scenario) -> str:
    if kind == "levers":
        return call_engine(lambda: analyze_levers(scenario, _rules())).model_dump_json()
    if kind == "timelines":
        return call_engine(lambda: compare_timelines(scenario, _rules())).model_dump_json()
    return call_engine(lambda: compare_claiming(scenario, _rules())).model_dump_json()


def _store(db: Db, plan_id: int, number: int, kind: AnalysisKind) -> str:
    with db.begin():
        v = _version(db, plan_id, number)
        scenario = Scenario.model_validate(_stored_scenario(v))
        text = _analysis(kind, scenario)
        db.add(
            AnalysisRun(
                version_id=v.id,
                kind=kind,
                input_hash=snapshot(scenario)[1],
                engine_version=engine_version(),
                rules_hash=rules_hash(rules_dir()),
                result_json=text,
            )
        )
    return text


def _latest(db: Db, plan_id: int, number: int, kind: AnalysisKind) -> str:
    with db.begin():
        v = _version(db, plan_id, number)
        text = db.scalar(
            select(AnalysisRun.result_json)
            .where(
                AnalysisRun.version_id == v.id,
                AnalysisRun.kind == kind,
                AnalysisRun.engine_version == engine_version(),
                AnalysisRun.rules_hash == rules_hash(rules_dir()),
            )
            .order_by(AnalysisRun.id.desc())
            .limit(1)
        )
    if text is None:
        raise HTTPException(status_code=404, detail=f"no stored {kind} analysis for this version")
    return text


@saved_router.post(
    "/{plan_id}/versions/{number}/levers", response_model=LeverAnalysis, status_code=201
)
def store_levers(plan_id: int, number: int, db: Db) -> Any:
    return json.loads(_store(db, plan_id, number, "levers"))


@saved_router.get("/{plan_id}/versions/{number}/levers", response_model=LeverAnalysis)
def get_levers(plan_id: int, number: int, db: Db) -> Any:
    return json.loads(_latest(db, plan_id, number, "levers"))


@saved_router.post(
    "/{plan_id}/versions/{number}/social-security",
    response_model=ClaimingComparison,
    status_code=201,
)
def store_claiming(plan_id: int, number: int, db: Db) -> Any:
    return json.loads(_store(db, plan_id, number, "social_security"))


@saved_router.get("/{plan_id}/versions/{number}/social-security", response_model=ClaimingComparison)
def get_claiming(plan_id: int, number: int, db: Db) -> Any:
    return json.loads(_latest(db, plan_id, number, "social_security"))


@saved_router.post(
    "/{plan_id}/versions/{number}/timelines",
    response_model=TimelineComparison,
    status_code=201,
)
def store_timelines(plan_id: int, number: int, db: Db) -> Any:
    return json.loads(_store(db, plan_id, number, "timelines"))


@saved_router.get("/{plan_id}/versions/{number}/timelines", response_model=TimelineComparison)
def get_timelines(plan_id: int, number: int, db: Db) -> Any:
    return json.loads(_latest(db, plan_id, number, "timelines"))
