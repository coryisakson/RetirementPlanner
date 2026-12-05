"""Optimizer jobs, scenario comparison and the Social Security cumulative-benefit series (step 10).

Optimizer: `POST /api/plans/{id}/versions/{n}/optimize` stores a job and runs the engine's
`optimize_roth` in a background thread, bounded by the request's evaluation budget and a wall
clock (`OPTIMIZER_MAX_SECONDS`, default 300; hitting either sets the result's `truncated`). The
job row holds the progress, then the result or the error; poll `GET /api/optimizer/jobs/{id}`,
or pass `?wait=<seconds>` to wait for a short run. A job left running by a restart reads as
failed ("interrupted"). `POST /api/optimizer/jobs/{id}/apply` saves a NEW version of the plan
with the optimized schedule as a fixed-schedule conversion policy; the version the job ran on is
never changed.

Comparison: `POST /api/compare` with saved versions (any plans) returns the side-by-side metrics,
the winner of each and the overall winner by weights (the request's, else those saved with the
first version), with each version's latest Monte Carlo success rate (step 12);
`POST /api/compare/export?format=csv|json` returns the same as a file. An item with
`without_feie` is that version re-run with every FEIE box unchecked (not cached, no success
rate), so "tax with vs without FEIE" is the same version listed twice.
"""

from __future__ import annotations

import csv
import io
import json
import os
import threading
import time
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from planner_api.db.models import OptimizerJob, PlanVersion, utcnow
from planner_api.plans import (
    Db,
    Label,
    VersionDetail,
    _plan,
    _result_json,
    _scenario_json,
    _stored_scenario,
    _version,
    _version_detail,
    add_version,
)
from planner_api.projection import call_engine, rules_dir, rules_hash, verified_rules
from planner_engine import engine_version
from planner_engine.optimize import OptimizerRequest, OptimizerResult, optimize_roth
from planner_engine.projection import ProjectionResult, Scenario, project
from planner_engine.projection.models import ComparisonWeights
from planner_engine.recommend.compare import (
    ScenarioComparison,
    compare_scenarios,
    comparison_rows,
)
from planner_engine.recommend.levers import CumulativeBenefits, cumulative_social_security, snapshot
from planner_engine.rules import RulesBlockedError

router = APIRouter(prefix="/api", tags=["optimizer"])

DEFAULT_MAX_SECONDS = 300
_active: set[int] = set()
_done: dict[int, threading.Event] = {}
_lock = threading.Lock()


def max_seconds() -> float:
    return float(os.environ.get("OPTIMIZER_MAX_SECONDS", DEFAULT_MAX_SECONDS))


class JobOut(BaseModel):
    id: int
    plan_id: int
    version: int
    status: Literal["queued", "running", "done", "failed"]
    evaluations: int
    max_evaluations: int
    best_objective: str | None
    created_at: datetime
    finished_at: datetime | None
    error: str | None
    applied_version: int | None
    request: dict[str, Any]
    result: OptimizerResult | None = None


class ApplyBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Label = ""
    note: str | None = None


def _job_out(job: OptimizerJob, v: PlanVersion, *, with_result: bool) -> JobOut:
    return JobOut(
        id=job.id,
        plan_id=v.plan_id,
        version=v.number,
        status=job.status,  # type: ignore[arg-type]
        evaluations=job.evaluations,
        max_evaluations=job.max_evaluations,
        best_objective=job.best_objective,
        created_at=job.created_at,
        finished_at=job.finished_at,
        error=job.error,
        applied_version=job.applied_version,
        request=json.loads(job.request_json),
        result=OptimizerResult.model_validate_json(job.result_json)
        if with_result and job.result_json
        else None,
    )


def _run_job(
    sessions: sessionmaker[Session], job_id: int, scenario: Scenario, req: OptimizerRequest
) -> None:
    deadline = time.monotonic() + max_seconds()
    last = [0.0]

    def update(**values: Any) -> None:
        with sessions() as db, db.begin():
            job = db.get(OptimizerJob, job_id)
            if job is not None:
                for k, v in values.items():
                    setattr(job, k, v)

    def progress(n: int, _total: int, best: Decimal | None) -> None:
        now = time.monotonic()
        if now - last[0] < 0.5:
            return
        last[0] = now
        update(evaluations=n, best_objective=None if best is None else str(best))

    try:
        update(status="running")
        result = optimize_roth(
            scenario,
            verified_rules(rules_dir()),
            req,
            should_stop=lambda: time.monotonic() > deadline,
            progress=progress,
        )
        update(
            status="done",
            evaluations=result.evaluations,
            best_objective=str(result.after_objective),
            result_json=result.model_dump_json(),
            finished_at=utcnow(),
        )
    except (RulesBlockedError, ValueError) as err:
        update(status="failed", error=str(err), finished_at=utcnow())
    except Exception as err:  # the thread must always leave the job in a final state
        update(status="failed", error=f"{type(err).__name__}: {err}", finished_at=utcnow())
    finally:
        with _lock:
            _active.discard(job_id)
            event = _done.pop(job_id, None)
        if event is not None:
            event.set()


def _load_job(db: Session, job_id: int) -> tuple[OptimizerJob, PlanVersion]:
    job = db.get(OptimizerJob, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"optimizer job {job_id} not found")
    if job.status in ("queued", "running"):
        with _lock:
            alive = job_id in _active
        if not alive:
            job.status = "failed"
            job.error = "interrupted: the server stopped before the run finished; run it again"
            job.finished_at = utcnow()
    v = db.get(PlanVersion, job.version_id)
    assert v is not None
    return job, v


@router.post("/plans/{plan_id}/versions/{number}/optimize", response_model=JobOut, status_code=202)
def start_optimizer(
    plan_id: int,
    number: int,
    body: OptimizerRequest,
    request: Request,
    db: Db,
    wait: Annotated[float, Query(ge=0, le=120)] = 0,
) -> JobOut:
    with db.begin():
        v = _version(db, plan_id, number)
        scenario = Scenario.model_validate(_stored_scenario(v))
        job = OptimizerJob(
            version_id=v.id,
            status="queued",
            request_json=body.model_dump_json(),
            evaluations=0,
            max_evaluations=body.max_evaluations,
            input_hash=snapshot(scenario)[1],
            engine_version=engine_version(),
            rules_hash=rules_hash(rules_dir()),
        )
        db.add(job)
        db.flush()
        job_id = job.id
    event = threading.Event()
    with _lock:
        _active.add(job_id)
        _done[job_id] = event
    threading.Thread(
        target=_run_job,
        args=(request.app.state.sessions, job_id, scenario, body),
        name=f"optimizer-{job_id}",
        daemon=True,
    ).start()
    if wait:
        event.wait(wait)
    with request.app.state.sessions() as s, s.begin():
        job, v = _load_job(s, job_id)
        return _job_out(job, v, with_result=True)


@router.get("/plans/{plan_id}/versions/{number}/optimize", response_model=list[JobOut])
def list_optimizer_jobs(plan_id: int, number: int, db: Db) -> list[JobOut]:
    with db.begin():
        v = _version(db, plan_id, number)
        jobs = db.scalars(
            select(OptimizerJob)
            .where(OptimizerJob.version_id == v.id)
            .order_by(OptimizerJob.id.desc())
        ).all()
        return [_job_out(*_load_job(db, j.id), with_result=False) for j in jobs]


@router.get("/optimizer/jobs/{job_id}", response_model=JobOut)
def get_optimizer_job(job_id: int, db: Db) -> JobOut:
    with db.begin():
        job, v = _load_job(db, job_id)
        return _job_out(job, v, with_result=True)


@router.post("/optimizer/jobs/{job_id}/apply", response_model=VersionDetail, status_code=201)
def apply_optimizer_job(job_id: int, db: Db, body: ApplyBody | None = None) -> VersionDetail:
    """Save the optimized schedule (and claim ages, withdrawal order, when searched) as a new
    version of the plan. The version the job ran on stays as it was."""
    body = body or ApplyBody()
    with db.begin():
        job, v = _load_job(db, job_id)
        if job.status != "done" or job.result_json is None:
            raise HTTPException(status_code=409, detail=f"optimizer job {job_id} is {job.status}")
        result = OptimizerResult.model_validate_json(job.result_json)
        scenario = Scenario.model_validate(_stored_scenario(v))
        update: dict[str, Any] = {"strategy": result.strategy}
        for owner, p in scenario.people.items():
            age = (result.claim_ages or {}).get(owner)
            if age is not None and p.social_security is not None:
                ss = p.social_security.model_copy(
                    update={"claim_age_years": age, "claim_age_months": 0}
                )
                update[owner] = p.model_copy(update={"social_security": ss})
        new = Scenario.model_validate(scenario.model_copy(update=update).model_dump(mode="json"))
        years = sorted(result.strategy.roth_conversion.schedule)
        note = body.note or (
            f"Optimizer run {job_id} on version {v.number}: Roth conversion schedule "
            + (f"{years[0]}-{years[-1]} " if years else "")
            + f"({result.limits_text}); lifetime cost {result.before_objective:,.0f} -> "
            f"{result.after_objective:,.0f}"
        )
        nv = add_version(db, _plan(db, v.plan_id), _scenario_json(new), note=note, label=body.label)
        job.applied_version = nv.number
        return _version_detail(nv)


# --- scenario comparison ------------------------------------------------------------------------


class CompareItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan_id: int
    version: int = Field(ge=1)
    # Re-run the version with every foreign earned income exclusion box unchecked.
    without_feie: bool = False


class CompareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[CompareItem] = Field(min_length=2, max_length=8)
    weights: ComparisonWeights | None = None  # None: the first version's saved weights


class ComparedVersion(BaseModel):
    plan_id: int
    version: int
    plan_name: str
    label: str
    strategy: str
    without_feie: bool = False
    has_feie: bool = False  # the version claims FEIE somewhere on its timeline


class CompareOut(BaseModel):
    items: list[ComparedVersion]
    comparison: ScenarioComparison


def _compare(db: Session, body: CompareRequest) -> CompareOut:
    from planner_api.simulation import latest_success_rate

    entries: list[tuple[str, ProjectionResult]] = []
    items: list[ComparedVersion] = []
    rates: list[Decimal | None] = []
    weights = body.weights
    with db.begin():
        for it in body.items:
            v = _version(db, it.plan_id, it.version)
            scenario = Scenario.model_validate(_stored_scenario(v))
            if weights is None:
                weights = scenario.comparison
            label = f"{v.plan.name} v{v.number}" + (f" ({v.label})" if v.label else "")
            if it.without_feie:
                rates.append(None)
                plain = scenario.without_feie()
                r = call_engine(lambda s=plain: project(s, verified_rules(rules_dir())))
                label += " without FEIE"
            else:
                rates.append(latest_success_rate(db, v.id))
                r = ProjectionResult.model_validate_json(_result_json(db, v))
            entries.append((label, r))
            items.append(
                ComparedVersion(
                    plan_id=it.plan_id,
                    version=it.version,
                    plan_name=v.plan.name,
                    label=label,
                    strategy=r.summary.strategy,
                    without_feie=it.without_feie,
                    has_feie=scenario.has_feie_claims,
                )
            )
    assert weights is not None
    w = weights
    return CompareOut(
        items=items, comparison=call_engine(lambda: compare_scenarios(entries, w, rates))
    )


@router.post("/compare", response_model=CompareOut)
def compare_versions(body: CompareRequest, db: Db) -> CompareOut:
    return _compare(db, body)


@router.post("/compare/export")
def export_comparison(
    body: CompareRequest, db: Db, format: Literal["csv", "json"] = "csv"
) -> Response:
    out = _compare(db, body)
    if format == "json":
        return Response(
            content=out.model_dump_json(indent=2),
            media_type="application/json",
            headers={"Content-Disposition": 'attachment; filename="comparison.json"'},
        )
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerows(comparison_rows(out.comparison))
    return Response(
        content=buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="comparison.csv"'},
    )


# --- Social Security cumulative benefits ---------------------------------------------------------


class ScenarioBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: Scenario


@router.post("/strategies/social-security/cumulative", response_model=CumulativeBenefits)
def social_security_cumulative(body: ScenarioBody) -> CumulativeBenefits:
    return call_engine(
        lambda: cumulative_social_security(body.scenario, verified_rules(rules_dir()))
    )
