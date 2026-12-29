"""Plans and their version snapshots: CRUD, restore, run, diff, draft, JSON export and import.

Saving a plan always writes a new immutable `PlanVersion`; nothing edits a saved scenario. Restore
copies an old version into a new one. Import always creates a new plan, never overwrites one.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session, object_session

from planner_api.db.models import DraftChange, Plan, PlanVersion, ResultCache, utcnow
from planner_api.diff import FieldChange, diff_json
from planner_api.drafts import (
    NothingToUndo,
    change_event,
    drop_draft,
    list_changes,
    undo_draft,
    write_draft,
)
from planner_api.projection import (
    cached_projection,
    cached_response,
    compute_projection,
    rules_dir,
    rules_hash,
)
from planner_api.scenario_schema import SCHEMA_VERSION, UnsupportedSchemaVersion, upgrade_scenario
from planner_engine import engine_version
from planner_engine.projection import ProjectionResult, Scenario

router = APIRouter(prefix="/api/plans", tags=["plans"])

EXPORT_FORMAT = "retirement-planner.plan"
EXPORT_VERSION = 1

Name = Annotated[str, Field(min_length=1, max_length=200)]
Label = Annotated[str, Field(max_length=200)]


def get_db(request: Request) -> Iterator[Session]:
    # Handlers commit explicitly (`with db.begin()`), so a 2xx always means the write is durable.
    with request.app.state.sessions() as session:
        yield session


Db = Annotated[Session, Depends(get_db)]


# --- request and response bodies ------------------------------------------------------------------


class VersionInfo(BaseModel):
    number: int
    label: str
    note: str
    schema_version: int
    created_at: datetime


class VersionDetail(VersionInfo):
    plan_id: int
    scenario: dict[str, Any]


class DraftOut(BaseModel):
    scenario: dict[str, Any]
    base_version: int | None
    updated_at: datetime
    rev: int = 0


class CopiedFrom(BaseModel):
    """Where a duplicated plan came from. `name` is looked up when read (None if since deleted)."""

    plan_id: int
    version: int = Field(ge=1)
    name: str | None = None


class PlanSummary(BaseModel):
    id: int
    name: str
    notes: str
    archived: bool
    created_at: datetime
    updated_at: datetime
    version_count: int
    latest_version: int | None
    has_draft: bool
    copied_from: CopiedFrom | None = None


class PlanDetail(PlanSummary):
    # The draft revision to send as `If-Match` with the next `PUT /draft` (0: never written).
    draft_rev: int = 0
    versions: list[VersionInfo]
    draft: DraftOut | None


class CopiedFromIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan_id: int
    version: int = Field(ge=1)


class PlanCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    notes: str = ""
    scenario: Scenario
    note: str = ""
    copied_from: CopiedFromIn | None = None


class PlanUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name | None = None
    notes: str | None = None
    archived: bool | None = None


class VersionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: Scenario
    note: str = ""
    label: Label = ""


class VersionUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Label | None = None
    note: str | None = None


class RestoreBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str | None = None


class DraftIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: dict[str, Any]
    base_version: int | None = None


class ChangeOut(BaseModel):
    rev: int
    source: Literal["ui", "chat"]
    summary: str
    ops: list[dict[str, Any]]
    created_at: datetime


class UndoOut(BaseModel):
    change: ChangeOut
    plan: PlanDetail


class Headline(BaseModel):
    lifetime_federal_tax: str
    lifetime_additional_tax: str
    lifetime_leftover_spent: str = "0.00"  # working-year income left after tax, spent
    lifetime_surplus_spent: str = "0.00"  # non-working surplus, spent
    lifetime_reinvested: str = "0.00"  # deposits from the explicit reinvest options
    lifetime_cliff_costs: str  # ACA subsidy lost to the cliff + IRMAA surcharges
    lifetime_aca_cliff_loss: str
    lifetime_irmaa_surcharge: str
    lifetime_aca_credit: str
    near_cliff_years: int
    ending_balance: str
    ending_balance_real: str
    end_year: int
    first_shortfall_year: int | None
    shortfall_years: int
    # Step 11: after estate, inheritance and heirs' income tax (None: no heirs or blocked).
    net_to_heirs: str | None = None
    tax_on_heirs: str | None = None


class HeadlineOrError(BaseModel):
    headline: Headline | None = None
    error: str | None = None


class DiffOut(BaseModel):
    a: VersionInfo
    b: VersionInfo
    changes: list[FieldChange]
    results: dict[Literal["a", "b"], HeadlineOrError] | None = None


class ExportVersion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    number: int = Field(ge=1)
    schema_version: Any
    label: Label = ""
    note: str = ""
    created_at: datetime
    scenario: dict[str, Any]


class ExportPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    notes: str = ""
    created_at: datetime | None = None


class ExportFile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    format: str
    export_version: int
    kind: Literal["plan", "version"] = "plan"
    exported_at: datetime | None = None
    engine_version: str | None = None
    plan: ExportPlan
    versions: list[ExportVersion] = Field(min_length=1)


def change_out(c: DraftChange) -> ChangeOut:
    return ChangeOut(
        rev=c.rev,
        source=c.source,  # type: ignore[arg-type]
        summary=c.summary,
        ops=json.loads(c.ops_json),
        created_at=c.created_at,
    )


# --- helpers --------------------------------------------------------------------------------------


def _dump(data: Any) -> str:
    return json.dumps(data, sort_keys=True, separators=(",", ":"))


def _scenario_json(scenario: Scenario) -> str:
    return _dump(scenario.model_dump(mode="json"))


def _version_info(v: PlanVersion) -> VersionInfo:
    return VersionInfo(
        number=v.number,
        label=v.label,
        note=v.note,
        schema_version=v.schema_version,
        created_at=v.created_at,
    )


def _stored_scenario(v: PlanVersion) -> dict[str, Any]:
    """The version's scenario JSON, upgraded to the current schema if it is older."""
    data: dict[str, Any] = json.loads(v.scenario_json)
    return upgrade_scenario(data, v.schema_version)


def _copied_from(p: Plan) -> CopiedFrom | None:
    if p.copied_from_json is None:
        return None
    data = json.loads(p.copied_from_json)
    session = object_session(p)
    source = session.get(Plan, data["plan_id"]) if session is not None else None
    return CopiedFrom(
        plan_id=data["plan_id"],
        version=data["version"],
        name=source.name if source is not None else None,
    )


def _summary_fields(p: Plan) -> dict[str, Any]:
    return {
        "copied_from": _copied_from(p),
        "id": p.id,
        "name": p.name,
        "notes": p.notes,
        "archived": p.archived,
        "created_at": p.created_at,
        "updated_at": p.updated_at,
        "version_count": len(p.versions),
        "latest_version": p.versions[-1].number if p.versions else None,
        "has_draft": p.draft_json is not None,
    }


def _detail(p: Plan) -> PlanDetail:
    draft = None
    if p.draft_json is not None and p.draft_updated_at is not None:
        draft = DraftOut(
            scenario=json.loads(p.draft_json),
            base_version=p.draft_base_version,
            updated_at=p.draft_updated_at,
            rev=p.draft_rev,
        )
    return PlanDetail(
        **_summary_fields(p),
        draft_rev=p.draft_rev,
        versions=[_version_info(v) for v in p.versions],
        draft=draft,
    )


def _plan(db: Session, plan_id: int) -> Plan:
    plan = db.get(Plan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail=f"plan {plan_id} not found")
    return plan


def _version(db: Session, plan_id: int, number: int) -> PlanVersion:
    v = db.scalar(
        select(PlanVersion).where(PlanVersion.plan_id == plan_id, PlanVersion.number == number)
    )
    if v is None:
        _plan(db, plan_id)
        raise HTTPException(status_code=404, detail=f"plan {plan_id} has no version {number}")
    return v


def add_version(
    db: Session,
    plan: Plan,
    scenario_json: str,
    *,
    note: str = "",
    label: str = "",
    number: int | None = None,
    created_at: datetime | None = None,
) -> PlanVersion:
    """Append a version. Call inside a write transaction: with BEGIN IMMEDIATE (db/engine.py) the
    max-number read and the insert cannot interleave with another save."""
    if number is None:
        last = db.scalar(select(func.max(PlanVersion.number)).where(PlanVersion.plan_id == plan.id))
        number = (last or 0) + 1
    now = utcnow()
    v = PlanVersion(
        plan=plan,
        number=number,
        schema_version=SCHEMA_VERSION,
        scenario_json=scenario_json,
        label=label,
        note=note,
        created_at=created_at or now,
    )
    db.add(v)
    plan.updated_at = now
    if plan.draft_json is not None or plan.draft_rev > 0:
        plan.draft_rev += 1  # an open editor holding the old draft must not write over it
    plan.draft_json = None
    plan.draft_base_version = None
    plan.draft_updated_at = None
    db.flush()
    return v


def _result_json(db: Session, v: PlanVersion) -> str:
    """Projection result for a saved version, from the cache when engine and rules match."""
    ev, rh = engine_version(), rules_hash(rules_dir())
    hit = db.scalar(
        select(ResultCache.result_json).where(
            ResultCache.version_id == v.id,
            ResultCache.engine_version == ev,
            ResultCache.rules_hash == rh,
        )
    )
    if hit is not None:
        return hit
    scenario = Scenario.model_validate(_stored_scenario(v))
    text = compute_projection(scenario).model_dump_json()
    db.add(ResultCache(version_id=v.id, engine_version=ev, rules_hash=rh, result_json=text))
    return text


def _headline(result_json: str) -> Headline:
    return headline_of(ProjectionResult.model_validate_json(result_json))


def headline_of(r: ProjectionResult) -> Headline:
    s = r.summary
    return Headline(
        lifetime_federal_tax=str(s.lifetime_federal_tax),
        lifetime_additional_tax=str(s.lifetime_additional_tax),
        lifetime_leftover_spent=str(s.lifetime_leftover_spent),
        lifetime_surplus_spent=str(s.lifetime_surplus_spent),
        lifetime_reinvested=str(s.lifetime_reinvested),
        lifetime_cliff_costs=str(s.lifetime_cliff_costs),
        lifetime_aca_cliff_loss=str(s.lifetime_aca_cliff_loss),
        lifetime_irmaa_surcharge=str(s.lifetime_irmaa_surcharge),
        lifetime_aca_credit=str(s.lifetime_aca_credit),
        near_cliff_years=len(s.near_cliff_years),
        ending_balance=str(s.ending_balance),
        ending_balance_real=str(s.ending_balance_real),
        end_year=r.end_year,
        first_shortfall_year=s.shortfall_years[0] if s.shortfall_years else None,
        shortfall_years=len(s.shortfall_years),
        net_to_heirs=str(s.net_to_heirs) if s.net_to_heirs is not None else None,
        tax_on_heirs=str(s.tax_on_heirs) if s.tax_on_heirs is not None else None,
    )


def headline_from_json(result_json: str) -> Headline:
    """The headline numbers of a serialized projection result."""
    return _headline(result_json)


def _error_text(err: HTTPException) -> str:
    d = err.detail
    if isinstance(d, dict) and "message" in d:
        return str(d["message"])
    if isinstance(d, list) and d and isinstance(d[0], dict):
        return "; ".join(str(e.get("msg", "")) for e in d)
    return str(d)


def _export_version(v: PlanVersion) -> dict[str, Any]:
    return {
        "number": v.number,
        "schema_version": SCHEMA_VERSION,
        "label": v.label,
        "note": v.note,
        "created_at": v.created_at.isoformat(),
        "scenario": _stored_scenario(v),
    }


def _export(plan: Plan, versions: list[PlanVersion], kind: str) -> dict[str, Any]:
    return {
        "format": EXPORT_FORMAT,
        "export_version": EXPORT_VERSION,
        "kind": kind,
        "exported_at": utcnow().isoformat(),
        "engine_version": engine_version(),
        "plan": {
            "name": plan.name,
            "notes": plan.notes,
            "created_at": plan.created_at.isoformat(),
        },
        "versions": [_export_version(v) for v in versions],
    }


def _download(data: dict[str, Any], filename: str) -> Response:
    return Response(
        content=json.dumps(data, indent=2, sort_keys=False),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _today() -> str:
    return utcnow().date().isoformat()


def _free_name(db: Session, name: str) -> str:
    """An imported plan never shares a name with a plan already here."""
    taken = set(db.scalars(select(Plan.name)))
    if name not in taken:
        return name
    candidate = f"{name} (imported)"
    n = 2
    while candidate in taken:
        candidate = f"{name} (imported {n})"
        n += 1
    return candidate


def _slug(name: str) -> str:
    s = "".join(c if c.isalnum() else "-" for c in name.lower()).strip("-")
    return "-".join(p for p in s.split("-") if p)[:60] or "plan"


def _invalid(errors: list[dict[str, Any]]) -> HTTPException:
    return HTTPException(status_code=422, detail=errors)


# --- routes ---------------------------------------------------------------------------------------


@router.get("", response_model=list[PlanSummary])
def list_plans(db: Db, include_archived: bool = False) -> list[PlanSummary]:
    q = select(Plan).order_by(Plan.updated_at.desc(), Plan.id.desc())
    if not include_archived:
        q = q.where(Plan.archived.is_(False))
    return [PlanSummary(**_summary_fields(p)) for p in db.scalars(q)]


@router.post("", response_model=PlanDetail, status_code=201)
def create_plan(body: PlanCreate, db: Db) -> PlanDetail:
    with db.begin():
        plan = Plan(name=body.name, notes=body.notes)
        if body.copied_from is not None:
            plan.copied_from_json = _dump(body.copied_from.model_dump())
        db.add(plan)
        db.flush()
        add_version(db, plan, _scenario_json(body.scenario), note=body.note)
        out = _detail(plan)
    return out


@router.post("/import", response_model=PlanDetail, status_code=201)
def import_plan(db: Db, payload: Annotated[Any, Body()]) -> PlanDetail:
    if not isinstance(payload, dict) or payload.get("format") != EXPORT_FORMAT:
        raise _invalid(
            [
                {
                    "loc": ["body", "format"],
                    "msg": f"not a plan export (expected format {EXPORT_FORMAT!r})",
                    "type": "value_error",
                }
            ]
        )
    if payload.get("export_version") != EXPORT_VERSION:
        raise _invalid(
            [
                {
                    "loc": ["body", "export_version"],
                    "msg": f"unsupported export_version {payload.get('export_version')!r}; "
                    f"this app reads {EXPORT_VERSION}",
                    "type": "value_error",
                }
            ]
        )
    try:
        file = ExportFile.model_validate(payload)
    except ValidationError as err:
        raise _invalid(
            [
                {"loc": ["body", *e["loc"]], "msg": e["msg"], "type": e["type"]}
                for e in err.errors(include_url=False, include_context=False)
            ]
        ) from None
    numbers = [v.number for v in file.versions]
    if len(set(numbers)) != len(numbers):
        raise _invalid(
            [
                {
                    "loc": ["body", "versions"],
                    "msg": "duplicate version numbers",
                    "type": "value_error",
                }
            ]
        )
    errors: list[dict[str, Any]] = []
    scenarios: list[str] = []
    for i, v in enumerate(file.versions):
        loc: list[str | int] = ["body", "versions", i]
        try:
            data = upgrade_scenario(v.scenario, v.schema_version)
        except UnsupportedSchemaVersion as err:
            errors.append({"loc": [*loc, "schema_version"], "msg": str(err), "type": "value_error"})
            continue
        try:
            scenarios.append(_scenario_json(Scenario.model_validate(data)))
        except ValidationError as err:
            errors.extend(
                {"loc": [*loc, "scenario", *e["loc"]], "msg": e["msg"], "type": e["type"]}
                for e in err.errors(include_url=False, include_context=False)
            )
    if errors:
        raise _invalid(errors)
    with db.begin():
        plan = Plan(name=_free_name(db, file.plan.name), notes=file.plan.notes)
        db.add(plan)
        db.flush()
        pairs = sorted(zip(file.versions, scenarios, strict=True), key=lambda p: p[0].number)
        for v, text in pairs:
            add_version(
                db,
                plan,
                text,
                note=v.note,
                label=v.label,
                number=v.number,
                created_at=v.created_at,
            )
        out = _detail(plan)
    return out


@router.get("/{plan_id}", response_model=PlanDetail)
def get_plan(plan_id: int, db: Db) -> PlanDetail:
    return _detail(_plan(db, plan_id))


@router.patch("/{plan_id}", response_model=PlanDetail)
def update_plan(plan_id: int, body: PlanUpdate, db: Db) -> PlanDetail:
    with db.begin():
        plan = _plan(db, plan_id)
        for field in ("name", "notes", "archived"):
            value = getattr(body, field)
            if value is not None:
                setattr(plan, field, value)
        plan.updated_at = utcnow()
        out = _detail(plan)
    return out


@router.delete("/{plan_id}", status_code=204)
def delete_plan(plan_id: int, db: Db) -> Response:
    with db.begin():
        db.delete(_plan(db, plan_id))
    return Response(status_code=204)


def _if_match(value: str | None) -> int | None:
    """The `If-Match` header as a draft revision (`3` or `"3"`); None when absent."""
    if value is None:
        return None
    try:
        return int(value.strip().removeprefix("W/").strip('"'))
    except ValueError:
        raise HTTPException(
            status_code=400, detail="If-Match must be a draft revision number"
        ) from None


def stale_draft(plan: Plan) -> HTTPException:
    """409 for a draft write made against an older revision: carries the plan as it is now, so
    the browser can reload the draft and reapply its unsaved fields without another request."""
    return HTTPException(
        status_code=409,
        detail={
            "message": f"draft is at revision {plan.draft_rev}; reload it before saving",
            "draft_rev": plan.draft_rev,
            "plan": _detail(plan).model_dump(mode="json"),
        },
    )


@router.put("/{plan_id}/draft", response_model=PlanDetail)
def save_draft(
    plan_id: int,
    body: DraftIn,
    db: Db,
    request: Request,
    if_match: Annotated[str | None, Header()] = None,
) -> PlanDetail:
    expected = _if_match(if_match)
    with db.begin():
        plan = _plan(db, plan_id)
        if expected is not None and expected != plan.draft_rev:
            raise stale_draft(plan)
        change = write_draft(db, plan, body.scenario, source="ui", base_version=body.base_version)
        event = None if change is None else change_event(plan, change)
        out = _detail(plan)
    if event is not None:
        request.app.state.events.publish("draft.changed", event)
    return out


@router.get("/{plan_id}/changes", response_model=list[ChangeOut])
def list_draft_changes(
    plan_id: int, db: Db, limit: Annotated[int, Query(ge=1, le=200)] = 50
) -> list[ChangeOut]:
    """The draft's change log, newest first (the snapshot kept for undo is not sent)."""
    _plan(db, plan_id)
    return [change_out(c) for c in list_changes(db, plan_id, limit)]


@router.post("/{plan_id}/undo", response_model=UndoOut)
def undo_last_change(plan_id: int, db: Db, request: Request) -> UndoOut:
    """Undo the newest draft change (a chat edit, an autosave or an earlier undo)."""
    with db.begin():
        plan = _plan(db, plan_id)
        try:
            change = undo_draft(db, plan, "ui")
        except NothingToUndo:
            raise HTTPException(status_code=409, detail="nothing to undo") from None
        event = change_event(plan, change)
        out = UndoOut(change=change_out(change), plan=_detail(plan))
    request.app.state.events.publish("draft.changed", event)
    return out


@router.delete("/{plan_id}/draft", response_model=PlanDetail)
def discard_draft(plan_id: int, db: Db, request: Request) -> PlanDetail:
    with db.begin():
        plan = _plan(db, plan_id)
        drop_draft(db, plan, "ui")
        out = _detail(plan)
    request.app.state.events.publish(
        "draft.changed",
        {
            "plan_id": plan_id,
            "rev": out.draft_rev,
            "source": "ui",
            "summary": "Draft discarded",
            "paths": [],
            "deltas": None,
        },
    )
    return out


@router.get("/{plan_id}/versions", response_model=list[VersionInfo])
def list_versions(plan_id: int, db: Db) -> list[VersionInfo]:
    return [_version_info(v) for v in _plan(db, plan_id).versions]


@router.post("/{plan_id}/versions", response_model=VersionDetail, status_code=201)
def save_version(plan_id: int, body: VersionCreate, db: Db) -> VersionDetail:
    with db.begin():
        plan = _plan(db, plan_id)
        v = add_version(db, plan, _scenario_json(body.scenario), note=body.note, label=body.label)
        out = _version_detail(v)
    return out


def _version_detail(v: PlanVersion) -> VersionDetail:
    return VersionDetail(
        **_version_info(v).model_dump(), plan_id=v.plan_id, scenario=_stored_scenario(v)
    )


@router.get("/{plan_id}/versions/{number}", response_model=VersionDetail)
def get_version(plan_id: int, number: int, db: Db) -> VersionDetail:
    return _version_detail(_version(db, plan_id, number))


@router.patch("/{plan_id}/versions/{number}", response_model=VersionDetail)
def update_version(plan_id: int, number: int, body: VersionUpdate, db: Db) -> VersionDetail:
    with db.begin():
        v = _version(db, plan_id, number)
        if body.label is not None:
            v.label = body.label
        if body.note is not None:
            v.note = body.note
        out = _version_detail(v)
    return out


@router.post("/{plan_id}/versions/{number}/restore", response_model=VersionDetail, status_code=201)
def restore_version(
    plan_id: int, number: int, db: Db, body: RestoreBody | None = None
) -> VersionDetail:
    with db.begin():
        old = _version(db, plan_id, number)
        text = _dump(_stored_scenario(old))
        note = body.note if body and body.note is not None else f"Restored from version {number}"
        v = add_version(db, old.plan, text, note=note, label=old.label)
        out = _version_detail(v)
    return out


@router.post("/{plan_id}/versions/{number}/run", response_model=ProjectionResult)
def run_version(plan_id: int, number: int, db: Db, request: Request) -> Response:
    ev, rh = engine_version(), rules_hash(rules_dir())
    with db.begin():
        v = _version(db, plan_id, number)
        hit = db.scalar(
            select(ResultCache.result_json).where(
                ResultCache.version_id == v.id,
                ResultCache.engine_version == ev,
                ResultCache.rules_hash == rh,
            )
        )
        scenario = None if hit is not None else Scenario.model_validate(_stored_scenario(v))
    if hit is not None:
        return cached_response(hit.encode(), True)
    assert scenario is not None
    # Outside the transaction above: the cache writes through its own session.
    body, was_hit = cached_projection(request.app.state.projection_cache, scenario)
    with db.begin():
        db.add(
            ResultCache(
                version_id=v.id, engine_version=ev, rules_hash=rh, result_json=body.decode()
            )
        )
    return cached_response(body, was_hit)


@router.get("/{plan_id}/versions/{number}/export")
def export_version(plan_id: int, number: int, db: Db) -> Response:
    v = _version(db, plan_id, number)
    name = f"{_slug(v.plan.name)}-v{number}-{_today()}.json"
    return _download(_export(v.plan, [v], "version"), name)


@router.get("/{plan_id}/export")
def export_plan(plan_id: int, db: Db) -> Response:
    plan = _plan(db, plan_id)
    name = f"{_slug(plan.name)}-{_today()}.json"
    return _download(_export(plan, list(plan.versions), "plan"), name)


@router.get("/{plan_id}/diff", response_model=DiffOut)
def diff_versions(
    plan_id: int,
    db: Db,
    a: Annotated[int, Query(ge=1)],
    b: Annotated[int, Query(ge=1)],
    results: bool = False,
) -> DiffOut:
    with db.begin():
        va, vb = _version(db, plan_id, a), _version(db, plan_id, b)
        out = DiffOut(
            a=_version_info(va),
            b=_version_info(vb),
            changes=diff_json(_stored_scenario(va), _stored_scenario(vb)),
        )
        if results:
            out.results = {"a": _headline_or_error(db, va), "b": _headline_or_error(db, vb)}
    return out


def _headline_or_error(db: Session, v: PlanVersion) -> HeadlineOrError:
    try:
        return HeadlineOrError(headline=_headline(_result_json(db, v)))
    except HTTPException as err:
        return HeadlineOrError(error=_error_text(err))
