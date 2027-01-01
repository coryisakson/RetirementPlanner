"""ORM models. Change these only together with a new Alembic migration (a test checks drift).

Scenario inputs are stored as JSON text produced by the engine's Pydantic model, where every
money amount and rate is a decimal string, so nothing is ever stored as a float.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    MetaData,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
)
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, relationship

NAMING = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


def utcnow() -> datetime:
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator[datetime]):
    """Aware UTC datetimes; SQLite keeps no zone, so store naive UTC and re-attach it on read."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: Any, dialect: Dialect) -> datetime | None:
        return None if value is None else value.replace(tzinfo=UTC)


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING)


class Plan(Base):
    __tablename__ = "plan"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    notes: Mapped[str] = mapped_column(Text, default="")
    archived: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    # Work in progress since the last saved version, autosaved by the UI so an edit survives a
    # closed browser. Not validated (a half-typed form may not be a valid scenario yet).
    draft_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    draft_base_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    draft_updated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Counts every draft write (UI autosave, chat edit, undo); never reset, so a stale `If-Match`
    # can never match a later draft. 0 = the draft was never written.
    draft_rev: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # Lineage of a duplicated plan: JSON `{"plan_id": int, "version": int}`, set once at creation.
    # Deliberately not a foreign key: the source plan can be deleted and the copy keeps the record.
    copied_from_json: Mapped[str | None] = mapped_column(Text, nullable=True)

    versions: Mapped[list[PlanVersion]] = relationship(
        back_populates="plan",
        order_by="PlanVersion.number",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class DraftChange(Base):
    """One write to a plan's draft: who made it (`ui` autosave or `chat`), the edit, a one-line
    summary and the full scenario as it was before, so undo is a restore of that snapshot. `rev` is
    the draft revision the write produced. Undo logs itself as a change, so it can be undone."""

    __tablename__ = "draft_change"
    __table_args__ = (UniqueConstraint("plan_id", "rev"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    plan_id: Mapped[int] = mapped_column(ForeignKey("plan.id", ondelete="CASCADE"), index=True)
    rev: Mapped[int] = mapped_column(Integer)
    source: Mapped[str] = mapped_column(String(10))  # "ui" or "chat"
    ops_json: Mapped[str] = mapped_column(Text)
    summary: Mapped[str] = mapped_column(Text)
    scenario_before_json: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class PlanVersion(Base):
    """An immutable snapshot of a plan's scenario inputs. Only `label` and `note` can change."""

    __tablename__ = "plan_version"
    __table_args__ = (UniqueConstraint("plan_id", "number"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    plan_id: Mapped[int] = mapped_column(ForeignKey("plan.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    schema_version: Mapped[int] = mapped_column(Integer)
    scenario_json: Mapped[str] = mapped_column(Text)
    label: Mapped[str] = mapped_column(String(200), default="")
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    plan: Mapped[Plan] = relationship(back_populates="versions")


class ResultCache(Base):
    """A projection result for one version, valid only for the same engine and rule files."""

    __tablename__ = "result_cache"
    __table_args__ = (UniqueConstraint("version_id", "engine_version", "rules_hash"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    version_id: Mapped[int] = mapped_column(
        ForeignKey("plan_version.id", ondelete="CASCADE"), index=True
    )
    engine_version: Mapped[str] = mapped_column(String(50))
    rules_hash: Mapped[str] = mapped_column(String(64))
    result_json: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class LocationProfileRow(Base):
    """A user-created or edited location profile in the library (the seeds come from
    rules/locations/*.yaml and are read-only). Plans keep their own copies in the scenario JSON,
    so editing a library profile never changes a saved version."""

    __tablename__ = "location_profile"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    profile_id: Mapped[str] = mapped_column(String(80), unique=True)
    name: Mapped[str] = mapped_column(String(200), default="")
    profile_json: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class AnalysisRun(Base):
    """A stored lever analysis (or claiming, early-claim or timeline comparison) for one version:
    the ranked candidates, the recommendation with its reason, runner-up and score gap, and the
    input snapshot it ran on (CLAUDE.md: recommendations keep all four)."""

    __tablename__ = "analysis_run"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    version_id: Mapped[int] = mapped_column(
        ForeignKey("plan_version.id", ondelete="CASCADE"), index=True
    )
    # "levers", "social_security", "timelines" or "early_claim"
    kind: Mapped[str] = mapped_column(String(50))
    input_hash: Mapped[str] = mapped_column(String(64))
    engine_version: Mapped[str] = mapped_column(String(50))
    rules_hash: Mapped[str] = mapped_column(String(64))
    result_json: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class OptimizerJob(Base):
    """A Roth-conversion optimizer run for one version (step 10). It runs in a background thread;
    the row holds its progress, then the result (schedule, before/after, candidates with the
    reason, runner-up and score gap, the input snapshot) or the error."""

    __tablename__ = "optimizer_job"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    version_id: Mapped[int] = mapped_column(
        ForeignKey("plan_version.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[str] = mapped_column(String(20))  # queued, running, done, failed
    request_json: Mapped[str] = mapped_column(Text)
    evaluations: Mapped[int] = mapped_column(Integer, default=0)
    max_evaluations: Mapped[int] = mapped_column(Integer, default=0)
    best_objective: Mapped[str | None] = mapped_column(String(40), nullable=True)
    input_hash: Mapped[str] = mapped_column(String(64))
    engine_version: Mapped[str] = mapped_column(String(50))
    rules_hash: Mapped[str] = mapped_column(String(64))
    result_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    applied_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class SimulationJob(Base):
    """A Monte Carlo, historical replay or stress run for one version (step 12). It runs in a
    background thread; the row holds its progress, then the result (seed, paths, percentiles,
    success rate, traced paths) or the error. `seed` is stored with the result so the run can
    be reproduced."""

    __tablename__ = "simulation_job"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    version_id: Mapped[int] = mapped_column(
        ForeignKey("plan_version.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[str] = mapped_column(String(20))  # queued, running, done, failed
    request_json: Mapped[str] = mapped_column(Text)
    model: Mapped[str] = mapped_column(String(20))
    seed: Mapped[int] = mapped_column(Integer)
    paths_done: Mapped[int] = mapped_column(Integer, default=0)
    paths_total: Mapped[int] = mapped_column(Integer, default=0)
    success_rate: Mapped[str | None] = mapped_column(String(20), nullable=True)
    input_hash: Mapped[str] = mapped_column(String(64))
    engine_version: Mapped[str] = mapped_column(String(50))
    rules_hash: Mapped[str] = mapped_column(String(64))
    result_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class RecommendationRun(Base):
    """A recommendation run for one version (step 12b). It runs in a background thread; the row
    holds its progress, then the result (each decision with its candidates, reason, runner-up
    and score gap; the input snapshot with the seed and weights) or the error. Every run is a
    new row, so earlier recommendations stay listed after any input or weight change."""

    __tablename__ = "recommendation_run"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    version_id: Mapped[int] = mapped_column(
        ForeignKey("plan_version.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[str] = mapped_column(String(20))  # queued, running, done, failed
    request_json: Mapped[str] = mapped_column(Text)
    weights_json: Mapped[str] = mapped_column(Text)
    seed: Mapped[int] = mapped_column(Integer)
    evaluations: Mapped[int] = mapped_column(Integer, default=0)
    max_evaluations: Mapped[int] = mapped_column(Integer, default=0)
    score: Mapped[str | None] = mapped_column(String(40), nullable=True)
    truncated: Mapped[bool] = mapped_column(Boolean, default=False)
    input_hash: Mapped[str] = mapped_column(String(64))
    engine_version: Mapped[str] = mapped_column(String(50))
    rules_hash: Mapped[str] = mapped_column(String(64))
    result_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    applied_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class RecommendCandidate(Base):
    """The metrics of one evaluated recommendation candidate. A pure function of the primary key
    (candidate scenario hash, path-set hash, engine version, rules hash), so a later run reuses it
    and a version or rules change is a clean miss. `metrics_json` holds exact decimal strings.
    `run_id` only says which run wrote it (informational, no foreign key: it outlives the run)."""

    __tablename__ = "recommend_candidate"

    scenario_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    paths_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    engine_version: Mapped[str] = mapped_column(String(50), primary_key=True)
    rules_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    metrics_json: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    run_id: Mapped[int | None] = mapped_column(Integer, nullable=True)


class AppSetting(Base):
    """Small per-install switches (key to text value), e.g. `update_check`."""

    __tablename__ = "app_setting"

    key: Mapped[str] = mapped_column(Text, primary_key=True)
    value: Mapped[str] = mapped_column(Text)


def get_flag(db: Session, key: str) -> bool | None:
    """An on/off `AppSetting`: None when it was never set."""
    row = db.get(AppSetting, key)
    return None if row is None else row.value == "1"


def set_flag(db: Session, key: str, enabled: bool) -> None:
    """Write an on/off `AppSetting` (the caller commits)."""
    value = "1" if enabled else "0"
    row = db.get(AppSetting, key)
    if row is None:
        db.add(AppSetting(key=key, value=value))
    else:
        row.value = value


class ProjectionCacheRow(Base):
    """A serialized projection result keyed by (scenario, engine version, schema, rules) hash.

    Pure function of its key, so rows are never invalidated, only pruned to the newest 500."""

    __tablename__ = "projection_cache"

    key: Mapped[str] = mapped_column(Text, primary_key=True)
    result_json: Mapped[str] = mapped_column(Text)
    engine_version: Mapped[str] = mapped_column(Text)
    created_at: Mapped[str] = mapped_column(Text)  # ISO-8601 UTC text


class WizardDraft(Base):
    """The unfinished guided new plan (UX I-S6, owner decision D2): one row at most, written once
    step 1 is done and deleted on Create or Cancel. Not a `Plan`, so it never shows in the plans
    list; home shows it as "Finish your new plan". Not validated (a half-filled wizard may not be
    a valid scenario yet)."""

    __tablename__ = "wizard_draft"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    scenario_json: Mapped[str] = mapped_column(Text)
    step: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
