"""Projection routes: run one scenario, and a sample scenario for the UI.

Request bodies are the engine's own Pydantic input models, so validation errors come back as 422
with field paths. A run that needs a null (unverified) rule value is 409 and names each value.
Nothing is stored here: this runs unsaved edits. Saved versions run via /api/plans (plans.py).
"""

from __future__ import annotations

import hashlib
import os
from collections.abc import Callable
from functools import cache
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response

from planner_api.projection_cache import ProjectionCache, rules_fingerprint
from planner_api.sample import sample_scenario
from planner_engine.projection import ProjectionResult, Scenario, project
from planner_engine.rules import RulesBlockedError, TaxRules, load_rules_file

DEFAULT_RULES_DIR = Path(__file__).resolve().parents[2] / "rules"

router = APIRouter(prefix="/api/projection", tags=["projection"])


@cache
def verified_rules(rules_dir: Path) -> tuple[TaxRules, ...]:
    files = sorted(rules_dir.glob("[0-9][0-9][0-9][0-9].yaml"))
    if not files:
        raise RuntimeError(f"no rule files in {rules_dir}")
    return tuple(load_rules_file(f) for f in files)


def rules_dir() -> Path:
    return Path(os.environ.get("RULES_DIR", DEFAULT_RULES_DIR))


@router.get("/sample", response_model=Scenario)
def get_sample() -> Scenario:
    return Scenario.model_validate(sample_scenario())


@cache
def rules_hash(rules_dir: Path) -> str:
    """SHA-256 over the rule files' names and bytes: a cached result is valid only for these."""
    h = hashlib.sha256()
    for f in sorted(rules_dir.glob("[0-9][0-9][0-9][0-9].yaml")):
        h.update(f.name.encode())
        h.update(b"\0")
        h.update(f.read_bytes())
        h.update(b"\0")
    return h.hexdigest()


def call_engine[T](fn: Callable[[], T]) -> T:
    """Run an engine call, mapping a blocked rule to 409 and an engine ValueError to 422."""
    try:
        return fn()
    except RulesBlockedError as err:
        raise HTTPException(
            status_code=409,
            detail={
                "message": str(err),
                "tax_year": err.tax_year,
                "blocked": [
                    {"path": b.path, "needed_by": b.needed_by, "todo": b.todo} for b in err.blocked
                ],
            },
        ) from None
    except ValueError as err:
        raise HTTPException(
            status_code=422,
            detail=[{"loc": ["body"], "msg": str(err), "type": "value_error"}],
        ) from None


def compute_projection(scenario: Scenario) -> ProjectionResult:
    """Run one scenario. Raises HTTPException 409 (blocked rule) or 422 (engine ValueError)."""
    return call_engine(lambda: project(scenario, verified_rules(rules_dir())))


def cached_projection(cache: ProjectionCache, scenario: Scenario) -> tuple[bytes, bool]:
    """The response body for a scenario and whether it came from the cache (no engine run)."""
    return cache.get_or_compute(
        scenario,
        rules_fingerprint(rules_dir()),
        lambda: compute_projection(scenario).model_dump_json().encode(),
    )


def cached_response(body: bytes, hit: bool) -> Response:
    return Response(
        content=body, media_type="application/json", headers={"X-Cache": "hit" if hit else "miss"}
    )


@router.post("/run", response_model=ProjectionResult)
def run_projection(scenario: Scenario, request: Request) -> Response:
    """Run one scenario, from the cache when nothing changed. 409 (blocked rule) or 422 (engine
    ValueError) are never cached."""
    return cached_response(*cached_projection(request.app.state.projection_cache, scenario))
