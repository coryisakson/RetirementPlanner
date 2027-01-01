"""Persistence: migrations, plans and versions, restore, diff, run cache, export/import, restart.

Every test uses its own SQLite file under tmp_path.
"""

from __future__ import annotations

import copy
import json
import sqlite3
import threading
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from fastapi.testclient import TestClient
from sqlalchemy import inspect
from sqlalchemy.orm import sessionmaker

from planner_api.db.engine import make_engine
from planner_api.db.migrate import upgrade
from planner_api.db.models import Base, Plan
from planner_api.main import create_app
from planner_api.plans import add_version
from planner_api.sample import sample_scenario
from planner_api.scenario_schema import (
    SCHEMA_VERSION,
    UnsupportedSchemaVersion,
    upgrade_scenario,
)
from planner_engine.projection import Scenario


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "data" / "planner.db"


@pytest.fixture
def client(tmp_path: Path, db_path: Path) -> Iterator[TestClient]:
    # `with` runs the lifespan, which creates the directory and migrates.
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as c:
        yield c


def _create(client: TestClient, name: str = "Ours", **extra: Any) -> dict[str, Any]:
    r = client.post("/api/plans", json={"name": name, "scenario": sample_scenario(), **extra})
    assert r.status_code == 201, r.text
    body: dict[str, Any] = r.json()
    return body


def _save(client: TestClient, plan_id: int, scenario: dict[str, Any], note: str = "") -> int:
    r = client.post(f"/api/plans/{plan_id}/versions", json={"scenario": scenario, "note": note})
    assert r.status_code == 201, r.text
    number: int = r.json()["number"]
    return number


def _scenario(client: TestClient, plan_id: int, n: int) -> dict[str, Any]:
    r = client.get(f"/api/plans/{plan_id}/versions/{n}")
    assert r.status_code == 200, r.text
    data: dict[str, Any] = r.json()["scenario"]
    return data


# --- schema ---------------------------------------------------------------------------------------


def test_upgrade_on_empty_file_creates_tables_and_is_idempotent(db_path: Path) -> None:
    db_path.parent.mkdir()
    engine = make_engine(db_path)
    upgrade(engine)
    upgrade(engine)  # second run is a no-op
    names = set(inspect(engine).get_table_names())
    assert {"plan", "plan_version", "result_cache", "alembic_version"} <= names
    with engine.connect() as conn:
        assert conn.exec_driver_sql("PRAGMA journal_mode").scalar() == "wal"
        assert conn.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
    engine.dispose()


def test_models_match_migrations(db_path: Path) -> None:
    db_path.parent.mkdir()
    engine = make_engine(db_path)
    upgrade(engine)
    with engine.connect() as conn:
        ctx = MigrationContext.configure(conn, opts={"compare_type": True})
        assert compare_metadata(ctx, Base.metadata) == []
    engine.dispose()


def test_alembic_cli_config_upgrades(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`alembic upgrade head` with the repo's alembic.ini on an empty DATA_DIR."""
    from alembic import command
    from alembic.config import Config

    root = Path(__file__).resolve().parents[1]
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "cli"))
    command.upgrade(Config(str(root / "alembic.ini")), "head")
    con = sqlite3.connect(tmp_path / "cli" / "planner.db")
    assert con.execute("SELECT version_num FROM alembic_version").fetchone() == (
        "0013",
    )  # 0013: recommend_candidate (0012: wizard_draft, 0011: draft_change, 0010: plan.draft_rev)
    con.close()


def test_entrypoint_migrate_command_uses_data_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """`python -m planner_api.db.migrate` (run by docker/entrypoint.sh), twice."""
    from planner_api.db import migrate

    monkeypatch.setenv("DATA_DIR", str(tmp_path / "vol"))
    migrate.main()
    migrate.main()
    assert "latest schema" in capsys.readouterr().out
    con = sqlite3.connect(tmp_path / "vol" / "planner.db")
    assert con.execute("SELECT version_num FROM alembic_version").fetchall() == [("0013",)]
    con.close()


def test_money_is_stored_as_decimal_strings(client: TestClient, db_path: Path) -> None:
    _create(client)
    con = sqlite3.connect(db_path)
    (text,) = con.execute("SELECT scenario_json FROM plan_version").fetchone()
    con.close()
    data = json.loads(text, parse_float=lambda s: pytest.fail(f"float in stored JSON: {s}"))
    assert data["taxpayer"]["wages"] == "150000.00"


# --- plans and versions ---------------------------------------------------------------------------


def test_create_save_open_restore(client: TestClient) -> None:
    plan = _create(client, note="first")
    pid = plan["id"]
    assert plan["latest_version"] == 1 and plan["versions"][0]["note"] == "first"

    s2 = _scenario(client, pid, 1)
    s2["spending"]["annual"] = "95000.00"
    assert _save(client, pid, s2, "more spending") == 2

    assert _scenario(client, pid, 1)["spending"]["annual"] == "105000.00"  # v1 unchanged
    assert _scenario(client, pid, 2)["spending"]["annual"] == "95000.00"

    r = client.post(f"/api/plans/{pid}/versions/1/restore")
    assert r.status_code == 201
    assert r.json()["number"] == 3 and r.json()["note"] == "Restored from version 1"
    assert _scenario(client, pid, 3) == _scenario(client, pid, 1)
    numbers = [v["number"] for v in client.get(f"/api/plans/{pid}").json()["versions"]]
    assert numbers == [1, 2, 3]


def test_version_label_and_note_editable_scenario_not(client: TestClient) -> None:
    pid = _create(client)["id"]
    r = client.patch(f"/api/plans/{pid}/versions/1", json={"label": "Baseline", "note": "Q4"})
    assert r.status_code == 200 and (r.json()["label"], r.json()["note"]) == ("Baseline", "Q4")
    r = client.patch(f"/api/plans/{pid}/versions/1", json={"scenario": sample_scenario()})
    assert r.status_code == 422


def test_rename_archive_delete(client: TestClient) -> None:
    pid = _create(client, "A")["id"]
    other = _create(client, "B")["id"]
    assert client.patch(f"/api/plans/{pid}", json={"name": "Renamed"}).json()["name"] == "Renamed"
    client.patch(f"/api/plans/{pid}", json={"archived": True})
    assert [p["id"] for p in client.get("/api/plans").json()] == [other]
    listed = client.get("/api/plans", params={"include_archived": True}).json()
    assert {p["id"] for p in listed} == {pid, other}
    assert client.delete(f"/api/plans/{pid}").status_code == 204
    assert client.get(f"/api/plans/{pid}").status_code == 404
    assert client.get(f"/api/plans/{pid}/versions/1").status_code == 404


def test_invalid_scenario_is_rejected_with_path(client: TestClient) -> None:
    pid = _create(client)["id"]
    bad = sample_scenario()
    bad["filing_status"] = "joint"
    r = client.post(f"/api/plans/{pid}/versions", json={"scenario": bad})
    assert r.status_code == 422
    assert ["body", "scenario", "filing_status"] in [e["loc"] for e in r.json()["detail"]]
    assert client.get(f"/api/plans/{pid}").json()["latest_version"] == 1


def test_draft_persists_until_saved(client: TestClient) -> None:
    pid = _create(client)["id"]
    half = sample_scenario()
    half["taxpayer"]["birth_date"] = ""  # mid-edit, not a valid scenario yet
    r = client.put(f"/api/plans/{pid}/draft", json={"scenario": half, "base_version": 1})
    assert r.status_code == 200
    draft = client.get(f"/api/plans/{pid}").json()["draft"]
    assert draft["scenario"]["taxpayer"]["birth_date"] == "" and draft["base_version"] == 1
    _save(client, pid, sample_scenario())
    assert client.get(f"/api/plans/{pid}").json()["draft"] is None


def test_concurrent_saves_get_distinct_numbers(db_path: Path) -> None:
    db_path.parent.mkdir()
    engine = make_engine(db_path)
    upgrade(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    with sessions() as s, s.begin():
        plan = Plan(name="race")
        s.add(plan)
        s.flush()
        pid = plan.id

    errors: list[BaseException] = []
    barrier = threading.Barrier(8)

    def save() -> None:
        try:
            barrier.wait()
            for _ in range(5):
                with sessions() as s, s.begin():
                    p = s.get(Plan, pid)
                    assert p is not None
                    add_version(s, p, "{}")
        except BaseException as err:  # pragma: no cover - reported below
            errors.append(err)

    threads = [threading.Thread(target=save) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    with engine.connect() as conn:
        numbers = [
            r[0]
            for r in conn.exec_driver_sql(
                "SELECT number FROM plan_version WHERE plan_id = ? ORDER BY number", (pid,)
            )
        ]
    assert numbers == list(range(1, 41))
    engine.dispose()


# --- run, diff ------------------------------------------------------------------------------------


def test_run_version_matches_direct_run_and_is_cached(client: TestClient, db_path: Path) -> None:
    pid = _create(client)["id"]
    direct = client.post("/api/projection/run", json=_scenario(client, pid, 1)).json()
    first = client.post(f"/api/plans/{pid}/versions/1/run")
    assert first.status_code == 200 and first.json() == direct
    second = client.post(f"/api/plans/{pid}/versions/1/run")
    assert second.json() == direct
    con = sqlite3.connect(db_path)
    assert con.execute("SELECT count(*) FROM result_cache").fetchone() == (1,)
    con.close()


def test_diff_field_level_and_headline(client: TestClient) -> None:
    pid = _create(client)["id"]
    s2 = _scenario(client, pid, 1)
    s2["spending"]["annual"] = "95000.00"
    s2["accounts"] = [a for a in s2["accounts"] if a["account"]["id"] != "cash"]
    _save(client, pid, s2)
    r = client.get(f"/api/plans/{pid}/diff", params={"a": 1, "b": 2, "results": True})
    assert r.status_code == 200, r.text
    body = r.json()
    changes = {c["path"]: c for c in body["changes"]}
    assert changes["spending.annual"] == {
        "path": "spending.annual",
        "kind": "changed",
        "a": "105000.00",
        "b": "95000.00",
    }
    assert changes["accounts[cash]"]["kind"] == "removed"
    assert len(changes) == 2  # removing one account does not shift the others
    ha, hb = body["results"]["a"]["headline"], body["results"]["b"]["headline"]
    for key in ("lifetime_federal_tax", "ending_balance", "first_shortfall_year"):
        assert key in ha and key in hb
    assert ha["ending_balance"] != hb["ending_balance"]


def test_diff_reports_a_blocked_run_per_side(client: TestClient) -> None:
    pid = _create(client)["id"]
    s2 = _scenario(client, pid, 1)
    s2["taxpayer"]["birth_date"] = "1959-05-05"  # RMD applicable age for 1959 is null
    _save(client, pid, s2)
    body = client.get(f"/api/plans/{pid}/diff", params={"a": 1, "b": 2, "results": True}).json()
    assert body["results"]["a"]["headline"] is not None
    assert "Run blocked" in body["results"]["b"]["error"]


def test_diff_unknown_version_is_404(client: TestClient) -> None:
    pid = _create(client)["id"]
    assert client.get(f"/api/plans/{pid}/diff", params={"a": 1, "b": 9}).status_code == 404


# --- export and import ----------------------------------------------------------------------------


def _strip(export: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(export)
    out.pop("exported_at")
    out["plan"].pop("created_at")
    return out


def test_export_import_round_trip(client: TestClient) -> None:
    pid = _create(client, "Round trip", notes="n", note="v1")["id"]
    s2 = _scenario(client, pid, 1)
    s2["spending"]["annual"] = "91000.00"
    _save(client, pid, s2, "v2")
    client.patch(f"/api/plans/{pid}/versions/2", json={"label": "Lean"})
    r = client.get(f"/api/plans/{pid}/export")
    assert r.status_code == 200
    assert "attachment" in r.headers["content-disposition"]
    original = r.json()
    assert original["format"] == "retirement-planner.plan" and len(original["versions"]) == 2

    imported = client.post("/api/plans/import", json=original)
    assert imported.status_code == 201, imported.text
    new_id = imported.json()["id"]
    assert new_id != pid
    again = client.get(f"/api/plans/{new_id}/export").json()
    # A name clash is marked on import (I-S12); everything else is identical.
    assert again["plan"]["name"] == "Round trip (imported)"
    again["plan"]["name"] = original["plan"]["name"]
    assert _strip(again) == _strip(original)
    assert len(client.get("/api/plans").json()) == 2  # never overwrites

    # Same results either way in (brief §9 item 2).
    a = client.post(f"/api/plans/{pid}/versions/2/run").json()
    b = client.post(f"/api/plans/{new_id}/versions/2/run").json()
    assert a == b


def test_single_version_export_imports_as_a_new_plan(client: TestClient) -> None:
    pid = _create(client)["id"]
    _save(client, pid, sample_scenario())
    one = client.get(f"/api/plans/{pid}/versions/2/export").json()
    assert one["kind"] == "version" and [v["number"] for v in one["versions"]] == [2]
    r = client.post("/api/plans/import", json=one)
    assert r.status_code == 201
    assert [v["number"] for v in r.json()["versions"]] == [2]


@pytest.mark.parametrize(
    ("mutate", "loc", "msg"),
    [
        (lambda d: d.update(format="something else"), ["body", "format"], "not a plan export"),
        (lambda d: d.update(export_version=7), ["body", "export_version"], "export_version 7"),
        (
            lambda d: d["versions"][0].update(schema_version=99),
            ["body", "versions", 0, "schema_version"],
            "unsupported scenario schema_version 99",
        ),
        (
            lambda d: d["versions"][0]["scenario"].update(filing_status="joint"),
            ["body", "versions", 0, "scenario", "filing_status"],
            "",
        ),
        (lambda d: d.update(versions=[]), ["body", "versions"], ""),
    ],
)
def test_bad_import_is_rejected(client: TestClient, mutate: Any, loc: list[Any], msg: str) -> None:
    pid = _create(client)["id"]
    data = client.get(f"/api/plans/{pid}/export").json()
    mutate(data)
    r = client.post("/api/plans/import", json=data)
    assert r.status_code == 422
    errors = r.json()["detail"]
    assert loc in [e["loc"] for e in errors]
    assert msg in " ".join(e["msg"] for e in errors)
    assert len(client.get("/api/plans").json()) == 1


def test_import_of_malformed_json_is_rejected(client: TestClient) -> None:
    r = client.post(
        "/api/plans/import", content=b"{not json", headers={"Content-Type": "application/json"}
    )
    assert r.status_code == 422
    r = client.post("/api/plans/import", json=[1, 2, 3])
    assert r.status_code == 422


# --- restart --------------------------------------------------------------------------------------


def test_restart_on_same_file_keeps_data(tmp_path: Path, db_path: Path) -> None:
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as c1:
        pid = _create(c1, "Survives")["id"]
        s2 = sample_scenario()
        s2["spending"]["annual"] = "70000.00"
        _save(c1, pid, s2, "second")
    with TestClient(create_app(static_dir=tmp_path, db_path=db_path)) as c2:
        plan = c2.get(f"/api/plans/{pid}").json()
        assert plan["name"] == "Survives" and plan["latest_version"] == 2
        assert _scenario(c2, pid, 2)["spending"]["annual"] == "70000.00"


# --- scenario schema migration hook ---------------------------------------------------------------


def test_scenario_schema_migration_hook() -> None:
    v1 = {"name": "x", "spending": {"annual": "1.00"}}
    assert upgrade_scenario(v1, SCHEMA_VERSION) == v1

    def rename(d: dict[str, Any]) -> dict[str, Any]:
        d["spending"]["base"] = d["spending"].pop("annual")
        return d

    out = upgrade_scenario(v1, 1, migrations={1: rename}, target=2)
    assert out == {"name": "x", "spending": {"base": "1.00"}}
    assert v1["spending"] == {"annual": "1.00"}  # input untouched
    for bad in (0, SCHEMA_VERSION + 1, "1", True, None):
        with pytest.raises(UnsupportedSchemaVersion):
            upgrade_scenario(v1, bad)  # type: ignore[arg-type]


def test_schema_v1_scenario_upgrades_to_v2_with_cliff_defaults() -> None:
    """A step 7 (schema 1) scenario has no health, location or law; v2 fills the defaults and the
    result validates and runs exactly as the same scenario with those defaults would."""
    v1 = sample_scenario()
    for key in ("health", "location", "law", "strategy"):
        v1.pop(key, None)
    v2 = upgrade_scenario(v1, 1, target=2)
    assert v2["health"]["coverage"] == [] and v2["health"]["prior_magi"] == {}
    assert v2["location"] is None and v2["law"] == {"aca_subsidy_cliff": None}
    assert "health" not in v1  # input untouched
    upgraded = Scenario.model_validate(v2)
    assert upgraded == Scenario.model_validate(v1)


def test_v1_version_in_db_and_v1_import_are_upgraded(client: TestClient) -> None:
    v1 = sample_scenario()
    for key in ("health", "location", "law"):
        v1.pop(key, None)
    export = {
        "format": "retirement-planner.plan",
        "export_version": 1,
        "plan": {"name": "Old file"},
        "versions": [
            {
                "number": 1,
                "schema_version": 1,
                "created_at": "2026-11-01T00:00:00Z",
                "scenario": v1,
            }
        ],
    }
    r = client.post("/api/plans/import", json=export)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    stored = client.get(f"/api/plans/{pid}/versions/1").json()
    assert stored["schema_version"] == SCHEMA_VERSION
    assert stored["scenario"]["health"]["coverage"] == []
    run = client.post(f"/api/plans/{pid}/versions/1/run")
    assert run.status_code == 200, run.text
    assert "lifetime_cliff_costs" in run.json()["summary"]


def test_export_filenames_carry_the_date(client: TestClient) -> None:
    pid = _create(client, "Retire at 62")["id"]
    today = datetime.now(UTC).date().isoformat()
    whole = client.get(f"/api/plans/{pid}/export").headers["content-disposition"]
    assert f'filename="retire-at-62-{today}.json"' in whole
    one = client.get(f"/api/plans/{pid}/versions/1/export").headers["content-disposition"]
    assert f'filename="retire-at-62-v1-{today}.json"' in one


def test_import_with_a_name_clash_says_imported(client: TestClient) -> None:
    pid = _create(client, "Twin")["id"]
    export = client.get(f"/api/plans/{pid}/export").json()
    first = client.post("/api/plans/import", json=export).json()
    second = client.post("/api/plans/import", json=export).json()
    assert first["name"] == "Twin (imported)"
    assert second["name"] == "Twin (imported 2)"
    export["plan"]["name"] = "Fresh name"
    assert client.post("/api/plans/import", json=export).json()["name"] == "Fresh name"
