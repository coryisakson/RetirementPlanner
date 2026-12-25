"""Desktop launcher on Linux: port, data dir, env, selftest, instance lock, browser fallback."""

from __future__ import annotations

import json
import socket
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "desktop"))

import launcher  # noqa: E402


def test_pick_free_port_is_bindable_on_localhost() -> None:
    port = launcher.pick_free_port()
    assert 1024 <= port <= 65535
    with socket.socket() as s:
        s.bind(("127.0.0.1", port))


def test_data_dir_env_override_wins() -> None:
    got = launcher.resolve_data_dir({"RP_DATA_DIR": "/tmp/rp-x"}, platform="win32")
    assert got == Path("/tmp/rp-x")


def test_data_dir_windows_uses_localappdata() -> None:
    env = {"LOCALAPPDATA": "/Users/a/AppData/Local"}
    got = launcher.resolve_data_dir(env, platform="win32")
    assert got == Path("/Users/a/AppData/Local/RetirementPlanner/data")


def test_data_dir_mac_and_linux_fallbacks() -> None:
    env = {"HOME": "/home/a"}
    mac = launcher.resolve_data_dir(env, platform="darwin")
    assert mac == Path("/home/a/Library/Application Support/RetirementPlanner/data")
    lin = launcher.resolve_data_dir(env, platform="linux")
    assert lin == Path("/home/a/.local/share/RetirementPlanner/data")
    xdg = launcher.resolve_data_dir({"XDG_DATA_HOME": "/x", "HOME": "/h"}, platform="linux")
    assert xdg == Path("/x/RetirementPlanner/data")


def test_bundle_root_prefers_meipass(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    assert launcher.bundle_root() == ROOT
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    assert launcher.bundle_root() == tmp_path


def test_configure_env_points_at_bundle_and_data(tmp_path: Path) -> None:
    env: dict[str, str] = {}
    launcher.configure_env(env, data_dir=tmp_path / "d", bundle=tmp_path / "b")
    assert env["DATA_DIR"] == str(tmp_path / "d")
    assert env["STATIC_DIR"] == str(tmp_path / "b" / "web" / "dist")
    assert env["RULES_DIR"] == str(tmp_path / "b" / "rules")
    assert env["HISTORICAL_DIR"] == str(tmp_path / "b" / "data" / "historical")
    assert (tmp_path / "d").is_dir()


def test_selftest_passes_in_process_with_repo_rules(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("RP_DATA_DIR", str(tmp_path / "data"))
    assert launcher.run_selftest() == 0
    assert capsys.readouterr().out.startswith("OK ")


def test_selftest_fails_nonzero_when_rules_missing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("RP_DATA_DIR", str(tmp_path / "data"))
    empty = tmp_path / "empty"
    empty.mkdir()
    monkeypatch.setattr(launcher, "bundle_root", lambda: empty)
    assert launcher.run_selftest() != 0
    assert "FAIL" in capsys.readouterr().err


class _Health(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *args: Any) -> None:
        pass


def _serve() -> tuple[HTTPServer, int]:
    srv = HTTPServer(("127.0.0.1", 0), _Health)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def test_instance_lock_first_wins_second_gets_existing_url(tmp_path: Path) -> None:
    first = launcher.acquire_instance(tmp_path, port=4321)
    assert first is None  # we own it; nothing existing
    srv, port = _serve()
    try:
        (tmp_path / launcher.INSTANCE_FILE).write_text(json.dumps({"port": port, "pid": 1}))
        existing = launcher.acquire_instance(tmp_path, port=9999)
        assert existing == f"http://127.0.0.1:{port}"
    finally:
        srv.shutdown()


def test_instance_lock_stale_file_is_taken_over(tmp_path: Path) -> None:
    dead = launcher.pick_free_port()  # nothing listens there
    (tmp_path / launcher.INSTANCE_FILE).write_text(json.dumps({"port": dead, "pid": 1}))
    assert launcher.acquire_instance(tmp_path, port=5555) is None
    assert json.loads((tmp_path / launcher.INSTANCE_FILE).read_text())["port"] == 5555


def test_instance_lock_corrupt_file_is_taken_over(tmp_path: Path) -> None:
    (tmp_path / launcher.INSTANCE_FILE).write_text("not json")
    assert launcher.acquire_instance(tmp_path, port=5556) is None


def test_window_falls_back_to_browser_without_pywebview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    opened: list[str] = []
    monkeypatch.setitem(sys.modules, "webview", None)  # makes `import webview` raise ImportError
    monkeypatch.setattr(launcher.webbrowser, "open", lambda url: opened.append(url) or True)
    notices: list[str] = []
    mode = launcher.open_window("http://127.0.0.1:1234", notify=notices.append, block=False)
    assert mode == "browser"
    assert opened == ["http://127.0.0.1:1234"]
    assert notices and "browser" in notices[0].lower()


def test_window_uses_pywebview_when_available(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[Any] = []

    class FakeWebview:
        @staticmethod
        def create_window(title: str, url: str, **kw: Any) -> None:
            calls.append((title, url))

        @staticmethod
        def start() -> None:
            calls.append("start")

    monkeypatch.setitem(sys.modules, "webview", FakeWebview)
    mode = launcher.open_window("http://127.0.0.1:1", notify=lambda m: None)
    assert mode == "window"
    assert calls == [("Retirement & Tax Planner", "http://127.0.0.1:1"), "start"]


def test_window_falls_back_when_webview_start_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    class Broken:
        @staticmethod
        def create_window(title: str, url: str, **kw: Any) -> None:
            pass

        @staticmethod
        def start() -> None:
            raise RuntimeError("WebView2 missing")

    opened: list[str] = []
    monkeypatch.setitem(sys.modules, "webview", Broken)
    monkeypatch.setattr(launcher.webbrowser, "open", lambda url: opened.append(url) or True)
    mode = launcher.open_window("http://127.0.0.1:2", notify=lambda m: None, block=False)
    assert mode == "browser" and opened == ["http://127.0.0.1:2"]


def test_installer_is_per_user_and_keeps_data() -> None:
    iss = (ROOT / "desktop" / "windows" / "installer.iss").read_text()
    assert "PrivilegesRequired=lowest" in iss
    assert "AppVersion={#AppVersion}" in iss
    assert "postinstall" in iss and "desktopicon" in iss
    assert "UninstallDelete" not in iss  # the data folder is never removed


def test_build_args_bundle_web_rules_and_history() -> None:
    import build_windows

    joined = " ".join(build_windows.pyinstaller_args())
    for needle in ("web/dist", "rules", "data/historical", "planner_api/migrations"):
        assert needle in joined


def test_build_args_collect_what_the_mcp_shim_imports() -> None:
    import build_windows

    args = build_windows.pyinstaller_args()
    for pkg in ("mcp", "httpx2", "anyio"):
        assert args[args.index(pkg) - 1] == "--collect-all"


def test_configure_env_marks_the_desktop_environment(tmp_path: Path) -> None:
    env: dict[str, str] = {}
    launcher.configure_env(env, data_dir=tmp_path / "d", bundle=tmp_path / "b")
    assert env["RP_ENVIRONMENT"] == "desktop"


def test_request_exit_releases_the_browser_fallback_wait() -> None:
    launcher.QUIT.clear()
    launcher.request_exit()
    assert launcher.QUIT.is_set()
    launcher.QUIT.clear()


def test_updater_is_registered_on_the_app(tmp_path: Path) -> None:
    from fastapi import FastAPI

    app = FastAPI()
    launcher.register_updater(app, tmp_path)
    assert app.state.updater.data_dir == tmp_path


def test_installer_relaunches_after_a_silent_update() -> None:
    iss = (ROOT / "desktop" / "windows" / "installer.iss").read_text()
    assert "RELAUNCH" in iss
    assert "skipifsilent" in iss  # the normal "Launch" checkbox still skips silent installs


def test_ci_proves_the_connect_flow_on_the_installed_exe() -> None:
    text = (ROOT / ".github" / "workflows" / "desktop-windows.yml").read_text()
    assert text.index("--selftest") < text.index("check_connect.py")  # existing steps kept
    for needle in ("--no-window", "/api/assistant/claude-desktop", "--expect-command", "--tools 7"):
        assert needle in text
