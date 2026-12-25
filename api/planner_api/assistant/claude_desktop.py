"""One-click "Connect to Claude Desktop" for the desktop app.

`POST /api/assistant/claude-desktop` makes sure an MCP token exists and adds one entry,
`mcpServers["retirement-planner"]`, to Claude Desktop's config file; `DELETE` removes only that
entry. Every other key and server is kept. The old file is copied to
`claude_desktop_config.json.bak-<timestamp>` first (the 3 newest are kept), the new file is written
through a temp file and an atomic replace, and a file that is not valid JSON is never touched.
Desktop installs only (409 elsewhere, like `/api/update/apply`).
"""

from __future__ import annotations

import contextlib
import json
import os
import sys
from collections.abc import Mapping
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from planner_api.assistant.secrets import make_token, read_token
from planner_api.version import environment

SERVER_NAME = "retirement-planner"
CONFIG_NAME = "claude_desktop_config.json"
KEEP_BACKUPS = 3

NOT_DESKTOP = (
    "Connecting Claude Desktop is only available in the desktop app. For Docker or Olares, "
    "follow the manual steps in docs/CHAT.md."
)

router = APIRouter(prefix="/api/assistant", tags=["assistant"])


class ConfigError(Exception):
    """The config file cannot be changed safely; the message says why, in plain words."""


def config_path(env: Mapping[str, str], platform: str, home: Path | None = None) -> Path:
    home = home or Path(env.get("HOME") or env.get("USERPROFILE") or "~").expanduser()
    if platform == "win32":
        appdata = env.get("APPDATA")
        base = Path(appdata) if appdata else home / "AppData" / "Roaming"
        return base / "Claude" / CONFIG_NAME
    if platform == "darwin":
        return home / "Library" / "Application Support" / "Claude" / CONFIG_NAME
    xdg = env.get("XDG_CONFIG_HOME")
    return (Path(xdg) if xdg else home / ".config") / "Claude" / CONFIG_NAME


def claude_found(env: Mapping[str, str], platform: str, path: Path) -> bool:
    """Best guess that Claude Desktop is installed: its config folder or a usual install folder."""
    if path.parent.is_dir():
        return True
    if platform == "win32":
        local = env.get("LOCALAPPDATA")
        return bool(local) and any(
            (Path(local) / name).is_dir() for name in ("AnthropicClaude", "Programs/Claude")
        )
    if platform == "darwin":
        home = Path(env.get("HOME", "~")).expanduser()
        return (
            Path("/Applications/Claude.app").is_dir() or (home / "Applications/Claude.app").is_dir()
        )
    return False


def server_entry(data_dir: Path) -> dict[str, Any]:
    """The command Claude Desktop runs: this very program in shim mode (stable across updates)."""
    if getattr(sys, "frozen", False):
        return {"command": sys.executable, "args": ["--mcp-shim"]}
    return {
        "command": sys.executable,
        "args": [
            "-m",
            "planner_api.assistant.stdio_shim",
            "--desktop",
            "--data-dir",
            str(data_dir),
        ],
    }


def read_config(path: Path) -> dict[str, Any]:
    """The parsed config; {} when there is no file yet. Anything unreadable raises ConfigError."""
    try:
        text = path.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        return {}
    except OSError as err:
        raise ConfigError(f"Could not read {path}: {err.strerror or err}") from err
    if not text.strip():
        return {}
    try:
        data = json.loads(text)
    except ValueError as err:
        raise ConfigError(
            f"Claude Desktop's settings file ({path}) is not valid JSON, so it was left "
            "unchanged. Fix or delete that file, then try again."
        ) from err
    if not isinstance(data, dict) or not isinstance(data.get("mcpServers", {}), dict):
        raise ConfigError(
            f"Claude Desktop's settings file ({path}) has an unexpected layout, so it was left "
            "unchanged."
        )
    return data


def _backup(path: Path, now: datetime) -> None:
    if not path.exists():
        return
    stamp = now.strftime("%Y%m%d-%H%M%S")
    target = path.with_name(f"{path.name}.bak-{stamp}")
    n = 1
    while target.exists():
        n += 1
        target = path.with_name(f"{path.name}.bak-{stamp}-{n}")
    target.write_bytes(path.read_bytes())
    backups = sorted(
        path.parent.glob(f"{path.name}.bak-*"), key=lambda p: (p.stat().st_mtime, p.name)
    )
    for old in backups[:-KEEP_BACKUPS]:
        with contextlib.suppress(OSError):
            old.unlink()


def _write(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    try:
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(tmp, path)
    except OSError as err:
        with contextlib.suppress(OSError):
            tmp.unlink()
        raise ConfigError(f"Could not write {path}: {err.strerror or err}") from err


def is_connected(path: Path, entry: dict[str, Any]) -> bool:
    try:
        servers = read_config(path).get("mcpServers", {})
    except ConfigError:
        return False
    return bool(servers.get(SERVER_NAME) == entry)


def connect(path: Path, entry: dict[str, Any], now: datetime | None = None) -> bool:
    """Add or replace our entry. Returns False (and writes nothing) when it is already in place."""
    data = read_config(path)
    servers = data.setdefault("mcpServers", {})
    if servers.get(SERVER_NAME) == entry:
        return False
    servers[SERVER_NAME] = entry
    _backup(path, now or datetime.now())
    _write(path, data)
    return True


def disconnect(path: Path, now: datetime | None = None) -> bool:
    """Remove only our entry. Returns False (and writes nothing) when it was not there."""
    data = read_config(path)
    servers = data.get("mcpServers", {})
    if SERVER_NAME not in servers:
        return False
    del servers[SERVER_NAME]
    _backup(path, now or datetime.now())
    _write(path, data)
    return True


# --- routes --------------------------------------------------------------------------------------


def _data_dir(request: Request) -> Path:
    directory: Path = request.app.state.data_dir
    return directory


def _desktop_only() -> None:
    if environment() != "desktop":
        raise HTTPException(status_code=409, detail=NOT_DESKTOP)


def _status(request: Request) -> dict[str, Any]:
    path = config_path(os.environ, sys.platform)
    return {
        "supported": True,
        "config_path": str(path),
        "connected": is_connected(path, server_entry(_data_dir(request))),
        "claude_found": claude_found(os.environ, sys.platform, path),
    }


@router.get("/claude-desktop")
def get_claude_desktop(request: Request) -> dict[str, Any]:
    if environment() != "desktop":
        return {"supported": False, "config_path": None, "connected": False, "claude_found": False}
    return _status(request)


@router.post("/claude-desktop")
def post_claude_desktop(request: Request) -> dict[str, Any]:
    _desktop_only()
    directory = _data_dir(request)
    if read_token(directory) is None:
        make_token(directory)
        if read_token(directory) is None:
            raise HTTPException(
                status_code=409,
                detail="The access token in secrets.json is too short to use. Delete the "
                "mcp_token line from that file and try again.",
            )
    try:
        connect(config_path(os.environ, sys.platform), server_entry(directory))
    except ConfigError as err:
        raise HTTPException(status_code=409, detail=str(err)) from err
    return _status(request)


@router.delete("/claude-desktop")
def delete_claude_desktop(request: Request) -> dict[str, Any]:
    _desktop_only()
    try:
        disconnect(config_path(os.environ, sys.platform))
    except ConfigError as err:
        raise HTTPException(status_code=409, detail=str(err)) from err
    return _status(request)
