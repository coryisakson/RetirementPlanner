"""The plan draft as one place both the browser and chat write: revision counter, change log, undo.

Every write goes through `write_draft`, which bumps `plan.draft_rev` and appends a `DraftChange`
holding the scenario as it was before, so undo is a restore of that snapshot. Call these inside a
write transaction (`with db.begin():`); publishing the resulting event is the caller's job, after
the commit.
"""

from __future__ import annotations

import json
from typing import Any, Literal

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from planner_api.db.models import DraftChange, Plan, utcnow
from planner_api.diff import diff_json
from planner_api.scenario_schema import upgrade_scenario

Source = Literal["ui", "chat"]

# Autosave writes a row per pause in typing; keep the newest rows per plan.
MAX_CHANGES_PER_PLAN = 200


class NothingToUndo(Exception):
    """No change to undo: the log is empty, or the draft moved on (saved, discarded) since."""


def dump(data: Any) -> str:
    return json.dumps(data, sort_keys=True, separators=(",", ":"))


def version_scenario(plan: Plan) -> tuple[dict[str, Any], int | None]:
    """The latest saved version's scenario (upgraded to the current schema) and its number."""
    if not plan.versions:
        return {}, None
    v = plan.versions[-1]
    data: dict[str, Any] = json.loads(v.scenario_json)
    return upgrade_scenario(data, v.schema_version), v.number


def _saved_scenario(plan: Plan, number: int | None) -> dict[str, Any] | None:
    """Version `number`'s scenario (upgraded to the current schema), or None if there is none."""
    for v in plan.versions:
        if v.number == number:
            data: dict[str, Any] = json.loads(v.scenario_json)
            return upgrade_scenario(data, v.schema_version)
    return None


def effective_scenario(plan: Plan) -> tuple[dict[str, Any], int | None]:
    """What the plan is right now: the draft if there is one, else the latest version."""
    if plan.draft_json is not None:
        draft: dict[str, Any] = json.loads(plan.draft_json)
        return draft, plan.draft_base_version
    return version_scenario(plan)


def _summarize(paths: list[str]) -> str:
    if not paths:
        return "No field changed"
    shown = ", ".join(paths[:3])
    more = f" and {len(paths) - 3} more" if len(paths) > 3 else ""
    return f"Edited {len(paths)} field{'s' if len(paths) != 1 else ''}: {shown}{more}"


def write_draft(
    db: Session,
    plan: Plan,
    scenario: dict[str, Any],
    *,
    source: Source,
    base_version: int | None = None,
    ops: list[dict[str, Any]] | None = None,
    summary: str | None = None,
) -> DraftChange | None:
    """Replace the draft, bump its revision and log the change. A write that leaves an existing
    draft as it is does nothing and returns None. `base_version` defaults to the draft's own, or
    the latest version when there is no draft yet. A write equal to its base version (edits typed
    back) drops the draft, as an undo back to the version does; with no draft it does nothing."""
    before, before_base = effective_scenario(plan)
    if plan.draft_json is not None and dump(before) == dump(scenario):
        return None
    target = base_version if base_version is not None else before_base
    saved = _saved_scenario(plan, target)
    back = saved is not None and dump(saved) == dump(scenario)
    if back and plan.draft_json is None:
        return None
    changes = diff_json(before, scenario)
    if back:
        plan.draft_json = None
        plan.draft_base_version = None
        plan.draft_updated_at = None
    else:
        plan.draft_json = dump(scenario)
        plan.draft_base_version = target
        plan.draft_updated_at = utcnow()
    plan.draft_rev += 1
    paths = [c.path for c in changes]
    if ops is None:
        ops = [c.model_dump(mode="json") for c in changes[:50]]
    return _log(db, plan, source, ops, summary or _summarize(paths), before)


def _log(
    db: Session,
    plan: Plan,
    source: Source,
    ops: list[dict[str, Any]],
    summary: str,
    before: dict[str, Any],
) -> DraftChange:
    row = DraftChange(
        plan_id=plan.id,
        rev=plan.draft_rev,
        source=source,
        ops_json=dump(ops),
        summary=summary,
        scenario_before_json=dump(before),
    )
    db.add(row)
    db.flush()
    count = db.scalar(select(func.count()).where(DraftChange.plan_id == plan.id)) or 0
    if count > MAX_CHANGES_PER_PLAN:
        cutoff = db.scalar(
            select(DraftChange.rev)
            .where(DraftChange.plan_id == plan.id)
            .order_by(DraftChange.rev.desc())
            .offset(MAX_CHANGES_PER_PLAN - 1)
            .limit(1)
        )
        if cutoff is not None:
            db.execute(
                delete(DraftChange).where(DraftChange.plan_id == plan.id, DraftChange.rev < cutoff)
            )
    return row


def list_changes(db: Session, plan_id: int, limit: int = 50) -> list[DraftChange]:
    q = (
        select(DraftChange)
        .where(DraftChange.plan_id == plan_id)
        .order_by(DraftChange.rev.desc())
        .limit(limit)
    )
    return list(db.scalars(q))


def latest_change(db: Session, plan_id: int) -> DraftChange | None:
    return next(iter(list_changes(db, plan_id, 1)), None)


def drop_draft(db: Session, plan: Plan, source: Source) -> DraftChange | None:
    """Drop the draft and bump its revision. A draft that existed is logged with the version it
    was based on, so undo brings it back; with no draft nothing is logged (UX I-S5, I8)."""
    had = plan.draft_json is not None
    before, base_number = effective_scenario(plan)
    plan.draft_json = None
    plan.draft_base_version = None
    plan.draft_updated_at = None
    plan.draft_rev += 1
    if not had:
        return None
    ops = [{"op": "discard", "base_version": base_number}]
    return _log(db, plan, source, ops, "Discarded changes", before)


def undo_draft(db: Session, plan: Plan, source: Source) -> DraftChange:
    """Restore the scenario from before the newest change and log the undo as its own change (so
    undoing again redoes it). Only valid while the draft is still the one that change produced."""
    last = latest_change(db, plan.id)
    if last is None or last.rev != plan.draft_rev:
        raise NothingToUndo
    current, _ = effective_scenario(plan)
    restored: dict[str, Any] = json.loads(last.scenario_before_json)
    # An undone discard goes back on the version that draft was based on.
    discarded_base = next(
        (o.get("base_version") for o in json.loads(last.ops_json) if o.get("op") == "discard"),
        None,
    )
    base, base_number = version_scenario(plan)
    plan.draft_rev += 1
    plan.draft_updated_at = utcnow()
    if dump(restored) == dump(base):
        # Back to the saved version exactly: nothing is left unsaved, so drop the draft.
        plan.draft_json = None
        plan.draft_base_version = None
    else:
        plan.draft_json = dump(restored)
        plan.draft_base_version = plan.draft_base_version or discarded_base or base_number
    return _log(
        db,
        plan,
        source,
        [{"op": "undo", "of_rev": last.rev}],
        f"Undid: {last.summary}",
        current,
    )


def change_event(
    plan: Plan, change: DraftChange, deltas: dict[str, Any] | None = None
) -> dict[str, Any]:
    """The `draft.changed` payload for a change just made: plan, revision, who, a summary, the
    paths that differ from before and (for chat edits) the headline deltas. Build it inside the
    write transaction, publish it after the commit."""
    before: dict[str, Any] = json.loads(change.scenario_before_json)
    after, _ = effective_scenario(plan)
    paths = [c.path for c in diff_json(before, after)][:100]
    return {
        "plan_id": plan.id,
        "rev": change.rev,
        "source": change.source,
        "summary": change.summary,
        "paths": paths,
        "deltas": deltas,
    }
