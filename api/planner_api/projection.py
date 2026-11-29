"""Projection routes: run one scenario, and a sample scenario for the UI.

Request bodies are the engine's own Pydantic input models, so validation errors come back as 422
with field paths. A run that needs a null (unverified) rule value is 409 and names each value.
Nothing is stored here; persistence is build step 7.
"""

from __future__ import annotations

import os
from functools import cache
from pathlib import Path

from fastapi import APIRouter, HTTPException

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


@router.post("/run", response_model=ProjectionResult)
def run_projection(scenario: Scenario) -> ProjectionResult:
    try:
        return project(scenario, verified_rules(rules_dir()))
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
