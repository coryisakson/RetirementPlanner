"""Process-pool plumbing shared by Monte Carlo, recommendation and lever runs.

Worker count: `SIMULATION_WORKERS` when set, else the CPUs this process may use, capped by the
container's cgroup limits (CPU quota, and memory at `MEMORY_PER_WORKER` each with one share kept
for the server) and by `MAX_DEFAULT_WORKERS`. `os.cpu_count()` alone reports the host's CPUs, not
the container's.

Errors: worker functions never raise. They return a `WorkerFailure` (type name, message and, for
a blocked run, the blocked rule values), which the parent turns back into `RulesBlockedError`,
`ValueError` or `PoolError` with the original message. A worker that dies outright (out of memory,
a crash) breaks the pool; the parent reports that as a `PoolError` naming the worker count.
"""

from __future__ import annotations

import math
import os
from collections.abc import Callable, Iterable, Sequence
from concurrent.futures import Future, ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass
from multiprocessing import get_context
from pathlib import Path
from typing import Any, NoReturn

from planner_engine.rules import RulesBlockedError
from planner_engine.rules.requirements import BlockedValue

CGROUP_ROOT = Path("/sys/fs/cgroup")
MEMORY_PER_WORKER = 400 * 1024 * 1024
MAX_DEFAULT_WORKERS = 8
_UNLIMITED_V1 = 1 << 60  # cgroup v1 reports "no limit" as a huge page-rounded number


def _read(path: Path) -> str | None:
    try:
        return path.read_text().strip()
    except OSError:
        return None


def cgroup_cpu_limit(root: Path = CGROUP_ROOT) -> float | None:
    """CPUs allowed by the cgroup quota (v2 `cpu.max`, else v1 CFS quota), or None if unlimited."""
    text = _read(root / "cpu.max")
    if text is not None:
        quota, _, period = text.partition(" ")
        if quota == "max" or not period:
            return None
        return int(quota) / int(period)
    for sub in ("cpu", "cpu,cpuacct"):
        quota_s = _read(root / sub / "cpu.cfs_quota_us")
        period_s = _read(root / sub / "cpu.cfs_period_us")
        if quota_s is not None and period_s is not None:
            quota_v = int(quota_s)
            return None if quota_v <= 0 else quota_v / int(period_s)
    return None


def cgroup_memory_limit(root: Path = CGROUP_ROOT) -> int | None:
    """Bytes allowed by the cgroup (v2 `memory.max`, else v1 limit), or None if unlimited."""
    text = _read(root / "memory.max")
    if text is not None:
        return None if text == "max" else int(text)
    text = _read(root / "memory" / "memory.limit_in_bytes")
    if text is not None:
        value = int(text)
        return None if value >= _UNLIMITED_V1 else value
    return None


def _available_cpus() -> int:
    try:
        return len(os.sched_getaffinity(0))
    except AttributeError:  # not on Linux
        return os.cpu_count() or 1


def default_workers(root: Path = CGROUP_ROOT, cpus: int | None = None) -> int:
    n = min(cpus if cpus is not None else _available_cpus(), MAX_DEFAULT_WORKERS)
    quota = cgroup_cpu_limit(root)
    if quota is not None:
        n = min(n, max(1, math.floor(quota)))
    memory = cgroup_memory_limit(root)
    if memory is not None:
        n = min(n, max(1, memory // MEMORY_PER_WORKER - 1))
    return max(1, n)


def workers() -> int:
    """Worker processes for path evaluation (1 = in the calling thread)."""
    env = os.environ.get("SIMULATION_WORKERS")
    return max(1, int(env)) if env else default_workers()


# --- errors across the process boundary -----------------------------------------------------------


class PoolError(RuntimeError):
    """A worker failed with an unexpected error, or a worker process died."""


@dataclass(frozen=True)
class WorkerFailure:
    """An exception raised in a worker, in a form that always pickles."""

    kind: str
    message: str
    tax_year: int | None = None
    blocked: tuple[BlockedValue, ...] = ()

    @classmethod
    def of(cls, err: BaseException) -> WorkerFailure:
        if isinstance(err, RulesBlockedError):
            return cls("RulesBlockedError", str(err), err.tax_year, tuple(err.blocked))
        kind = "ValueError" if isinstance(err, ValueError) else type(err).__name__
        return cls(kind, str(err))

    def raise_(self) -> NoReturn:
        if self.kind == "RulesBlockedError" and self.tax_year is not None:
            raise RulesBlockedError(self.tax_year, list(self.blocked))
        if self.kind == "ValueError":
            raise ValueError(self.message)
        raise PoolError(f"{self.kind} in a worker process: {self.message}")


def guarded[T](fn: Callable[[], T]) -> T | WorkerFailure:
    """Run `fn` in a worker; return its result, or the failure instead of raising."""
    try:
        return fn()
    except Exception as err:
        return WorkerFailure.of(err)


def died(n_workers: int) -> PoolError:
    return PoolError(
        f"a worker process died (memory?) while evaluating paths with {n_workers} worker "
        "processes; set SIMULATION_WORKERS lower or run fewer paths"
    )


def result_of[T](future: Future[T | WorkerFailure], n_workers: int) -> T:
    """The future's result, re-raising a worker's failure or a dead worker as a clear error."""
    try:
        out = future.result()
    except BrokenProcessPool as err:
        raise died(n_workers) from err
    if isinstance(out, WorkerFailure):
        out.raise_()
    return out


def results_of[T](futures: Iterable[Future[list[T] | WorkerFailure]], n_workers: int) -> list[T]:
    out: list[T] = []
    for f in futures:
        out.extend(result_of(f, n_workers))
    return out


# --- candidate projections (levers, claiming) -----------------------------------------------------

MIN_PARALLEL_ITEMS = 4  # fewer candidates than this are not worth starting worker processes

_projection_worker: dict[str, Any] = {}


def _init_projection_worker(rules_path: str) -> None:
    # A failure here is kept and returned by every task (a raising initializer breaks the pool).
    def load() -> None:
        from planner_api.projection import verified_rules

        _projection_worker["rules"] = verified_rules(Path(rules_path))

    _projection_worker["failure"] = guarded(load)


def _project_one(fn: Callable[[Any, Any], Any], scenario_json: str) -> Any:
    failure = _projection_worker.get("failure")
    if isinstance(failure, WorkerFailure):
        return failure

    def run() -> Any:
        from planner_engine.projection import Scenario

        return fn(Scenario.model_validate_json(scenario_json), _projection_worker["rules"])

    return guarded(run)


class ProjectionPool:
    """A `planner_engine.recommend.levers.ProjectionMap` that runs the candidates in worker
    processes and returns their results in the order given.

    Runs in the calling process instead when there is one worker or fewer than
    `MIN_PARALLEL_ITEMS` candidates, or when no pool can be started. An error in a worker comes
    back as the same exception the serial run raises (see `WorkerFailure`); the first failing
    candidate in the original order wins. If the pool breaks the run is repeated in the calling
    process, so a failure there surfaces exactly as it did before the pool existed."""

    def __init__(self, rules_path: Path, n_workers: int | None = None) -> None:
        self.rules_path = rules_path
        self.n = workers() if n_workers is None else n_workers

    def __call__[T](
        self,
        fn: Callable[[Any, Sequence[Any]], T],
        scenarios: Sequence[Any],
        verified_rules: Sequence[Any],
    ) -> list[T]:
        n = min(self.n, len(scenarios))
        if n <= 1 or len(scenarios) < MIN_PARALLEL_ITEMS:
            return [fn(s, verified_rules) for s in scenarios]
        try:
            pool = ProcessPoolExecutor(
                max_workers=n,
                mp_context=get_context("spawn"),
                initializer=_init_projection_worker,
                initargs=(str(self.rules_path),),
            )
        except (OSError, NotImplementedError, ValueError):
            return [fn(s, verified_rules) for s in scenarios]
        try:
            # Scenarios cross as JSON (the models do not pickle), as for recommendation runs.
            futures = [pool.submit(_project_one, fn, s.model_dump_json()) for s in scenarios]
            return [result_of(f, n) for f in futures]
        except PoolError:
            return [fn(s, verified_rules) for s in scenarios]
        finally:
            pool.shutdown(wait=False, cancel_futures=True)
