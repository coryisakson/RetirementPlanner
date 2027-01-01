"""The chat autosave setting: when on, a chat edit that was applied also saves a version of the
plan (note "Auto-saved after chat edit: ..."). Off by default. Stored in `app_setting`."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, StrictBool
from sqlalchemy.orm import Session

from planner_api.db.models import get_flag, set_flag
from planner_api.plans import Db

KEY = "chat_autosave"

router = APIRouter(prefix="/api/settings", tags=["settings"])


def autosave_enabled(db: Session) -> bool:
    return get_flag(db, KEY) is True


class ChatAutosave(BaseModel):
    enabled: StrictBool


@router.get("/chat-autosave")
def get_chat_autosave(db: Db) -> dict[str, bool]:
    return {"enabled": autosave_enabled(db)}


@router.put("/chat-autosave")
def put_chat_autosave(body: ChatAutosave, db: Db) -> dict[str, bool]:
    set_flag(db, KEY, body.enabled)
    db.commit()
    return {"enabled": autosave_enabled(db)}
