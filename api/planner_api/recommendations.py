"""Recommendation runs (step 12b).

`POST /api/plans/{id}/versions/{n}/recommend` stores a run and executes the engine's
`recommend` in a background thread, like the optimizer and Monte Carlo jobs. Candidates are
evaluated on one shared path set in a process pool kept for the whole run
(`SIMULATION_WORKERS`; 1 = in the thread). `RECOMMEND_MAX_SECONDS` (default 3600) is a runaway
safety net, not a budget: a default search (at most 400 candidates) finishes well inside it. The
search also stops on `POST /api/recommend/jobs/{id}/stop`; either way the partial result is
stored with the `truncated` flag. Starting a run for a version that already has one going returns
that run. Poll `GET /api/recommend/jobs/{id}` (or pass `?wait=<seconds>`). A run left going by a
restart reads as failed ("interrupted").

Every run is a new row, so after any input or weight change the earlier runs stay listed with
their snapshots (`GET /api/plans/{id}/recommendations`, newest first, across the plan's
versions). `GET .../diff` compares a run with the plan's run before it (or `?against=`),
decision by decision. `POST /api/recommend/jobs/{id}/apply` saves a NEW version with the
recommended settings (and the run's weights); the version the run used is never changed.
"""

from __future__ import annotations

import json
import math
import os
import threading
import time
from collections.abc import Sequence
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime
from decimal import Decimal
from multiprocessing import get_context
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from planner_api.candidate_store import DbCandidateStore
from planner_api.db.models import PlanVersion, RecommendationRun, utcnow
from planner_api.plans import (
    ApplyBody,
    Db,
    VersionDetail,
    _plan,
    _stored_scenario,
    _version,
    _version_detail,
    add_version,
)
from planner_api.pool import PoolError, WorkerFailure, guarded, results_of, workers
from planner_api.projection import rules_dir, rules_hash, verified_rules
from planner_api.projection_cache import canonical_scenario_json
from planner_api.simulation import history
from planner_engine import engine_version
from planner_engine.markets.returns import YearlyPath
from planner_engine.projection import Scenario
from planner_engine.projection.models import WEIGHT_PRESETS, RecommendationWeights
from planner_engine.recommend.advisor import diff_recommendations, recommend, serial_evaluator
from planner_engine.recommend.levers import snapshot
from planner_engine.recommend.models import (
    InputSnapshot,
    RecommendationDiff,
    RecommendationResult,
    RecommendRequest,
)
from planner_engine.rules import RulesBlockedError, TaxRules
from planner_engine.simulate.models import PathOutcome
from planner_engine.simulate.run import evaluate_path

router = APIRouter(prefix="/api", tags=["recommendations"])

# 400 candidates (the `max_candidates` default) at the ~8 s per candidate measured on 2 workers and
# 100 paths is ~3300 s; the net sits just above that.
DEFAULT_MAX_SECONDS = 3600
STOPPED_REASON = "you stopped the search"
_active: set[int] = set()
_stops: dict[int, threading.Event] = {}
_done: dict[int, threading.Event] = {}
_lock = threading.Lock()


def max_seconds() -> float:
    return float(os.environ.get("RECOMMEND_MAX_SECONDS", DEFAULT_MAX_SECONDS))


# --- parallel candidate evaluation ----------------------------------------------------------------

_worker: dict[str, Any] = {}


def _init_worker(paths: list[YearlyPath], rules_path: str) -> None:
    # A failure here is kept and returned by every task (a raising initializer breaks the pool).
    def load() -> None:
        _worker["paths"] = paths
        _worker["rules"] = verified_rules(Path(rules_path))
        _worker["scenario"] = (None, None)

    _worker["failure"] = guarded(load)


def _run_slice(scenario_json: str, start: int, end: int) -> list[PathOutcome] | WorkerFailure:
    failure = _worker.get("failure")
    if isinstance(failure, WorkerFailure):
        return failure

    def run() -> list[PathOutcome]:
        key, scenario = _worker["scenario"]
        if key != scenario_json:
            scenario = Scenario.model_validate_json(scenario_json)
            _worker["scenario"] = (scenario_json, scenario)
        paths, rules = _worker["paths"], _worker["rules"]
        return [evaluate_path(scenario, rules, i, paths[i]) for i in range(start, end)]

    return guarded(run)


class PoolEvaluator:
    """Evaluates candidates on the run's shared paths in one process pool, created on the first
    call with those paths and kept until `close`. Every call must pass the same path list."""

    def __init__(self, rules: Sequence[TaxRules], n_workers: int) -> None:
        self.rules = rules
        self.n = n_workers
        self.pool: ProcessPoolExecutor | None = None
        self.paths: Sequence[YearlyPath] | None = None

    def __call__(self, scenario: Scenario, paths: Sequence[YearlyPath]) -> list[PathOutcome]:
        if self.n <= 1 or len(paths) < 2:
            return serial_evaluator(self.rules)(scenario, paths)
        if self.pool is None:
            self.paths = paths
            self.pool = ProcessPoolExecutor(
                max_workers=self.n,
                mp_context=get_context("spawn"),
                initializer=_init_worker,
                initargs=(list(paths), str(rules_dir())),
            )
        if paths is not self.paths:
            raise RuntimeError("every candidate must run on the run's shared paths")
        size = max(1, math.ceil(len(paths) / (self.n * 2)))
        text = scenario.model_dump_json()
        futures = [
            self.pool.submit(_run_slice, text, s, min(s + size, len(paths)))
            for s in range(0, len(paths), size)
        ]
        try:
            return results_of(futures, self.n)
        except Exception:
            self.close()
            raise

    def close(self) -> None:
        if self.pool is not None:
            self.pool.shutdown(wait=False, cancel_futures=True)
            self.pool = None


# --- runs -----------------------------------------------------------------------------------------


class RunOut(BaseModel):
    id: int
    plan_id: int
    version: int
    status: Literal["queued", "running", "done", "failed"]
    seed: int
    weights: RecommendationWeights
    evaluations: int
    max_evaluations: int
    score: str | None
    truncated: bool
    created_at: datetime
    finished_at: datetime | None
    error: str | None
    applied_version: int | None
    input_hash: str
    rules_hash: str
    engine_version: str
    request: dict[str, Any]
    changes: list[str] = []
    result: RecommendationResult | None = None


class SnapshotOut(BaseModel):
    run: int
    plan_id: int
    version: int
    engine_version: str
    rules_hash: str
    snapshot: InputSnapshot


def _run_out(run: RecommendationRun, v: PlanVersion, *, with_result: bool) -> RunOut:
    result = RecommendationResult.model_validate_json(run.result_json) if run.result_json else None
    return RunOut(
        id=run.id,
        plan_id=v.plan_id,
        version=v.number,
        status=run.status,  # type: ignore[arg-type]
        seed=run.seed,
        weights=RecommendationWeights.model_validate_json(run.weights_json),
        evaluations=run.evaluations,
        max_evaluations=run.max_evaluations,
        score=run.score,
        truncated=run.truncated,
        created_at=run.created_at,
        finished_at=run.finished_at,
        error=run.error,
        applied_version=run.applied_version,
        input_hash=run.input_hash,
        rules_hash=run.rules_hash,
        engine_version=run.engine_version,
        request=json.loads(run.request_json),
        changes=list(result.changes) if result is not None else [],
        result=result if with_result else None,
    )


def _execute(
    sessions: sessionmaker[Session], run_id: int, scenario: Scenario, req: RecommendRequest
) -> None:
    started = time.monotonic()
    deadline = started + max_seconds()
    last = [0.0]
    stop = _stops.setdefault(run_id, threading.Event())

    def update(**values: Any) -> None:
        with sessions() as db, db.begin():
            run = db.get(RecommendationRun, run_id)
            if run is not None:
                for k, val in values.items():
                    setattr(run, k, val)

    def progress(done: int, total: int) -> None:
        now = time.monotonic()
        if now - last[0] < 0.5:
            return
        last[0] = now
        update(evaluations=done, max_evaluations=total)

    evaluator: PoolEvaluator | None = None
    try:
        rules = verified_rules(rules_dir())
        evaluator = PoolEvaluator(rules, workers())
        update(status="running")
        result = recommend(
            scenario,
            rules,
            history(),
            req,
            evaluate=evaluator,
            should_stop=lambda: stop.is_set() or time.monotonic() > deadline,
            progress=progress,
            store=DbCandidateStore(sessions, engine_version(), rules_hash(rules_dir()), run_id),
        )
        elapsed = Decimal(f"{time.monotonic() - started:.2f}")
        result = result.model_copy(update={"runtime_seconds": elapsed})
        if result.truncated and stop.is_set():
            result = result.model_copy(update={"truncated_reason": STOPPED_REASON})
        update(
            status="done",
            evaluations=result.evaluations,
            score=str(result.recommended_score),
            truncated=result.truncated,
            result_json=result.model_dump_json(),
            finished_at=utcnow(),
        )
    except (RulesBlockedError, ValueError, PoolError) as err:
        update(status="failed", error=str(err), finished_at=utcnow())
    except Exception as err:  # the thread must always leave the run in a final state
        update(status="failed", error=f"{type(err).__name__}: {err}", finished_at=utcnow())
    finally:
        if evaluator is not None:
            evaluator.close()
        with _lock:
            _active.discard(run_id)
            _stops.pop(run_id, None)
            event = _done.pop(run_id, None)
        if event is not None:
            event.set()


def _load(db: Session, run_id: int) -> tuple[RecommendationRun, PlanVersion]:
    run = db.get(RecommendationRun, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"recommendation run {run_id} not found")
    if run.status in ("queued", "running"):
        with _lock:
            alive = run_id in _active
        if not alive:
            run.status = "failed"
            run.error = "interrupted: the server stopped before the run finished; start a new run"
            run.finished_at = utcnow()
    v = db.get(PlanVersion, run.version_id)
    assert v is not None
    return run, v


@router.post("/plans/{plan_id}/versions/{number}/recommend", response_model=RunOut, status_code=202)
def start_recommendation(
    plan_id: int,
    number: int,
    request: Request,
    db: Db,
    body: RecommendRequest | None = None,
    wait_s: Annotated[float, Query(alias="wait", ge=0, le=600)] = 0,
) -> RunOut:
    body = body or RecommendRequest()
    with db.begin():
        v = _version(db, plan_id, number)
        with _lock:
            going = [
                r
                for r in db.scalars(
                    select(RecommendationRun).where(
                        RecommendationRun.version_id == v.id,
                        RecommendationRun.status.in_(("queued", "running")),
                    )
                )
                if r.id in _active
            ]
        if going:
            return _run_out(going[-1], v, with_result=True)
        scenario = Scenario.model_validate(_stored_scenario(v))
        market = body.market or scenario.market
        weights = body.weights or scenario.recommendation.weights
        run = RecommendationRun(
            version_id=v.id,
            status="queued",
            request_json=body.model_dump_json(),
            weights_json=weights.model_dump_json(),
            seed=body.seed if body.seed is not None else market.seed,
            evaluations=0,
            max_evaluations=body.max_candidates,
            truncated=False,
            input_hash=snapshot(scenario)[1],
            engine_version=engine_version(),
            rules_hash=rules_hash(rules_dir()),
        )
        db.add(run)
        db.flush()
        run_id = run.id
    event = threading.Event()
    with _lock:
        _active.add(run_id)
        _done[run_id] = event
        _stops[run_id] = threading.Event()
    threading.Thread(
        target=_execute,
        args=(request.app.state.sessions, run_id, scenario, body),
        name=f"recommend-{run_id}",
        daemon=True,
    ).start()
    if wait_s:
        event.wait(wait_s)
    with request.app.state.sessions() as s, s.begin():
        run, v = _load(s, run_id)
        return _run_out(run, v, with_result=True)


@router.get("/recommend/jobs/{run_id}", response_model=RunOut)
def get_recommendation(run_id: int, db: Db) -> RunOut:
    with db.begin():
        run, v = _load(db, run_id)
        return _run_out(run, v, with_result=True)


@router.post("/recommend/jobs/{run_id}/stop", response_model=RunOut, status_code=202)
def stop_recommendation(run_id: int, db: Db) -> RunOut:
    """End a running search with the partial result (as the time limit does); a no-op otherwise."""
    with _lock:
        stop = _stops.get(run_id)
    if stop is not None:
        stop.set()
    with db.begin():
        run, v = _load(db, run_id)
        return _run_out(run, v, with_result=True)


def _plan_runs(db: Session, plan_id: int) -> list[RecommendationRun]:
    _plan(db, plan_id)
    return list(
        db.scalars(
            select(RecommendationRun)
            .join(PlanVersion, PlanVersion.id == RecommendationRun.version_id)
            .where(PlanVersion.plan_id == plan_id)
            .order_by(RecommendationRun.id.desc())
        ).all()
    )


@router.get("/plans/{plan_id}/recommendations", response_model=list[RunOut])
def list_recommendations(plan_id: int, db: Db) -> list[RunOut]:
    """Every run of the plan (all versions), newest first, without the full results."""
    with db.begin():
        return [_run_out(*_load(db, r.id), with_result=False) for r in _plan_runs(db, plan_id)]


@router.get("/plans/{plan_id}/recommendations/latest", response_model=RunOut)
def latest_recommendation(
    plan_id: int, db: Db, version: Annotated[int | None, Query(ge=1)] = None
) -> RunOut:
    """The newest finished run of the plan (or of one version)."""
    with db.begin():
        for r in _plan_runs(db, plan_id):
            run, v = _load(db, r.id)
            if run.status == "done" and (version is None or v.number == version):
                return _run_out(run, v, with_result=True)
        raise HTTPException(status_code=404, detail="no finished recommendation run yet")


@router.get("/recommend/jobs/{run_id}/snapshot", response_model=SnapshotOut)
def recommendation_snapshot(run_id: int, db: Db) -> SnapshotOut:
    with db.begin():
        run, v = _load(db, run_id)
        if run.result_json is None:
            raise HTTPException(
                status_code=409, detail=f"recommendation run {run_id} is {run.status}"
            )
        result = RecommendationResult.model_validate_json(run.result_json)
        return SnapshotOut(
            run=run.id,
            plan_id=v.plan_id,
            version=v.number,
            engine_version=run.engine_version,
            rules_hash=run.rules_hash,
            snapshot=result.snapshot,
        )


@router.get("/recommend/jobs/{run_id}/diff", response_model=RecommendationDiff)
def recommendation_diff(
    run_id: int, db: Db, against: Annotated[int | None, Query(ge=1)] = None
) -> RecommendationDiff:
    """What changed against an earlier run: by default the plan's previous finished run."""
    with db.begin():
        run, v = _load(db, run_id)
        if run.result_json is None:
            raise HTTPException(
                status_code=409, detail=f"recommendation run {run_id} is {run.status}"
            )
        if against is None:
            older = next(
                (
                    r
                    for r in _plan_runs(db, v.plan_id)
                    if r.id < run_id and r.status == "done" and r.result_json
                ),
                None,
            )
            if older is None:
                raise HTTPException(status_code=404, detail="no earlier finished run to compare")
        else:
            older, _ = _load(db, against)
            if older.result_json is None:
                raise HTTPException(
                    status_code=409, detail=f"recommendation run {against} is {older.status}"
                )
        ov = db.get(PlanVersion, older.version_id)
        assert ov is not None and older.result_json is not None
        return diff_recommendations(
            RecommendationResult.model_validate_json(older.result_json),
            RecommendationResult.model_validate_json(run.result_json),
            f"run {older.id} (version {ov.number})",
            f"run {run.id} (version {v.number})",
        )


@router.post("/recommend/jobs/{run_id}/apply", response_model=VersionDetail, status_code=201)
def apply_recommendation(run_id: int, db: Db, body: ApplyBody | None = None) -> VersionDetail:
    """Save the recommended settings, with the run's weights, as a NEW version of the plan."""
    body = body or ApplyBody()
    with db.begin():
        run, v = _load(db, run_id)
        if run.status != "done" or run.result_json is None:
            raise HTTPException(
                status_code=409, detail=f"recommendation run {run_id} is {run.status}"
            )
        result = RecommendationResult.model_validate_json(run.result_json)
        scenario = Scenario.model_validate(result.recommended_scenario)
        weights = RecommendationWeights.model_validate_json(run.weights_json)
        settings = scenario.recommendation.model_copy(update={"weights": weights})
        scenario = Scenario.model_validate(
            scenario.model_copy(update={"recommendation": settings}).model_dump(mode="json")
        )
        note = body.note or (
            f"Recommendation run {run_id} on version {v.number}: "
            + ("; ".join(result.changes) if result.changes else "no setting changed")
        )
        nv = add_version(
            db,
            _plan(db, v.plan_id),
            canonical_scenario_json(scenario),
            note=note[:4000],
            label=body.label,
        )
        run.applied_version = nv.number
        return _version_detail(nv)


class PresetsOut(BaseModel):
    presets: dict[str, RecommendationWeights]
    max_seconds: float
    workers: int


@router.get("/recommend/presets", response_model=PresetsOut)
def recommendation_presets() -> PresetsOut:
    return PresetsOut(presets=dict(WEIGHT_PRESETS), max_seconds=max_seconds(), workers=workers())
