"""`/api/wizard-draft`: the unfinished guided new plan, kept on the server so it survives a closed
tab and shows on home (UX I-S6, owner decision D2). One draft at most; the browser writes it once
step 1 is done and deletes it on Create or Cancel. Nothing here touches plans or versions."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from planner_api.db.models import WizardDraft, utcnow
from planner_api.plans import Db

router = APIRouter(prefix="/api/wizard-draft", tags=["wizard"])

DRAFT_ID = 1
STEPS = 6  # the wizard's step count (web/src/Wizard.tsx WIZARD_STEPS)


class WizardDraftIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: dict[str, Any]
    step: Annotated[int, Field(ge=0, lt=STEPS)]
    # The `updated_at` of the copy the browser last saw (null: it saw none). When the key is
    # sent, a write over a different copy is refused, so an old tab cannot replace newer progress.
    based_on: datetime | None = None


class WizardDraftOut(BaseModel):
    scenario: dict[str, Any]
    step: int
    created_at: datetime
    updated_at: datetime


def _out(row: WizardDraft) -> WizardDraftOut:
    return WizardDraftOut(
        scenario=json.loads(row.scenario_json),
        step=row.step,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


@router.get("", response_model=WizardDraftOut | None)
def get_wizard_draft(db: Db) -> WizardDraftOut | None:
    row = db.get(WizardDraft, DRAFT_ID)
    return None if row is None else _out(row)


@router.put("", response_model=WizardDraftOut)
def put_wizard_draft(body: WizardDraftIn, db: Db) -> WizardDraftOut:
    with db.begin():
        row = db.get(WizardDraft, DRAFT_ID)
        if "based_on" in body.model_fields_set:
            seen = None if row is None else row.updated_at
            if seen != body.based_on:
                raise HTTPException(
                    409,
                    "The unfinished plan was changed in another tab or window; reload to see it.",
                )
        if row is None:
            row = WizardDraft(id=DRAFT_ID, scenario_json="", step=0)
            db.add(row)
        row.scenario_json = json.dumps(body.scenario, sort_keys=True, separators=(",", ":"))
        row.step = body.step
        row.updated_at = utcnow()
        db.flush()
        out = _out(row)
    return out


@router.delete("", status_code=204)
def delete_wizard_draft(db: Db) -> Response:
    with db.begin():
        row = db.get(WizardDraft, DRAFT_ID)
        if row is not None:
            db.delete(row)
    return Response(status_code=204)
