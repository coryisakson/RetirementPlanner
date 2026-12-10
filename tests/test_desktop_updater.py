"""Windows one-click update, on Linux: checksum, backup rotation, argument building and the update
sequence with the network, the process launch and the app exit all injected. No test touches a real
installer."""

from __future__ import annotations

import hashlib
import os
import sqlite3
import sys
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api import updates
from planner_api.main import create_app

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "desktop"))

import updater  # noqa: E402

HOST = "https://github.com"
SETUP = "RetirementPlanner-Setup-0.2.0.exe"
SETUP_URL = f"{HOST}/coryisakson/RetirementPlanner/releases/download/v0.2.0/{SETUP}"
SUMS_URL = f"{HOST}/coryisakson/RetirementPlanner/releases/download/v0.2.0/SHA256SUMS"
PAYLOAD = b"synthetic installer bytes" * 100
GOOD = hashlib.sha256(PAYLOAD).hexdigest()


def check_result(**over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "current": "0.1.0",
        "latest": "0.2.0",
        "newer": True,
        "asset_name": SETUP,
        "asset_url": SETUP_URL,
        "sha256_url": SUMS_URL,
    }
    body.update(over)
    return body


# --- pure functions -------------------------------------------------------------------------------


def test_parse_sha256sums_handles_text_and_binary_markers() -> None:
    text = f"{GOOD}  {SETUP}\n{'b' * 64} *other.zip\n\n# comment\nnot a line\n"
    assert updater.parse_sha256sums(text) == {SETUP: GOOD, "other.zip": "b" * 64}


def test_expected_hash_requires_the_asset_to_be_listed() -> None:
    assert updater.expected_hash(f"{GOOD.upper()}  {SETUP}\n", SETUP) == GOOD
    with pytest.raises(updater.UpdateError, match="not listed"):
        updater.expected_hash(f"{GOOD}  other.exe\n", SETUP)


def test_sha256_of_file(tmp_path: Path) -> None:
    f = tmp_path / "x.bin"
    f.write_bytes(PAYLOAD)
    assert updater.sha256_of(f) == GOOD


def test_verify_accepts_a_match_and_keeps_the_file(tmp_path: Path) -> None:
    f = tmp_path / SETUP
    f.write_bytes(PAYLOAD)
    updater.verify_installer(f, GOOD)
    assert f.exists()


def test_verify_refuses_a_mismatch_and_deletes_the_file(tmp_path: Path) -> None:
    f = tmp_path / SETUP
    f.write_bytes(PAYLOAD + b"tampered")
    with pytest.raises(updater.ChecksumMismatch):
        updater.verify_installer(f, GOOD)
    assert not f.exists()


def test_installer_command_uses_the_silent_flags(tmp_path: Path) -> None:
    cmd = updater.installer_command(tmp_path / SETUP)
    assert cmd[0] == str(tmp_path / SETUP)
    assert {"/SILENT", "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS"} <= set(cmd)
    assert "/NORESTART" in cmd


@pytest.mark.parametrize(
    "name",
    [
        "evil.exe",
        "..\\RetirementPlanner-Setup-0.2.0.exe",
        "RetirementPlanner-Setup-0.2.0.exe.bat",
        "",
    ],
)
def test_asset_name_must_be_the_installer(name: str) -> None:
    with pytest.raises(updater.UpdateError):
        updater.validate_asset(check_result(asset_name=name))


@pytest.mark.parametrize(
    "url",
    [
        "http://github.com/coryisakson/RetirementPlanner/releases/download/v0.2.0/" + SETUP,
        "https://evil.example/coryisakson/RetirementPlanner/releases/download/v0.2.0/" + SETUP,
        "https://github.com/someone/else/releases/download/v0.2.0/" + SETUP,
        "file:///etc/passwd",
        None,
    ],
)
def test_asset_url_must_be_a_release_download_of_this_repo(url: str | None) -> None:
    with pytest.raises(updater.UpdateError):
        updater.validate_asset(check_result(asset_url=url))


def test_checksum_url_must_also_be_from_this_repo() -> None:
    with pytest.raises(updater.UpdateError):
        updater.validate_asset(check_result(sha256_url="https://evil.example/SHA256SUMS"))
    with pytest.raises(updater.UpdateError):
        updater.validate_asset(check_result(sha256_url=None))


def test_valid_asset_passes() -> None:
    assert updater.validate_asset(check_result()) == (SETUP, SETUP_URL, SUMS_URL)


# --- backups --------------------------------------------------------------------------------------


def make_db(path: Path, rows: int = 3) -> None:
    con = sqlite3.connect(path)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("CREATE TABLE t (n INTEGER)")
    con.executemany("INSERT INTO t VALUES (?)", [(i,) for i in range(rows)])
    con.commit()
    # Leave the connection open: its WAL has not been checkpointed, as in a running app.
    con.close()


def test_backup_uses_sqlite_backup_and_the_named_file(tmp_path: Path) -> None:
    db = tmp_path / "planner.db"
    make_db(db, rows=5)
    out = updater.backup_database(db, tmp_path / "backups", "0.1.0", date(2026, 12, 10))
    assert out == tmp_path / "backups" / "planner-0.1.0-2026-12-10.db"
    con = sqlite3.connect(out)
    assert con.execute("SELECT count(*) FROM t").fetchone() == (5,)
    con.close()


def test_backup_includes_uncheckpointed_wal_content(tmp_path: Path) -> None:
    db = tmp_path / "planner.db"
    make_db(db, rows=1)
    live = sqlite3.connect(db)
    live.execute("PRAGMA wal_autocheckpoint=0")
    live.execute("INSERT INTO t VALUES (99)")
    live.commit()
    out = updater.backup_database(db, tmp_path / "b", "0.1.0", date(2026, 12, 10))
    live.close()
    con = sqlite3.connect(out)
    assert con.execute("SELECT count(*) FROM t").fetchone() == (2,)
    con.close()


def test_backup_without_a_database_returns_none(tmp_path: Path) -> None:
    assert (
        updater.backup_database(tmp_path / "planner.db", tmp_path / "b", "0.1.0", date.today())
        is None
    )


def test_backup_failure_raises_update_error(tmp_path: Path) -> None:
    db = tmp_path / "planner.db"
    db.write_bytes(b"this is not an sqlite database" * 50)
    with pytest.raises(updater.UpdateError, match="backup"):
        updater.backup_database(db, tmp_path / "b", "0.1.0", date(2026, 12, 10))
    assert not list((tmp_path / "b").glob("planner-*.db"))


def test_rotation_keeps_the_three_newest(tmp_path: Path) -> None:
    for i in range(6):
        f = tmp_path / f"planner-0.1.{i}-2026-12-0{i + 1}.db"
        f.write_bytes(b"x")
        os.utime(f, (1_000_000 + i * 100, 1_000_000 + i * 100))
    (tmp_path / "notes.txt").write_text("keep me")
    removed = updater.rotate_backups(tmp_path, keep=3)
    left = sorted(p.name for p in tmp_path.glob("planner-*.db"))
    assert left == [
        "planner-0.1.3-2026-12-04.db",
        "planner-0.1.4-2026-12-05.db",
        "planner-0.1.5-2026-12-06.db",
    ]
    assert len(removed) == 3
    assert (tmp_path / "notes.txt").exists()


def test_rotation_with_few_backups_removes_nothing(tmp_path: Path) -> None:
    (tmp_path / "planner-0.1.0-2026-12-01.db").write_bytes(b"x")
    assert updater.rotate_backups(tmp_path, keep=3) == []


def test_backup_rotates_after_writing(tmp_path: Path) -> None:
    db = tmp_path / "planner.db"
    make_db(db)
    for day in range(1, 6):
        updater.backup_database(db, tmp_path / "b", "0.1.0", date(2026, 12, day))
    assert len(list((tmp_path / "b").glob("planner-*.db"))) == 3


# --- the update sequence --------------------------------------------------------------------------


class Rig:
    """Injected network, launcher and exit; records what happened."""

    def __init__(self, tmp_path: Path, payload: bytes = PAYLOAD, sums: str | None = None) -> None:
        self.tmp = tmp_path
        self.events: list[str] = []
        self.launched: list[list[str]] = []
        self.payload = payload
        self.sums = sums if sums is not None else f"{GOOD}  {SETUP}\n"
        self.downloads: list[str] = []
        (tmp_path / "data").mkdir()
        make_db(tmp_path / "data" / "planner.db")

    def fetch_text(self, url: str) -> str:
        self.events.append("sums")
        return self.sums

    def download(self, url: str, dest: Path, progress: Any) -> None:
        self.events.append("download")
        self.downloads.append(url)
        half = len(self.payload) // 2
        dest.write_bytes(self.payload)
        progress(half, len(self.payload))
        progress(len(self.payload), len(self.payload))

    def launch(self, args: list[str]) -> None:
        self.events.append("launch")
        self.launched.append(args)

    def exit_app(self) -> None:
        self.events.append("exit")

    def make(self) -> updater.Updater:
        return updater.Updater(
            data_dir=self.tmp / "data",
            current_version="0.1.0",
            fetch_text=self.fetch_text,
            download=self.download,
            launch=self.launch,
            exit_app=self.exit_app,
            temp_root=self.tmp / "tmp",
            today=lambda: date(2026, 12, 10),
        )


def test_happy_path_order_and_result(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    up = rig.make()
    up.run(check_result())
    assert rig.events == ["sums", "download", "launch", "exit"]
    assert (tmp_path / "data" / "backups" / "planner-0.1.0-2026-12-10.db").is_file()
    assert up.status()["stage"] == "launching"
    (args,) = rig.launched
    assert Path(args[0]).name == SETUP
    assert Path(args[0]).is_file()
    assert "/SILENT" in args


def test_progress_is_reported(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    seen: list[dict[str, Any]] = []
    up = rig.make()
    original = rig.download

    def spy(url: str, dest: Path, progress: Any) -> None:
        original(url, dest, progress)
        seen.append(up.status())

    rig.download = spy  # type: ignore[method-assign]
    up = rig.make()
    up.run(check_result())
    assert seen[0]["stage"] == "downloading"
    assert seen[0]["bytes_done"] == len(PAYLOAD)
    assert seen[0]["bytes_total"] == len(PAYLOAD)


def test_checksum_mismatch_refuses_deletes_and_never_launches(tmp_path: Path) -> None:
    rig = Rig(tmp_path, sums=f"{'0' * 64}  {SETUP}\n")
    up = rig.make()
    up.run(check_result())
    assert "launch" not in rig.events
    assert "exit" not in rig.events
    st = up.status()
    assert st["stage"] == "error"
    assert "checksum" in st["error"].lower()
    assert not list((tmp_path / "tmp").rglob(SETUP))
    assert not (tmp_path / "data" / "backups").exists()  # refused before touching anything else


def test_missing_checksum_entry_refuses(tmp_path: Path) -> None:
    rig = Rig(tmp_path, sums=f"{GOOD}  other.exe\n")
    up = rig.make()
    up.run(check_result())
    assert up.status()["stage"] == "error"
    assert "launch" not in rig.events
    assert "download" not in rig.events or not list((tmp_path / "tmp").rglob(SETUP))


def test_backup_failure_stops_before_launch(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    (tmp_path / "data" / "planner.db").write_bytes(b"garbage" * 100)
    up = rig.make()
    up.run(check_result())
    assert up.status()["stage"] == "error"
    assert "backup" in up.status()["error"].lower()
    assert "launch" not in rig.events
    assert "exit" not in rig.events


def test_download_failure_is_reported_not_raised(tmp_path: Path) -> None:
    rig = Rig(tmp_path)

    def boom(url: str, dest: Path, progress: Any) -> None:
        raise OSError("connection reset")

    rig.download = boom  # type: ignore[method-assign]
    up = rig.make()
    up.run(check_result())
    assert up.status()["stage"] == "error"
    assert "connection reset" in up.status()["error"]
    assert "launch" not in rig.events


def test_launch_failure_keeps_the_app_running(tmp_path: Path) -> None:
    rig = Rig(tmp_path)

    def nope(args: list[str]) -> None:
        raise OSError("blocked by antivirus")

    rig.launch = nope  # type: ignore[method-assign]
    up = rig.make()
    up.run(check_result())
    assert up.status()["stage"] == "error"
    assert "exit" not in rig.events


def test_bad_check_result_is_refused(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    up = rig.make()
    up.run(check_result(asset_url="https://evil.example/x.exe"))
    assert up.status()["stage"] == "error"
    assert rig.events == []


def test_not_newer_is_refused(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    up = rig.make()
    up.run(check_result(newer=False))
    assert up.status()["stage"] == "error"
    assert rig.events == []


def test_second_start_while_running_is_rejected(tmp_path: Path) -> None:
    up = Rig(tmp_path).make()
    up._state["stage"] = "downloading"
    with pytest.raises(updates.UpdateBusy):
        up.start(check_result())


def test_status_starts_idle(tmp_path: Path) -> None:
    assert Rig(tmp_path).make().status()["stage"] == "idle"


# --- API endpoints --------------------------------------------------------------------------------


class FakeUpdater:
    def __init__(self) -> None:
        self.started: list[dict[str, Any]] = []
        self.busy = False

    def start(self, check: dict[str, Any]) -> None:
        if self.busy:
            raise updates.UpdateBusy("already running")
        self.started.append(check)

    def status(self) -> dict[str, Any]:
        return {"stage": "downloading", "bytes_done": 10, "bytes_total": 100, "error": None}


@pytest.fixture
def api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    updates.reset_cache()
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RP_VERSION_FILE", str(tmp_path / "v.txt"))
    monkeypatch.setenv("RP_UPDATE_CHECK", "1")
    monkeypatch.delenv("RP_ENVIRONMENT", raising=False)
    (tmp_path / "v.txt").write_text("0.1.0\n")
    release = {
        "tag_name": "v0.2.0",
        "body": "notes",
        "assets": [
            {"name": SETUP, "browser_download_url": SETUP_URL},
            {"name": "SHA256SUMS", "browser_download_url": SUMS_URL},
        ],
    }
    import json

    monkeypatch.setattr(updates, "http_get", lambda url, timeout: json.dumps(release).encode())
    monkeypatch.setattr(updates, "_platform", lambda: "win32")
    app = create_app(static_dir=tmp_path, db_path=tmp_path / "t.db")
    app.state.updater = FakeUpdater()
    with TestClient(app) as client:
        yield client, app


def test_apply_is_409_outside_the_desktop_with_manual_instructions(api: Any) -> None:
    client, app = api
    r = client.post("/api/update/apply")
    assert r.status_code == 409
    assert "manual" in r.json()["detail"].lower() or "download" in r.json()["detail"].lower()
    assert app.state.updater.started == []


def test_apply_is_409_when_the_launcher_registered_no_updater(
    api: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, app = api
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    app.state.updater = None
    assert client.post("/api/update/apply").status_code == 409


def test_apply_starts_the_updater_on_the_desktop(api: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app = api
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    r = client.post("/api/update/apply")
    assert r.status_code == 202
    assert r.json()["stage"] == "downloading"
    (started,) = app.state.updater.started
    assert started["latest"] == "0.2.0"
    assert started["asset_url"] == SETUP_URL


def test_apply_takes_no_client_supplied_url(api: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app = api
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    client.post("/api/update/apply", json={"asset_url": "https://evil.example/x.exe"})
    (started,) = app.state.updater.started
    assert started["asset_url"] == SETUP_URL


def test_apply_with_nothing_newer_is_409(api: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app = api
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    Path(os.environ["RP_VERSION_FILE"]).write_text("0.2.0\n")
    assert client.post("/api/update/apply").status_code == 409
    assert app.state.updater.started == []


def test_apply_while_busy_is_409(api: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app = api
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    app.state.updater.busy = True
    assert client.post("/api/update/apply").status_code == 409


def test_status_reports_the_updater_or_unsupported(
    api: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = api
    assert client.get("/api/update/status").json() == {"stage": "idle", "supported": False}
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    body = client.get("/api/update/status").json()
    assert body["stage"] == "downloading"
    assert body["supported"] is True
