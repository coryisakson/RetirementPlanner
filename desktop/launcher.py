"""Desktop launcher: runs the planner API on a free localhost port and shows it in a window.

Used by the PyInstaller bundle (see build_windows.py). The engine and API are the same code the
Docker image runs; this file only wires the environment, a local server, and a window.

    RetirementPlanner.exe             start (or re-open the running instance)
    RetirementPlanner.exe --selftest  run the sample projection in-process, print "OK ...", exit 0
    RetirementPlanner.exe --no-window start without a window or browser (headless; CI uses this)
    RetirementPlanner.exe --mcp-shim  stdio bridge for Claude Desktop; stdout carries only MCP
"""

from __future__ import annotations

import contextlib
import json
import logging
import multiprocessing
import os
import socket
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser
from collections.abc import Callable, Iterator, MutableMapping
from pathlib import Path
from typing import Any

TITLE = "Retirement & Tax Planner"
INSTANCE_FILE = "instance.json"
LOG_FILE = "launcher.log"
HOST = "127.0.0.1"

log = logging.getLogger("rp.launcher")

# Set to leave the window / browser-fallback wait (used by the one-click updater).
QUIT = threading.Event()


def _wait_for_quit() -> None:
    while not QUIT.wait(3600):
        pass


def pick_free_port() -> int:
    with socket.socket() as s:
        s.bind((HOST, 0))
        port: int = s.getsockname()[1]
    return port


def resolve_data_dir(env: MutableMapping[str, str], platform: str) -> Path:
    """Per-user data folder. `RP_DATA_DIR` overrides; mac/Linux fallbacks exist for tests."""
    override = env.get("RP_DATA_DIR")
    if override:
        return Path(override)
    if platform == "win32":
        base = env.get("LOCALAPPDATA") or str(Path(env.get("USERPROFILE", "~")).expanduser())
        return Path(base) / "RetirementPlanner" / "data"
    home = Path(env.get("HOME", "~")).expanduser()
    if platform == "darwin":
        return home / "Library" / "Application Support" / "RetirementPlanner" / "data"
    xdg = env.get("XDG_DATA_HOME")
    return (Path(xdg) if xdg else home / ".local" / "share") / "RetirementPlanner" / "data"


def bundle_root() -> Path:
    """PyInstaller's unpack folder when frozen, else the repository root."""
    meipass = getattr(sys, "_MEIPASS", None)
    return Path(meipass) if meipass else Path(__file__).resolve().parents[1]


def configure_env(env: MutableMapping[str, str], data_dir: Path, bundle: Path) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    env["DATA_DIR"] = str(data_dir)
    env["STATIC_DIR"] = str(bundle / "web" / "dist")
    env["RULES_DIR"] = str(bundle / "rules")
    env["HISTORICAL_DIR"] = str(bundle / "data" / "historical")
    env["RP_ENVIRONMENT"] = "desktop"


@contextlib.contextmanager
def _scoped_env(data_dir: Path) -> Iterator[None]:
    keys = ("DATA_DIR", "STATIC_DIR", "RULES_DIR", "HISTORICAL_DIR", "RP_ENVIRONMENT")
    saved = {k: os.environ.get(k) for k in keys}
    try:
        configure_env(os.environ, data_dir, bundle_root())
        yield
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _healthy(url: str) -> bool:
    try:
        with urllib.request.urlopen(f"{url}/api/health", timeout=2) as r:
            return bool(r.status == 200)
    except OSError:
        return False


def acquire_instance(data_dir: Path, port: int) -> str | None:
    """Claim the single-instance slot. Returns the URL of a live instance, or None if we own it."""
    data_dir.mkdir(parents=True, exist_ok=True)
    path = data_dir / INSTANCE_FILE
    try:
        info = json.loads(path.read_text())
        url = f"http://{HOST}:{int(info['port'])}"
        if _healthy(url):
            return url
    except (OSError, ValueError, KeyError, TypeError):
        pass
    path.write_text(json.dumps({"port": port, "pid": os.getpid()}))
    return None


def release_instance(data_dir: Path) -> None:
    with contextlib.suppress(OSError):
        (data_dir / INSTANCE_FILE).unlink()


def run_selftest() -> int:
    """Sample projection through the API app, in process, against the bundled rules."""
    try:
        from fastapi.testclient import TestClient

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            with _scoped_env(tmp_path / "data"):
                from planner_api.main import create_app

                app = create_app(
                    static_dir=bundle_root() / "web" / "dist", db_path=tmp_path / "data" / "t.db"
                )
                with TestClient(app) as client:
                    health = client.get("/api/health")
                    health.raise_for_status()
                    sample = client.get("/api/projection/sample")
                    sample.raise_for_status()
                    run = client.post("/api/projection/run", json=sample.json())
                    run.raise_for_status()
                    body = run.json()
                    rows = body["rows"]
                    if not rows:
                        raise RuntimeError("projection returned no rows")
                    print(
                        f"OK engine {health.json()['engine_version']} "
                        f"projection {body['start_year']}-{body['end_year']} ({len(rows)} years)"
                    )
        return 0
    except Exception as err:
        print(f"FAIL selftest: {type(err).__name__}: {err}", file=sys.stderr)
        return 1


def request_exit() -> None:
    """Close the window (or release the browser-fallback wait) so `run` can shut down cleanly."""
    QUIT.set()
    try:
        import webview

        for window in list(webview.windows):
            window.destroy()
    except Exception as err:  # no pywebview, or no window open
        log.info("no window to close (%s)", type(err).__name__)


def register_updater(app: Any, data_dir: Path) -> None:
    """Hand the API the one-click updater; it only acts when RP_ENVIRONMENT is "desktop"."""
    from updater import Updater

    from planner_api.version import app_version

    app.state.updater = Updater(
        data_dir=data_dir, current_version=app_version(), exit_app=request_exit
    )


def open_window(url: str, notify: Callable[[str], None], block: bool = True) -> str:
    """Show `url` in a pywebview window; fall back to the default browser. Returns the mode."""
    try:
        import webview

        webview.create_window(TITLE, url)
        webview.start()
        return "window"
    except Exception as err:  # ImportError, or WebView2 missing/failed on Windows
        log.warning("window unavailable (%s: %s); using the browser", type(err).__name__, err)
    notify(f"{TITLE} is open in your web browser at {url}. Close this program to stop it.")
    webbrowser.open(url)
    if block:
        _wait_for_quit()
    return "browser"


def _notify(message: str) -> None:
    log.info(message)
    if sys.platform == "win32":
        import ctypes

        # Non-blocking-ish notice; harmless if it fails.
        with contextlib.suppress(Exception):
            threading.Thread(
                target=ctypes.windll.user32.MessageBoxW,  # type: ignore[attr-defined]
                args=(0, message, TITLE, 0x40),
                daemon=True,
            ).start()
    else:
        print(message)


def _hide_console() -> None:
    if sys.platform == "win32":
        import ctypes

        with contextlib.suppress(Exception):
            hwnd = ctypes.windll.kernel32.GetConsoleWindow()  # type: ignore[attr-defined]
            if hwnd:
                ctypes.windll.user32.ShowWindow(hwnd, 0)  # type: ignore[attr-defined]


def _wait_healthy(url: str, timeout: float = 60.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if _healthy(url):
            return True
        time.sleep(0.25)
    return False


def run(data_dir: Path, window: bool = True) -> int:
    port = pick_free_port()
    existing = acquire_instance(data_dir, port)
    if existing:
        log.info("already running at %s", existing)
        if window:
            webbrowser.open(existing)
        return 0

    import uvicorn

    from planner_api.assistant import desktop_port

    configure_env(os.environ, data_dir, bundle_root())
    from planner_api.main import create_app

    app = create_app(static_dir=bundle_root() / "web" / "dist", db_path=data_dir / "planner.db")
    register_updater(app, data_dir)
    server = uvicorn.Server(
        uvicorn.Config(app, host=HOST, port=port, log_config=None, access_log=False)
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    url = f"http://{HOST}:{port}"
    try:
        if not _wait_healthy(url):
            log.error("server did not become healthy")
            _notify(f"{TITLE} could not start. See {data_dir / LOG_FILE}.")
            return 1
        log.info("serving %s (data in %s)", url, data_dir)
        desktop_port.write(data_dir, port)
        if window:
            open_window(url, _notify)
        else:
            _wait_for_quit()
    finally:
        desktop_port.remove(data_dir)
        server.should_exit = True
        thread.join(timeout=10)
        release_instance(data_dir)
    return 0


def run_mcp_shim(data_dir: Path, args: list[str]) -> int:
    """Claude Desktop's command: the stdio shim, which finds the running app and token itself."""
    from planner_api.assistant import stdio_shim

    stdio_shim.main(["--desktop", "--data-dir", str(data_dir), *args])
    return 0


def main(argv: list[str] | None = None) -> int:
    multiprocessing.freeze_support()
    args = sys.argv[1:] if argv is None else argv
    if "--selftest" in args:
        return run_selftest()

    data_dir = resolve_data_dir(os.environ, sys.platform)
    data_dir.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        filename=data_dir / LOG_FILE,
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    _hide_console()
    if "--mcp-shim" in args:
        return run_mcp_shim(data_dir, [a for a in args if a != "--mcp-shim"])
    try:
        return run(data_dir, window="--no-window" not in args)
    except Exception:
        log.exception("launcher crashed")
        _notify(f"{TITLE} hit an error. Details are in {data_dir / LOG_FILE}.")
        return 1


if __name__ == "__main__":
    sys.exit(main())
