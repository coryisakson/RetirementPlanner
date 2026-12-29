"""Location profile library: the seeded profiles (rules/locations/*.yaml, read-only) and the
user's own profiles (database), with every value's source and the values still unverified.

A plan never points into the library: adding a profile to a plan copies it into the scenario
(`Scenario.locations`), so it is versioned with the plan and later library edits do not change
saved versions. Copy a seed (POST with a new id) to edit it.
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from functools import cache
from pathlib import Path
from types import NoneType, UnionType
from typing import Annotated, Any, Literal, Union, get_args, get_origin

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field
from pydantic.fields import FieldInfo
from sqlalchemy import select

from planner_api.db.models import LocationProfileRow, utcnow
from planner_api.location_check import CheckResult, check_reply
from planner_api.location_prompt import PlaceRequest, build_location_prompt, trimmed_example
from planner_api.location_schema import location_schema
from planner_api.plans import Db
from planner_api.projection import rules_dir
from planner_engine.locations import LocationProfile, load_location_dir
from planner_engine.locations.labels import value_label
from planner_engine.rules.models import TODO_MARKER, Leaf
from planner_engine.rules.requirements import iter_leaves

router = APIRouter(prefix="/api/locations", tags=["locations"])

EXAMPLE_ID = "us-id-mccall"  # the seed shown to the AI as the worked example


@cache
def seed_profiles(directory: Path) -> tuple[LocationProfile, ...]:
    return load_location_dir(directory) if directory.is_dir() else ()


def seeds() -> dict[str, LocationProfile]:
    return {p.id: p for p in seed_profiles(rules_dir() / "locations")}


# The box a value needs on screen: a yes/no, a share (0-1, entered as a percent), an amount in
# the place's currency, a plain number or a whole number; "other" is a table (library editor).
ValueKind = Literal["yes_no", "rate", "amount", "number", "whole", "other"]


def _kind(leaf: Leaf[Any]) -> ValueKind:
    ann = type(leaf).model_fields["value"].annotation
    if get_origin(ann) in (Union, UnionType):
        args = [a for a in get_args(ann) if a is not NoneType]
        if len(args) != 1:
            return "other"
        ann = args[0]
    meta: list[Any] = []
    if get_origin(ann) is Annotated:
        ann, *extra = get_args(ann)
        for m in extra:
            meta += m.metadata if isinstance(m, FieldInfo) else [m]
    if ann is bool:
        return "yes_no"
    if ann is int:
        return "whole"
    if ann is Decimal:
        le = [m.le for m in meta if getattr(m, "le", None) is not None]
        if le == [1]:
            return "rate"
        return "number" if le else "amount"
    return "other"


class Unverified(BaseModel):
    path: str  # for the JSON editor; the screen shows `label`
    label: str
    todo: str
    kind: ValueKind = "other"


class LocationEntry(BaseModel):
    profile: LocationProfile
    builtin: bool  # a seed: read-only, copy to edit
    unverified: list[Unverified]  # null values (they block only runs that need them)
    assumptions: list[str]  # treatments marked as modelling assumptions
    updated_at: datetime | None = None
    # Values that are set (so they run) but carry a TODO(verify) note, e.g. a user-provided
    # value an official source disagrees with.
    disputed: list[Unverified] = Field(default_factory=list)


def _entry(p: LocationProfile, builtin: bool, updated: datetime | None = None) -> LocationEntry:
    leaves = list(iter_leaves(p))
    # US Medicaid expansion means nothing for a place abroad (the cliffs skip Medicaid when not
    # US-resident), so its null is not a value to check there. Display only: the profile is kept.
    nulls = [
        Unverified(path=path, label=value_label(path), todo=leaf.todo or "", kind=_kind(leaf))
        for path, leaf in leaves
        if leaf.is_null and (p.us_resident or path != "medicaid_expansion")
    ]
    disputed = [
        Unverified(path=path, label=value_label(path), todo=leaf.todo, kind=_kind(leaf))
        for path, leaf in leaves
        if not leaf.is_null and leaf.todo and TODO_MARKER in leaf.todo
    ]
    notes: list[str] = []
    if p.local_tax is not None:
        notes = [
            f"{t.replace('_', ' ').capitalize()}: {r.assumption}"
            for t, r in p.local_tax.income.items()
            if r.assumption
        ]
    return LocationEntry(
        profile=p,
        builtin=builtin,
        unverified=nulls,
        assumptions=notes,
        updated_at=updated,
        disputed=disputed,
    )


def _row(db: Db, pid: str) -> LocationProfileRow | None:
    return db.scalar(select(LocationProfileRow).where(LocationProfileRow.profile_id == pid))


@router.get("", response_model=list[LocationEntry])
def list_locations(db: Db) -> list[LocationEntry]:
    out = [_entry(p, True) for p in seeds().values()]
    with db.begin():
        rows = db.scalars(select(LocationProfileRow).order_by(LocationProfileRow.name)).all()
        out += [
            _entry(LocationProfile.model_validate_json(r.profile_json), False, r.updated_at)
            for r in rows
        ]
    return out


class CheckRequest(BaseModel):
    text: str = Field(max_length=500_000)


@router.post("/check", response_model=CheckResult)
def check_location_reply(body: CheckRequest, db: Db) -> CheckResult:
    """Extract, repair and validate a pasted AI reply. Reads existing ids; writes nothing."""
    with db.begin():
        taken = {r for r in db.scalars(select(LocationProfileRow.profile_id)).all()}
    return check_reply(body.text, taken | set(seeds()))


@router.post("/inspect", response_model=LocationEntry)
def inspect_location(profile: LocationProfile) -> LocationEntry:
    """Check a plan's copy of a place: its empty and disputed values, labelled. Saves nothing."""
    return _entry(profile, False)


class AiKit(BaseModel):
    schema_: dict[str, Any] = Field(alias="schema")
    example: dict[str, Any]
    prompt: str


@router.get("/ai-kit", response_model=AiKit, response_model_by_alias=True)
def ai_kit(place: Annotated[PlaceRequest, Query()]) -> AiKit:
    """The schema, a worked example and the prompt for an AI chat (no database access)."""
    example = trimmed_example(seeds()[EXAMPLE_ID])
    return AiKit(
        schema=location_schema(),
        example=example,
        prompt=build_location_prompt(place, example),
    )


@router.get("/{pid}", response_model=LocationEntry)
def get_location(pid: str, db: Db) -> LocationEntry:
    if pid in seeds():
        return _entry(seeds()[pid], True)
    with db.begin():
        row = _row(db, pid)
        if row is None:
            raise HTTPException(status_code=404, detail=f"no location profile {pid!r}")
        return _entry(LocationProfile.model_validate_json(row.profile_json), False, row.updated_at)


@router.post("", response_model=LocationEntry, status_code=201)
def create_location(profile: LocationProfile, db: Db) -> LocationEntry:
    if profile.id in seeds():
        raise HTTPException(
            status_code=409, detail=f"{profile.id!r} is a built-in profile: copy it with a new id"
        )
    with db.begin():
        if _row(db, profile.id) is not None:
            raise HTTPException(status_code=409, detail=f"profile id {profile.id!r} exists")
        row = LocationProfileRow(
            profile_id=profile.id, name=profile.name, profile_json=profile.model_dump_json()
        )
        db.add(row)
    return _entry(profile, False, row.updated_at)


@router.put("/{pid}", response_model=LocationEntry)
def update_location(pid: str, profile: LocationProfile, db: Db) -> LocationEntry:
    if pid in seeds():
        raise HTTPException(status_code=403, detail="built-in profiles are read-only: copy it")
    if profile.id != pid:
        raise HTTPException(status_code=422, detail="the profile id cannot change")
    with db.begin():
        row = _row(db, pid)
        if row is None:
            raise HTTPException(status_code=404, detail=f"no location profile {pid!r}")
        row.name = profile.name
        row.profile_json = profile.model_dump_json()
        row.updated_at = utcnow()
    return _entry(profile, False, row.updated_at)


@router.delete("/{pid}", status_code=204)
def delete_location(pid: str, db: Db) -> Response:
    if pid in seeds():
        raise HTTPException(status_code=403, detail="built-in profiles cannot be deleted")
    with db.begin():
        row = _row(db, pid)
        if row is None:
            raise HTTPException(status_code=404, detail=f"no location profile {pid!r}")
        db.delete(row)
    return Response(status_code=204)
