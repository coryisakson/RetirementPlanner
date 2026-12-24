"""The chat autosave setting: when on, a chat edit that was applied also saves a version of the
plan (note "Auto-saved after chat edit: ..."). Off by default. Stored in `app_setting`."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, StrictBool
from sqlalchemy.orm import Session

from planner_api.db.models import AppSetting

KEY = "chat_autosave"

router = APIRouter(prefix="/api/settings", tags=["settings"])


def autosave_enabled(db: Session) -> bool:
    row = db.get(AppSetting, KEY)
    return row is not None and row.value == "1"


def _get_db(request: Request) -> Iterator[Session]:
    with request.app.state.sessions() as session:
        yield session


Db = Annotated[Session, Depends(_get_db)]


class ChatAutosave(BaseModel):
    enabled: StrictBool


@router.get("/chat-autosave")
def get_chat_autosave(db: Db) -> dict[str, bool]:
    return {"enabled": autosave_enabled(db)}


@router.put("/chat-autosave")
def put_chat_autosave(body: ChatAutosave, db: Db) -> dict[str, bool]:
    row = db.get(AppSetting, KEY)
    value = "1" if body.enabled else "0"
    if row is None:
        db.add(AppSetting(key=KEY, value=value))
    else:
        row.value = value
    db.commit()
    return {"enabled": autosave_enabled(db)}
