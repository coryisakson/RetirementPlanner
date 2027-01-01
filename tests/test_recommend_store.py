"""Story 1: a recommendation search saves each evaluated candidate's metrics and a later run
reuses them. The store changes where metrics come from, never the search, so a resumed run ends
with the stored result a cold complete run gives. Synthetic data only (`sample_scenario`)."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session, sessionmaker

from planner_api import candidate_store as cs
from planner_api.candidate_store import DbCandidateStore
from planner_api.db.engine import make_engine
from planner_api.db.migrate import upgrade
from planner_api.db.models import RecommendCandidate, utcnow
from planner_api.sample import sample_scenario
from planner_api.simulation import history
from planner_engine.projection import Scenario
from planner_engine.recommend.advisor import SearchStats, recommend, serial_evaluator
from planner_engine.recommend.models import RecommendRequest
from planner_engine.recommend.score import Metrics
from planner_engine.recommend.store import CandidateStore, NoStore
from test_recommend import RULES

PATHS = 3
Key = tuple[str, str]
Outcome = tuple[str, SearchStats, list[int]]


class FakeStore:
    def __init__(self) -> None:
        self.rows: dict[Key, Metrics] = {}

    def get(self, scenario_hash: str, paths_hash: str) -> Metrics | None:
        return self.rows.get((scenario_hash, paths_hash))

    def put(self, scenario_hash: str, paths_hash: str, metrics: Metrics) -> None:
        self.rows[(scenario_hash, paths_hash)] = metrics


def _run(
    store: CandidateStore,
    *,
    max_candidates: int = 500,
    should_stop: bool = False,
    weights: dict[str, str] | None = None,
) -> Outcome:
    """The result JSON (runtime blanked), the stats and the progress counts."""
    stats = SearchStats()
    done: list[int] = []
    body: dict[str, object] = {"paths": PATHS, "seed": 4, "max_candidates": max_candidates}
    if weights:
        body["weights"] = weights
    result = recommend(
        Scenario.model_validate(sample_scenario()),
        RULES,
        history(),
        RecommendRequest.model_validate(body),
        evaluate=serial_evaluator(RULES),
        should_stop=lambda: should_stop,
        progress=lambda d, t: done.append(d),
        stats=stats,
        store=store,
    )
    return result.model_copy(update={"runtime_seconds": None}).model_dump_json(), stats, done


@pytest.fixture(scope="module")
def cold() -> Outcome:
    return _run(NoStore())


def test_default_store_is_a_no_op_and_the_engine_imports_no_api() -> None:
    assert NoStore().get("a", "b") is None
    root = Path(__file__).resolve().parents[1] / "engine" / "planner_engine"
    for p in root.rglob("*.py"):
        assert "planner_api" not in p.read_text(), p


def test_resumed_run_is_byte_identical_and_evaluates_only_the_rest(cold: Outcome) -> None:
    text, stats, _ = cold
    assert stats.evaluated > 20 and stats.store_hits == 0
    store = FakeStore()
    part, pstats, _ = _run(store, max_candidates=20)
    assert '"truncated":true' in part and pstats.evaluated == 20
    assert len(store.rows) == 20  # a candidate row for every physical evaluation
    resumed, rstats, done = _run(store)
    assert resumed == text
    assert rstats.store_hits == 20 and rstats.evaluated == stats.evaluated - 20
    assert done == list(range(1, stats.evaluated + 1))  # hits advance the logical count


def test_hits_count_as_logical_runs_and_skip_the_clock(cold: Outcome) -> None:
    store = FakeStore()
    _run(store)
    # The clock says stop, but every candidate is stored: nothing is physical, nothing stops.
    text, stats, _ = _run(store, should_stop=True)
    assert text == cold[0] and stats.evaluated == 0 and stats.store_hits == cold[1].evaluated
    # max_candidates still limits logical runs, hits included.
    capped, cstats, _ = _run(store, max_candidates=5)
    assert '"evaluations":5' in capped and cstats.store_hits == 5 and cstats.evaluated == 0


def test_a_weights_only_change_evaluates_nothing_new_on_the_same_path(cold: Outcome) -> None:
    store = FakeStore()
    _run(store)
    # Twice the default weights rank every candidate as before, so the search visits the same
    # candidates and all of them are stored: nothing is evaluated.
    twice = {k: "2" for k in ("spending", "success", "stability", "heirs", "worst_case")}
    _, same, _ = _run(store, weights=twice)
    assert same.evaluated == 0 and same.store_hits == cold[1].evaluated
    # Different weights may pick other winners, so the search walks elsewhere and needs a few
    # candidates it has not seen; everything it does revisit is reused.
    _, other, _ = _run(store, weights={"spending": "5", "success": "1"})
    assert other.store_hits > 0 and other.evaluated < cold[1].evaluated


# --- database store -----------------------------------------------------------------------------


@pytest.fixture
def sessions(tmp_path: Path) -> Iterator[sessionmaker[Session]]:
    engine = make_engine(tmp_path / "t.db")
    upgrade(engine)
    yield sessionmaker(engine, expire_on_commit=False)
    engine.dispose()


def _metrics() -> Metrics:
    return Metrics.model_validate(
        {
            "spending": "-0.1234567890123456789012345678",
            "success": "0",
            "stability": "0.999999999999999999999999",
            "heirs": "123456789012.345678901234",
            "worst_case": "-1E+3",
        }
    )


def test_metrics_round_trip_exactly(sessions: sessionmaker[Session]) -> None:
    store = DbCandidateStore(sessions, "v1", "r1")
    m = _metrics()
    store.put("h", "p", m)
    got = store.get("h", "p")
    assert got is not None and got == m
    assert str(got.spending) == "-0.1234567890123456789012345678"
    assert got.success == Decimal(0) and str(got.stability) == "0.999999999999999999999999"
    assert str(got.worst_case) == "-1E+3"  # the exact text, not a float


def test_engine_version_or_rules_change_is_a_miss(sessions: sessionmaker[Session]) -> None:
    DbCandidateStore(sessions, "v1", "r1").put("h", "p", _metrics())
    assert DbCandidateStore(sessions, "v1", "r1").get("h", "p") is not None
    assert DbCandidateStore(sessions, "v2", "r1").get("h", "p") is None
    assert DbCandidateStore(sessions, "v1", "r2").get("h", "p") is None
    assert DbCandidateStore(sessions, "v1", "r1").get("h", "other-paths") is None


def test_eviction_keeps_the_newest_rows_and_drops_old_ones(
    sessions: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(cs, "MAX_ROWS", 3)
    store = DbCandidateStore(sessions, "v1", "r1", run_id=9)
    with sessions() as db, db.begin():  # one row past 90 days
        db.add(
            RecommendCandidate(
                scenario_hash="old",
                paths_hash="p",
                engine_version="v1",
                rules_hash="r1",
                metrics_json=_metrics().model_dump_json(),
                created_at=utcnow() - timedelta(days=cs.MAX_DAYS + 1),
            )
        )
    for i in range(6):
        store.put(f"h{i}", "p", _metrics())
    with sessions() as db:
        left = set(db.scalars(select(RecommendCandidate.scenario_hash)))
        assert db.scalar(select(func.count()).select_from(RecommendCandidate)) == 3
    assert left == {"h3", "h4", "h5"}


def test_truncated_db_run_stores_candidates_and_resumes_byte_identically(
    cold: Outcome, sessions: sessionmaker[Session]
) -> None:
    store = DbCandidateStore(sessions, "v1", "r1", run_id=1)
    _run(store, max_candidates=20)
    with sessions() as db:
        assert db.scalar(select(func.count()).select_from(RecommendCandidate)) == 20
    text, stats, _ = _run(store)
    assert text == cold[0] and stats.store_hits == 20 and stats.evaluated == cold[1].evaluated - 20
