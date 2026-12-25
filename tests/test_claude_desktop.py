"""One-click Claude Desktop connect: the config merge (never loses another key or server, backs up,
refuses invalid JSON), the endpoints (desktop only), and the token working without a restart.
Synthetic data only; the config lives in a temp folder."""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from collections.abc import Iterator
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import anyio
import httpx
import httpx2
import pytest
import uvicorn
from fastapi.testclient import TestClient
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

from planner_api.assistant import claude_desktop as cd
from planner_api.assistant.secrets import read_token
from planner_api.main import create_app

ENTRY = {"command": "C:/Apps/RetirementPlanner.exe", "args": ["--mcp-shim"]}
T0 = datetime(2026, 12, 25, 10, 0, 0)


def _write(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data if isinstance(data, str) else json.dumps(data))


def _load(path: Path) -> Any:
    return json.loads(path.read_text())


def _backups(path: Path) -> list[Path]:
    return sorted(path.parent.glob(path.name + ".bak-*"))


# --- paths ---------------------------------------------------------------------------------------


def test_config_paths_per_platform() -> None:
    win = cd.config_path({"APPDATA": "C:/Users/a/AppData/Roaming"}, "win32")
    assert win == Path("C:/Users/a/AppData/Roaming/Claude/claude_desktop_config.json")
    mac = cd.config_path({"HOME": "/Users/a"}, "darwin")
    assert mac == Path("/Users/a/Library/Application Support/Claude/claude_desktop_config.json")


# --- the merge -----------------------------------------------------------------------------------


def test_connect_creates_folder_and_file(tmp_path: Path) -> None:
    path = tmp_path / "Claude" / cd.CONFIG_NAME
    assert cd.connect(path, ENTRY, T0) is True
    assert _load(path) == {"mcpServers": {"retirement-planner": ENTRY}}
    assert _backups(path) == []  # nothing to back up


def test_connect_keeps_every_other_key_and_server(tmp_path: Path) -> None:
    path = tmp_path / cd.CONFIG_NAME
    other = {
        "theme": "dark",
        "numbers": [1, 2.5, None, True],
        "unicode": "café",
        "mcpServers": {
            "files": {"command": "npx", "args": ["-y", "x"], "env": {"A": "1"}},
            "retirement-planner": {"command": "old"},
        },
    }
    _write(path, other)
    cd.connect(path, ENTRY, T0)
    got = _load(path)
    assert got["mcpServers"]["retirement-planner"] == ENTRY
    expected = json.loads(json.dumps(other))
    expected["mcpServers"]["retirement-planner"] = ENTRY
    assert got == expected
    assert list(got["mcpServers"]) == ["files", "retirement-planner"]  # order kept


def test_connect_backs_up_the_old_file_and_keeps_the_three_newest(tmp_path: Path) -> None:
    path = tmp_path / cd.CONFIG_NAME
    _write(path, {"mcpServers": {}, "marker": 0})
    for i in range(5):
        # A different command each time forces a real write (and so a backup).
        cd.connect(path, {"command": f"c{i}", "args": []}, T0 + timedelta(seconds=i))
        data = _load(path)
        data["marker"] = i + 1
        _write(path, data)
    backups = _backups(path)
    assert len(backups) == 3
    assert backups[-1].name.endswith("-20261225-100004") or "100004" in backups[-1].name
    assert _load(backups[0])["marker"] >= 2  # the oldest ones were pruned


def test_backups_with_the_same_second_do_not_overwrite_each_other(tmp_path: Path) -> None:
    path = tmp_path / cd.CONFIG_NAME
    _write(path, {"mcpServers": {}})
    cd.connect(path, {"command": "a", "args": []}, T0)
    cd.connect(path, {"command": "b", "args": []}, T0)
    assert len(_backups(path)) == 2


def test_connect_is_idempotent_and_writes_nothing_the_second_time(tmp_path: Path) -> None:
    path = tmp_path / cd.CONFIG_NAME
    _write(path, {"mcpServers": {"x": {"command": "y"}}})
    assert cd.connect(path, ENTRY, T0) is True
    before = path.read_bytes()
    assert cd.connect(path, ENTRY, T0 + timedelta(seconds=5)) is False
    assert path.read_bytes() == before
    assert len(_backups(path)) == 1


def test_invalid_json_is_refused_and_the_file_is_untouched(tmp_path: Path) -> None:
    path = tmp_path / cd.CONFIG_NAME
    _write(path, '{"mcpServers": {"x": ')
    before = path.read_bytes()
    with pytest.raises(cd.ConfigError, match="not valid JSON"):
        cd.connect(path, ENTRY, T0)
    with pytest.raises(cd.ConfigError):
        cd.disconnect(path, T0)
    assert path.read_bytes() == before
    assert _backups(path) == []
    assert not list(tmp_path.glob("*.tmp"))


@pytest.mark.parametrize("text", ["[1, 2]", '{"mcpServers": []}', '"just text"'])
def test_unexpected_layouts_are_refused(tmp_path: Path, text: str) -> None:
    path = tmp_path / cd.CONFIG_NAME
    _write(path, text)
    with pytest.raises(cd.ConfigError, match="unexpected layout"):
        cd.connect(path, ENTRY, T0)
    assert path.read_text() == text


def test_a_byte_order_mark_and_an_empty_file_are_fine(tmp_path: Path) -> None:
    path = tmp_path / cd.CONFIG_NAME
    path.write_bytes(b"\xef\xbb\xbf" + json.dumps({"keep": 1}).encode())
    cd.connect(path, ENTRY, T0)
    assert _load(path)["keep"] == 1
    path.write_text("  \n")
    cd.connect(path, {"command": "z", "args": []}, T0)
    assert _load(path) == {"mcpServers": {"retirement-planner": {"command": "z", "args": []}}}


def test_the_write_is_atomic_a_failed_replace_keeps_the_old_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / cd.CONFIG_NAME
    _write(path, {"mcpServers": {"x": {"command": "y"}}})
    before = path.read_bytes()
    seen: list[str] = []

    def boom(src: Any, dst: Any) -> None:
        seen.append(Path(src).read_text())  # the complete new content was in the temp file
        raise OSError(13, "Permission denied")

    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(cd.ConfigError, match="Could not write"):
        cd.connect(path, ENTRY, T0)
    assert json.loads(seen[0])["mcpServers"]["retirement-planner"] == ENTRY
    assert path.read_bytes() == before
    assert not list(tmp_path.glob("*.tmp"))


def test_disconnect_removes_only_our_entry(tmp_path: Path) -> None:
    path = tmp_path / cd.CONFIG_NAME
    _write(path, {"a": 1, "mcpServers": {"files": {"command": "f"}, "retirement-planner": ENTRY}})
    assert cd.disconnect(path, T0) is True
    assert _load(path) == {"a": 1, "mcpServers": {"files": {"command": "f"}}}
    assert len(_backups(path)) == 1
    assert cd.disconnect(path, T0) is False  # nothing left to remove
    assert cd.disconnect(tmp_path / "missing.json", T0) is False
    assert not (tmp_path / "missing.json").exists()


# --- endpoints -----------------------------------------------------------------------------------


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A desktop-like environment whose Claude config lives under tmp_path."""
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    monkeypatch.delenv("RP_MCP_TOKEN", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("APPDATA", str(tmp_path / "config"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setattr(sys, "platform", "linux")
    return tmp_path / "config" / "Claude" / cd.CONFIG_NAME


@pytest.fixture
def client(tmp_path: Path, env: Path) -> Iterator[TestClient]:
    data = tmp_path / "data"
    with TestClient(create_app(static_dir=tmp_path, db_path=data / "planner.db")) as c:
        yield c


def test_get_reports_state(client: TestClient, env: Path) -> None:
    got = client.get("/api/assistant/claude-desktop").json()
    assert got == {
        "supported": True,
        "config_path": str(env),
        "connected": False,
        "claude_found": False,
    }
    env.parent.mkdir(parents=True)
    assert client.get("/api/assistant/claude-desktop").json()["claude_found"] is True


def test_post_makes_a_token_and_writes_the_entry_then_delete_removes_it(
    client: TestClient, env: Path, tmp_path: Path
) -> None:
    _write(env, {"mcpServers": {"files": {"command": "f"}}, "keep": True})
    r = client.post("/api/assistant/claude-desktop")
    assert r.status_code == 200, r.text
    assert r.json()["connected"] is True and r.json()["claude_found"] is True
    config = _load(env)
    assert config["keep"] is True and "files" in config["mcpServers"]
    entry = config["mcpServers"]["retirement-planner"]
    assert entry["command"] == sys.executable  # not frozen here: python itself, same shape
    token = read_token(tmp_path / "data")
    assert token and token not in env.read_text()  # the token is never in Claude's config
    again = client.post("/api/assistant/claude-desktop")
    assert again.json()["connected"] is True
    assert read_token(tmp_path / "data") == token  # an existing token is kept
    assert len(_backups(env)) == 1  # the second connect wrote nothing

    gone = client.delete("/api/assistant/claude-desktop")
    assert gone.status_code == 200 and gone.json()["connected"] is False
    assert _load(env) == {"mcpServers": {"files": {"command": "f"}}, "keep": True}


def test_the_frozen_exe_is_the_command_with_only_the_shim_flag(
    client: TestClient, env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", "C:/Users/a/AppData/Local/Programs/RP/RP.exe")
    client.post("/api/assistant/claude-desktop")
    assert _load(env)["mcpServers"]["retirement-planner"] == {
        "command": "C:/Users/a/AppData/Local/Programs/RP/RP.exe",
        "args": ["--mcp-shim"],
    }


def test_post_refuses_invalid_json_with_a_message_and_no_write(
    client: TestClient, env: Path
) -> None:
    _write(env, "{ nope")
    r = client.post("/api/assistant/claude-desktop")
    assert r.status_code == 409 and "not valid JSON" in r.json()["detail"]
    assert env.read_text() == "{ nope" and _backups(env) == []


def test_non_desktop_installs_get_409(
    tmp_path: Path, env: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("RP_ENVIRONMENT", "docker")
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "d" / "planner.db")) as c:
        assert c.post("/api/assistant/claude-desktop").status_code == 409
        assert c.delete("/api/assistant/claude-desktop").status_code == 409
        got = c.get("/api/assistant/claude-desktop").json()
        assert got["supported"] is False and got["connected"] is False
    assert not env.exists()
    assert read_token(tmp_path / "d") is None  # no token was made either


# --- the new token works without restarting the server -------------------------------------------


def test_a_token_made_while_the_server_runs_is_accepted_at_once(tmp_path: Path, env: Path) -> None:
    app = create_app(static_dir=tmp_path, db_path=tmp_path / "data" / "planner.db")
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 20
    while not server.started and time.time() < deadline:
        time.sleep(0.02)
    assert server.started
    base = f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}"
    try:
        assert httpx.post(f"{base}/mcp", json={}).status_code == 503  # off: no token yet
        assert httpx.post(f"{base}/api/assistant/claude-desktop").status_code == 200
        token = read_token(tmp_path / "data")
        assert token

        async def tools() -> int:
            http = httpx2.AsyncClient(headers={"Authorization": f"Bearer {token}"}, timeout=60)
            async with Client(streamable_http_client(f"{base}/mcp", http_client=http)) as c:
                return len((await c.list_tools()).tools)

        assert anyio.run(tools) == 7
    finally:
        server.should_exit = True
        thread.join(20)


# --- the CI check script, run here against a live app --------------------------------------------


def _check(config: Path) -> Any:
    import subprocess

    script = Path(__file__).resolve().parents[1] / "desktop" / "windows" / "check_connect.py"
    return subprocess.run(
        [sys.executable, "-I", str(script), str(config), "--timeout", "30"],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


def test_check_connect_script_proves_the_written_config_works(tmp_path: Path, env: Path) -> None:
    from planner_api.assistant import desktop_port

    data = tmp_path / "data"
    app = create_app(static_dir=tmp_path, db_path=data / "planner.db")
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 20
    while not server.started and time.time() < deadline:
        time.sleep(0.02)
    assert server.started
    port = server.servers[0].sockets[0].getsockname()[1]
    try:
        assert (
            httpx.post(f"http://127.0.0.1:{port}/api/assistant/claude-desktop").status_code == 200
        )
        desktop_port.write(data, port)
        done = _check(env)
        assert done.returncode == 0, done.stdout + done.stderr
        assert "tools:" in done.stdout and "OK" in done.stdout
        desktop_port.remove(data)  # the app "closes": the shim now answers with the plain error
        closed = _check(env)
        assert closed.returncode != 0
        assert "Open Retirement Planner first" in closed.stdout + closed.stderr
    finally:
        server.should_exit = True
        thread.join(20)
