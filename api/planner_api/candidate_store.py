"""The recommendation search's candidate store on the `recommend_candidate` table.

The engine hands over the candidate scenario hash and the run's path-set hash; this adds the engine
version and rules hash, so a version bump or a rules change is a clean miss. Metrics are stored as
JSON with exact decimal strings. The table is pruned on write to the newest `MAX_ROWS` rows and
`MAX_DAYS` days, whichever removes more."""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import Session, sessionmaker

from planner_api.db.models import RecommendCandidate, utcnow
from planner_engine.recommend.score import Metrics

MAX_ROWS = 5000
MAX_DAYS = 90


class DbCandidateStore:
    def __init__(
        self,
        sessions: sessionmaker[Session],
        engine_version: str,
        rules_hash: str,
        run_id: int | None = None,
    ) -> None:
        self.sessions = sessions
        self.engine_version = engine_version
        self.rules_hash = rules_hash
        self.run_id = run_id

    def _key(self, scenario_hash: str, paths_hash: str) -> tuple[str, str, str, str]:
        return scenario_hash, paths_hash, self.engine_version, self.rules_hash

    def get(self, scenario_hash: str, paths_hash: str) -> Metrics | None:
        with self.sessions() as db:
            row = db.get(RecommendCandidate, self._key(scenario_hash, paths_hash))
            return None if row is None else Metrics.model_validate_json(row.metrics_json)

    def put(self, scenario_hash: str, paths_hash: str, metrics: Metrics) -> None:
        with self.sessions() as db, db.begin():
            db.merge(
                RecommendCandidate(
                    scenario_hash=scenario_hash,
                    paths_hash=paths_hash,
                    engine_version=self.engine_version,
                    rules_hash=self.rules_hash,
                    metrics_json=metrics.model_dump_json(),
                    created_at=utcnow(),
                    run_id=self.run_id,
                )
            )
            db.flush()
            prune(db)


def prune(db: Session) -> None:
    db.execute(
        delete(RecommendCandidate).where(
            RecommendCandidate.created_at < utcnow() - timedelta(days=MAX_DAYS)
        )
    )
    # Nothing to cut while there are fewer than MAX_ROWS rows: the offset finds no row.
    cutoff = db.execute(
        select(RecommendCandidate.created_at)
        .order_by(RecommendCandidate.created_at.desc())
        .offset(MAX_ROWS - 1)
        .limit(1)
    ).scalar()
    if cutoff is not None:
        db.execute(delete(RecommendCandidate).where(RecommendCandidate.created_at < cutoff))
