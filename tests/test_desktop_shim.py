"""`RetirementPlanner.exe --mcp-shim` on Linux: the port file, the shim finding the port and token
itself, and the plain-language answer when the app is not running. Synthetic data only."""

from __future__ import annotations

import io
import json
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import anyio
import pytest
import uvicorn
from mcp import Client
from mcp.client.stdio import StdioServerParameters

from planner_api.assistant import desktop_port, stdio_shim
from planner_api.assistant.secrets import make_token
from planner_api.main import create_app

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "desktop"))

import launcher  # noqa: E402

REQUESTS = [
    {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
    {"jsonrpc": "2.0", "method": "notifications/initialized"},
    {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "get_summary"}},
]


class _Health(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *args: Any) -> None:
        pass


@pytest.fixture
def health() -> Iterator[int]:
    srv = HTTPServer(("127.0.0.1", 0), _Health)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield int(srv.server_address[1])
    srv.shutdown()


# --- the port file -------------------------------------------------------------------------------


def test_port_file_is_written_read_and_removed(tmp_path: Path, health: int) -> None:
    desktop_port.write(tmp_path, health)
    info = json.loads((tmp_path / "desktop-port.json").read_text())
    assert info["port"] == health and isinstance(info["pid"], int)
    assert desktop_port.live_url(tmp_path) == f"http://127.0.0.1:{health}"
    desktop_port.remove(tmp_path)
    assert not (tmp_path / "desktop-port.json").exists()
    desktop_port.remove(tmp_path)  # already gone: no error
    assert desktop_port.live_url(tmp_path) is None


def test_a_stale_or_broken_port_file_means_not_running(tmp_path: Path) -> None:
    desktop_port.write(tmp_path, launcher.pick_free_port())  # nothing listens there
    assert desktop_port.live_url(tmp_path) is None
    (tmp_path / "desktop-port.json").write_text("not json")
    assert desktop_port.live_url(tmp_path) is None
    (tmp_path / "desktop-port.json").write_text('{"pid": 1}')
    assert desktop_port.live_url(tmp_path) is None


def test_the_launcher_writes_the_port_file_while_running_and_removes_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for key in ("DATA_DIR", "STATIC_DIR", "RULES_DIR", "HISTORICAL_DIR", "RP_ENVIRONMENT"):
        monkeypatch.setenv(key, "x")  # restored afterwards; run() rewrites them
    monkeypatch.setattr(launcher, "bundle_root", lambda: ROOT)
    launcher.QUIT.clear()
    data = tmp_path / "data"
    result: list[int] = []
    thread = threading.Thread(target=lambda: result.append(launcher.run(data, window=False)))
    thread.start()
    try:
        deadline = time.time() + 60
        url = None
        while url is None and time.time() < deadline:
            url = desktop_port.live_url(data)
            time.sleep(0.1)
        assert url, "the app never answered on the port in desktop-port.json"
    finally:
        launcher.QUIT.set()
        thread.join(30)
        launcher.QUIT.clear()
    assert result == [0]
    assert not (data / "desktop-port.json").exists()


# --- the shim finds the app itself ---------------------------------------------------------------


def test_discovery_reads_the_port_and_the_token(
    tmp_path: Path, health: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("RP_MCP_TOKEN", raising=False)
    desktop_port.write(tmp_path, health)
    token = make_token(tmp_path)
    assert token
    assert stdio_shim.resolve_desktop(tmp_path, None, None) == (
        f"http://127.0.0.1:{health}/mcp",
        token,
    )
    # Explicit values win (the Docker/Olares path).
    assert stdio_shim.resolve_desktop(tmp_path, "http://other/mcp", "e" * 20) == (
        "http://other/mcp",
        "e" * 20,
    )


def test_discovery_says_what_to_do_when_it_cannot_connect(
    tmp_path: Path, health: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("RP_MCP_TOKEN", raising=False)
    assert stdio_shim.resolve_desktop(tmp_path, None, None) == stdio_shim.NOT_RUNNING
    desktop_port.write(tmp_path, health)  # running, but never connected: no token yet
    assert stdio_shim.resolve_desktop(tmp_path, None, None) == stdio_shim.NO_TOKEN


def test_not_running_answers_every_request_with_the_plain_message() -> None:
    out = io.StringIO()
    stdio_shim.offline(
        io.StringIO("\n".join(json.dumps(r) for r in REQUESTS) + "\nnot json\n"), out
    )
    replies = [json.loads(line) for line in out.getvalue().splitlines()]
    assert [r["id"] for r in replies] == [1, 2]  # the notification gets no answer
    assert all(
        r["error"]["message"] == "Open Retirement Planner first, then try again." for r in replies
    )


def _run_shim(cmd: list[str], tmp_path: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        input="\n".join(json.dumps(r) for r in REQUESTS) + "\n",
        capture_output=True,
        text=True,
        timeout=60,
        env={"PATH": "/usr/bin:/bin", "RP_DATA_DIR": str(tmp_path)},
        check=False,
    )


def test_module_shim_offline_exits_cleanly_and_stdout_is_only_protocol(tmp_path: Path) -> None:
    done = _run_shim(
        [
            sys.executable,
            "-m",
            "planner_api.assistant.stdio_shim",
            "--desktop",
            "--data-dir",
            str(tmp_path),
        ],
        tmp_path,
    )
    assert done.returncode == 0, done.stderr
    lines = done.stdout.splitlines()
    assert len(lines) == 2 and all(json.loads(x)["jsonrpc"] == "2.0" for x in lines)
    assert "Open Retirement Planner first" in lines[0]


def test_the_launcher_flag_runs_the_shim_without_a_window(tmp_path: Path) -> None:
    done = _run_shim(
        [sys.executable, str(ROOT / "desktop" / "launcher.py"), "--mcp-shim"], tmp_path
    )
    assert done.returncode == 0, done.stderr
    lines = done.stdout.splitlines()
    assert len(lines) == 2 and "Open Retirement Planner first" in lines[1]


def test_the_desktop_shim_reaches_a_running_app_with_no_url_or_token(tmp_path: Path) -> None:
    data = tmp_path / "data"
    token = make_token(data)
    assert token
    app = create_app(static_dir=tmp_path, db_path=data / "planner.db")
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 20
    while not server.started and time.time() < deadline:
        time.sleep(0.02)
    assert server.started
    try:
        desktop_port.write(data, server.servers[0].sockets[0].getsockname()[1])
        params = StdioServerParameters(
            command=sys.executable,
            args=["-m", "planner_api.assistant.stdio_shim", "--desktop", "--data-dir", str(data)],
            env={"PATH": "/usr/bin:/bin"},
        )

        async def go() -> int:
            async with Client(params) as c:
                return len((await c.list_tools()).tools)

        assert anyio.run(go) == 7
    finally:
        server.should_exit = True
        thread.join(20)
