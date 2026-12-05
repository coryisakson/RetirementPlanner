"""Monte Carlo, historical replay and stress-test jobs (step 12).

`POST /api/plans/{id}/versions/{n}/simulate` stores a job and runs the engine's `simulate` in a
background thread, like the optimizer. Paths are evaluated in a process pool
(`SIMULATION_WORKERS`, default from the container's CPU and memory limits, see `pool`; 1 = in
the thread) and the run stops at
`SIMULATION_MAX_SECONDS` (default 120), which sets the result's `truncated` flag. The seed is
stored with the job and its result; the same request on the same version gives the same result.
Poll `GET /api/simulation/jobs/{id}` (or pass `?wait=<seconds>`). A job left running by a
restart reads as failed ("interrupted").

The historical dataset is read once from `HISTORICAL_DIR` (default data/historical in the
repository; /app/data/historical in the image). Nothing is downloaded.
"""

from __future__ import annotations

import json
import os
import threading
import time
from collections.abc import Sequence
from concurrent.futures import FIRST_COMPLETED, Future, ProcessPoolExecutor, wait
from datetime import datetime
from decimal import Decimal
from functools import cache
from multiprocessing import get_context
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from planner_api.db.models import PlanVersion, SimulationJob, utcnow
from planner_api.plans import Db, _stored_scenario, _version
from planner_api.pool import PoolError, WorkerFailure, guarded, result_of, workers
from planner_api.projection import rules_dir, rules_hash, verified_rules
from planner_engine import engine_version
from planner_engine.markets.history import HistoricalSeries, parse_history_csv
from planner_engine.markets.models import MAX_PATHS, MonteCarloParameters
from planner_engine.markets.paths import STRESS, default_parameters
from planner_engine.markets.returns import YearlyPath
from planner_engine.projection import Scenario
from planner_engine.recommend.levers import snapshot
from planner_engine.rules import RulesBlockedError, TaxRules
from planner_engine.simulate import SimulationRequest, SimulationResult, simulate
from planner_engine.simulate.models import PathOutcome
from planner_engine.simulate.run import Progress, ShouldStop, evaluate_path, evaluate_serial
from planner_engine.withdrawals.models import SPENDING_KINDS

router = APIRouter(prefix="/api", tags=["simulation"])

DEFAULT_HISTORICAL_DIR = Path(__file__).resolve().parents[2] / "data" / "historical"
DATASET_FILE = "jst_usa_annual.csv"
DEFAULT_MAX_SECONDS = 120
CHUNK = 8  # paths per task sent to a worker process

_active: set[int] = set()
_done: dict[int, threading.Event] = {}
_lock = threading.Lock()


def historical_dir() -> Path:
    return Path(os.environ.get("HISTORICAL_DIR", DEFAULT_HISTORICAL_DIR))


@cache
def history(directory: Path | None = None) -> HistoricalSeries:
    path = (directory or historical_dir()) / DATASET_FILE
    text = path.read_text()
    series = parse_history_csv(text, name="JST Macrohistory R6 (USA)", source="")
    source = (
        "Jordà-Schularick-Taylor Macrohistory Database, release 6 "
        "(https://www.macrohistory.net/database/): USA equity, bond, bill and housing total "
        f"returns and CPI {series.first_year}-{series.last_year}, German mark/euro exchange rate "
        "from 1951. Downloaded 2026-12-01, licence CC BY-NC-SA 4.0 (data/historical/SOURCE.md)."
    )
    return HistoricalSeries(name=series.name, source=source, years=series.years)


def max_seconds() -> float:
    return float(os.environ.get("SIMULATION_MAX_SECONDS", DEFAULT_MAX_SECONDS))


# --- parallel path evaluation ---------------------------------------------------------------------

_worker_state: dict[str, Any] = {}


def _init_worker(scenario_json: str, rules_path: str) -> None:
    # Rule objects do not pickle; each worker loads the same rule files (read-only) itself. A
    # failure here is kept and returned by every task (a raising initializer breaks the pool).
    def load() -> None:
        _worker_state["scenario"] = Scenario.model_validate_json(scenario_json)
        _worker_state["rules"] = verified_rules(Path(rules_path))

    _worker_state["failure"] = guarded(load)


def _run_chunk(items: list[tuple[int, YearlyPath]]) -> list[PathOutcome] | WorkerFailure:
    failure = _worker_state.get("failure")
    if isinstance(failure, WorkerFailure):
        return failure
    scenario, rules = _worker_state["scenario"], _worker_state["rules"]
    return guarded(lambda: [evaluate_path(scenario, rules, i, p) for i, p in items])


def evaluate_parallel(
    scenario: Scenario,
    rules: Sequence[TaxRules],
    paths: Sequence[YearlyPath],
    should_stop: ShouldStop,
    progress: Progress,
) -> list[PathOutcome]:
    """Evaluate paths in a process pool; return the outcomes of the first paths in order (all of
    them, or the contiguous prefix finished when `should_stop` turned true). The workers use
    the rule files in `RULES_DIR`, which is where `rules` came from."""
    n = workers()
    if n <= 1 or len(paths) <= CHUNK:
        return evaluate_serial(scenario, rules, paths, should_stop, progress)
    chunks = [
        [(i, paths[i]) for i in range(start, min(start + CHUNK, len(paths)))]
        for start in range(0, len(paths), CHUNK)
    ]
    results: dict[int, list[PathOutcome]] = {}
    done_paths = 0
    with ProcessPoolExecutor(
        max_workers=n,
        mp_context=get_context("spawn"),
        initializer=_init_worker,
        initargs=(scenario.model_dump_json(), str(rules_dir())),
    ) as pool:
        pending: dict[Future[list[PathOutcome] | WorkerFailure], int] = {
            pool.submit(_run_chunk, chunk): k for k, chunk in enumerate(chunks)
        }
        while pending:
            finished, _ = wait(pending, timeout=0.5, return_when=FIRST_COMPLETED)
            for f in finished:
                k = pending.pop(f)
                try:
                    results[k] = result_of(f, n)
                except Exception:
                    pool.shutdown(wait=False, cancel_futures=True)
                    raise
                done_paths += len(results[k])
            progress(done_paths, len(paths))
            if should_stop():
                for f in pending:
                    f.cancel()
                break
        if pending:
            pool.shutdown(wait=False, cancel_futures=True)
    out: list[PathOutcome] = []
    for k in range(len(chunks)):
        if k not in results:
            break
        out.extend(results[k])
    return out


# --- jobs ----------------------------------------------------------------------------------------


class SimulationJobOut(BaseModel):
    id: int
    plan_id: int
    version: int
    status: Literal["queued", "running", "done", "failed"]
    model: str
    seed: int
    paths_done: int
    paths_total: int
    success_rate: str | None
    created_at: datetime
    finished_at: datetime | None
    error: str | None
    request: dict[str, Any]
    result: SimulationResult | None = None


def _job_out(job: SimulationJob, v: PlanVersion, *, with_result: bool) -> SimulationJobOut:
    return SimulationJobOut(
        id=job.id,
        plan_id=v.plan_id,
        version=v.number,
        status=job.status,  # type: ignore[arg-type]
        model=job.model,
        seed=job.seed,
        paths_done=job.paths_done,
        paths_total=job.paths_total,
        success_rate=job.success_rate,
        created_at=job.created_at,
        finished_at=job.finished_at,
        error=job.error,
        request=json.loads(job.request_json),
        result=SimulationResult.model_validate_json(job.result_json)
        if with_result and job.result_json
        else None,
    )


def _run_job(
    sessions: sessionmaker[Session], job_id: int, scenario: Scenario, req: SimulationRequest
) -> None:
    started = time.monotonic()
    deadline = started + max_seconds()
    last = [0.0]

    def update(**values: Any) -> None:
        with sessions() as db, db.begin():
            job = db.get(SimulationJob, job_id)
            if job is not None:
                for k, v in values.items():
                    setattr(job, k, v)

    def progress(done: int, total: int) -> None:
        now = time.monotonic()
        if now - last[0] < 0.5:
            return
        last[0] = now
        update(paths_done=done, paths_total=total)

    try:
        update(status="running")
        result = simulate(
            scenario,
            verified_rules(rules_dir()),
            history(),
            req,
            evaluate_many=evaluate_parallel,
            should_stop=lambda: time.monotonic() > deadline,
            progress=progress,
        )
        elapsed = Decimal(f"{time.monotonic() - started:.2f}")
        result = result.model_copy(update={"runtime_seconds": elapsed})
        update(
            status="done",
            paths_done=result.paths_completed,
            paths_total=result.paths_requested,
            success_rate=str(result.main.success_rate),
            result_json=result.model_dump_json(),
            finished_at=utcnow(),
        )
    except (RulesBlockedError, ValueError, PoolError) as err:
        update(status="failed", error=str(err), finished_at=utcnow())
    except Exception as err:  # the thread must always leave the job in a final state
        update(status="failed", error=f"{type(err).__name__}: {err}", finished_at=utcnow())
    finally:
        with _lock:
            _active.discard(job_id)
            event = _done.pop(job_id, None)
        if event is not None:
            event.set()


def _load_job(db: Session, job_id: int) -> tuple[SimulationJob, PlanVersion]:
    job = db.get(SimulationJob, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"simulation job {job_id} not found")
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


@router.post(
    "/plans/{plan_id}/versions/{number}/simulate",
    response_model=SimulationJobOut,
    status_code=202,
)
def start_simulation(
    plan_id: int,
    number: int,
    body: SimulationRequest,
    request: Request,
    db: Db,
    wait_s: Annotated[float, Query(alias="wait", ge=0, le=300)] = 0,
) -> SimulationJobOut:
    with db.begin():
        v = _version(db, plan_id, number)
        scenario = Scenario.model_validate(_stored_scenario(v))
        market = body.market or scenario.market
        if (body.market or scenario.market).model == "fixed":
            raise HTTPException(
                status_code=422,
                detail=[
                    {
                        "loc": ["body", "market", "model"],
                        "msg": "pick a market model other than 'fixed' (lognormal, bootstrap, "
                        "historical or stress) to run paths",
                        "type": "value_error",
                    }
                ],
            )
        job = SimulationJob(
            version_id=v.id,
            status="queued",
            request_json=body.model_dump_json(),
            model=market.model,
            seed=body.seed if body.seed is not None else market.seed,
            paths_done=0,
            paths_total=body.paths or market.paths,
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
        name=f"simulation-{job_id}",
        daemon=True,
    ).start()
    if wait_s:
        event.wait(wait_s)
    with request.app.state.sessions() as s, s.begin():
        job, v = _load_job(s, job_id)
        return _job_out(job, v, with_result=True)


@router.get("/plans/{plan_id}/versions/{number}/simulate", response_model=list[SimulationJobOut])
def list_simulation_jobs(plan_id: int, number: int, db: Db) -> list[SimulationJobOut]:
    with db.begin():
        v = _version(db, plan_id, number)
        jobs = db.scalars(
            select(SimulationJob)
            .where(SimulationJob.version_id == v.id)
            .order_by(SimulationJob.id.desc())
        ).all()
        return [_job_out(*_load_job(db, j.id), with_result=False) for j in jobs]


@router.get("/simulation/jobs/{job_id}", response_model=SimulationJobOut)
def get_simulation_job(job_id: int, db: Db) -> SimulationJobOut:
    with db.begin():
        job, v = _load_job(db, job_id)
        return _job_out(job, v, with_result=True)


def latest_success_rate(db: Session, version_id: int) -> Decimal | None:
    """Success rate of the version's latest finished Monte Carlo, bootstrap or replay run (not
    stress tests, which are not a probability)."""
    job = db.scalars(
        select(SimulationJob)
        .where(
            SimulationJob.version_id == version_id,
            SimulationJob.status == "done",
            SimulationJob.model != "stress",
        )
        .order_by(SimulationJob.id.desc())
        .limit(1)
    ).first()
    return Decimal(job.success_rate) if job is not None and job.success_rate else None


# --- defaults for the UI --------------------------------------------------------------------------


class StressInfo(BaseModel):
    name: str
    label: str
    description: str


class DatasetInfo(BaseModel):
    name: str
    source: str
    first_year: int
    last_year: int


class SimulationDefaults(BaseModel):
    dataset: DatasetInfo
    parameters: MonteCarloParameters
    stress: list[StressInfo]
    spending_kinds: list[str]
    max_paths: int
    max_seconds: float
    workers: int


@router.get("/simulation/defaults", response_model=SimulationDefaults)
def simulation_defaults() -> SimulationDefaults:
    h = history()
    return SimulationDefaults(
        dataset=DatasetInfo(
            name=h.name, source=h.source, first_year=h.first_year, last_year=h.last_year
        ),
        parameters=default_parameters(h),
        stress=[StressInfo(name=k, label=v[0], description=v[1]) for k, v in STRESS.items()],
        spending_kinds=list(SPENDING_KINDS),
        max_paths=MAX_PATHS,
        max_seconds=max_seconds(),
        workers=workers(),
    )
