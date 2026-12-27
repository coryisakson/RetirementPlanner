"""Update check against the public GitHub Releases of this project.

One unauthenticated request (5 s timeout, a User-Agent, no token) for the latest release, compared
with the running version. The app checks once at start and again when the toggle is switched on,
each on a background thread; after that the result is cached in memory for 6 hours. The copy in
the data folder is only an offline fallback. Every failure becomes `{"error": ...}`: this never
raises and never delays or breaks startup. It is off when `RP_UPDATE_CHECK=0`, or when the
Settings toggle (stored in the database) is off. The toggle defaults to on for the desktop app and
Docker (by `RP_ENVIRONMENT`), else off unless `RP_UPDATE_CHECK=1`.
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
import threading
import time
import urllib.request
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Annotated, Any, Protocol

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, StrictBool
from sqlalchemy.orm import Session, sessionmaker

from planner_api.db.engine import data_dir
from planner_api.db.models import AppSetting
from planner_api.version import app_version, environment, image_tag

GITHUB_REPO = "coryisakson/RetirementPlanner"
LATEST_URL = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
TIMEOUT_SECONDS = 5.0
CACHE_SECONDS = 6 * 3600
ERROR_BACKOFF_SECONDS = 600
CACHE_FILE = "update_check.json"
SETTING_KEY = "update_check"
MAX_BODY_BYTES = 2_000_000

log = logging.getLogger(__name__)

Fetch = Callable[[str, float], bytes]
Version = tuple[int, int, int]

# `v1.2.3`, `1.2.3` or the older `desktop-v1.2.3`; anything with a suffix (-rc1) is a prerelease.
_TAG = re.compile(r"^(?:desktop-)?v?(\d+)\.(\d+)\.(\d+)$")
_PRERELEASE_TAG = re.compile(r"^(?:desktop-)?v?\d+\.\d+\.\d+-\S+$")
_SETUP_EXE = re.compile(r"^RetirementPlanner-Setup-.*\.exe$")


def http_get(url: str, timeout: float) -> bytes:
    """The only network call: GET with a User-Agent and no credentials."""
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": f"RetirementPlanner/{app_version()}",
            "Accept": "application/vnd.github+json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data: bytes = resp.read(MAX_BODY_BYTES)
    return data


def parse_version(text: str) -> Version | None:
    m = _TAG.match(text.strip())
    return (int(m[1]), int(m[2]), int(m[3])) if m else None


def is_newer(latest: str, current: str) -> bool:
    """True when `latest` is a higher x.y.z than `current`. A "dev" build is never newer."""
    a, b = parse_version(latest), parse_version(current)
    return a is not None and b is not None and a > b


# --- cache ----------------------------------------------------------------------------------------

_memory: dict[str, Any] = {}
# One check at a time, so a page load waits for the start-up check instead of asking again.
_lock = threading.Lock()


def reset_cache() -> None:
    _memory.clear()


def _read_disk(cache_dir: Path) -> dict[str, Any] | None:
    try:
        data = json.loads((cache_dir / CACHE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    ok = (
        isinstance(data, dict)
        and isinstance(data.get("fetched_at"), int | float)
        and isinstance(data.get("release"), dict)
    )
    return data if ok else None


def _write_disk(cache_dir: Path, entry: dict[str, Any]) -> None:
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        (cache_dir / CACHE_FILE).write_text(json.dumps(entry), encoding="utf-8")
    except OSError:
        pass  # a read-only data folder only costs us the persistence of the cache


# --- release parsing ------------------------------------------------------------------------------


def _pick_asset(assets: list[Any], platform: str) -> dict[str, Any] | None:
    for a in assets:
        if not isinstance(a, dict):
            continue
        name, url = a.get("name"), a.get("browser_download_url")
        if not isinstance(name, str) or not isinstance(url, str):
            continue
        if platform == "win32" and _SETUP_EXE.match(name):
            return {"name": name, "url": url}
        if platform == "darwin" and name.lower().endswith(".zip") and "mac" in name.lower():
            return {"name": name, "url": url}
    return None


def _sums_url(assets: list[Any]) -> str | None:
    for a in assets:
        if isinstance(a, dict) and a.get("name") == "SHA256SUMS":
            url = a.get("browser_download_url")
            return url if isinstance(url, str) else None
    return None


def summarize_release(payload: Any, platform: str) -> dict[str, Any]:
    """Reduce the GitHub release JSON to what we keep (raises ValueError if it is unusable)."""
    if not isinstance(payload, dict) or not isinstance(payload.get("tag_name"), str):
        raise ValueError("unexpected response from the release server")
    if payload.get("draft") or payload.get("prerelease"):
        return {"latest": None}
    version = parse_version(payload["tag_name"])
    if version is None:
        if _PRERELEASE_TAG.match(payload["tag_name"].strip()):
            return {"latest": None}
        raise ValueError(f"unrecognised release tag {payload['tag_name']!r}")
    assets = payload.get("assets") if isinstance(payload.get("assets"), list) else []
    asset = _pick_asset(assets, platform)
    notes = payload.get("body")
    published = payload.get("published_at")
    page = payload.get("html_url")
    return {
        "latest": ".".join(str(n) for n in version),
        "notes_markdown": notes if isinstance(notes, str) else "",
        "asset_name": asset["name"] if asset else None,
        "asset_url": asset["url"] if asset else None,
        "sha256_url": _sums_url(assets),
        "published_at": published if isinstance(published, str) else None,
        "release_url": page if isinstance(page, str) else None,
    }


def _judge(release: dict[str, Any], current: str) -> dict[str, Any]:
    latest = release.get("latest")
    out: dict[str, Any] = {"current": current}
    out["latest"] = latest
    out["newer"] = bool(latest) and is_newer(latest, current)
    for key in (
        "notes_markdown",
        "asset_name",
        "asset_url",
        "sha256_url",
        "published_at",
        "release_url",
    ):
        out[key] = release.get(key)
    return out


# --- the check ------------------------------------------------------------------------------------


def _platform() -> str:
    return sys.platform


def check_for_update(
    *,
    fetch: Fetch | None = None,
    cache_dir: Path | None = None,
    environ: Mapping[str, str] | None = None,
    current: str | None = None,
    platform: str | None = None,
    now: Callable[[], float] = time.time,
    refresh: bool = False,
) -> dict[str, Any]:
    """Compare the running version with the latest release. Never raises."""
    env = os.environ if environ is None else environ
    current = current or app_version()
    if env.get("RP_UPDATE_CHECK") == "0":
        return {"disabled": True, "current": current}
    try:
        with _lock:
            return _check(
                fetch or http_get, cache_dir, current, platform or _platform(), now, refresh
            )
    except Exception as err:  # the update check must never break the app
        return {"error": f"{type(err).__name__}: {err}"}


def _check(
    fetch: Fetch,
    cache_dir: Path | None,
    current: str,
    platform: str,
    now: Callable[[], float],
    refresh: bool,
) -> dict[str, Any]:
    cache_dir = cache_dir if cache_dir is not None else data_dir()
    t = now()
    if not refresh:
        # Only this process's own result counts as the schedule: a new process asks at once.
        entry = _memory.get("release")
        if _fresh(entry, t, platform):
            return _judge(entry["release"], current)
        failed = _memory.get("error")
        if failed and 0 <= t - failed["at"] < ERROR_BACKOFF_SECONDS:
            return _offline(cache_dir, t, platform, current, failed["message"])
    try:
        payload = json.loads(fetch(LATEST_URL, TIMEOUT_SECONDS))
        release = summarize_release(payload, platform)
    except (OSError, ValueError) as err:  # URLError and timeouts are OSErrors; bad JSON ValueError
        message = f"{type(err).__name__}: {err}"
        _memory["error"] = {"at": t, "message": message}
        return {"error": message} if refresh else _offline(cache_dir, t, platform, current, message)
    _memory.pop("error", None)
    entry = {"fetched_at": t, "platform": platform, "release": release}
    _memory["release"] = entry
    _write_disk(cache_dir, entry)
    return _judge(release, current)


def _fresh(entry: dict[str, Any] | None, t: float, platform: str) -> bool:
    return (
        entry is not None
        and 0 <= t - entry["fetched_at"] < CACHE_SECONDS
        and entry.get("platform") == platform
    )


def _offline(
    cache_dir: Path, t: float, platform: str, current: str, message: str
) -> dict[str, Any]:
    """The request failed: show the last run's result if it is under 6 hours old, else the error."""
    entry = _read_disk(cache_dir)
    if entry is not None and _fresh(entry, t, platform):
        return _judge(entry["release"], current)
    return {"error": message}


# --- background check (start-up and toggle switched on) ------------------------------------------

_background: dict[str, threading.Thread] = {}


def check_in_background(sessions: sessionmaker[Session]) -> None:
    """Check on a daemon thread if the toggle is on; the caller never waits for the network."""

    def run() -> None:
        try:
            with sessions() as db:
                enabled = update_check_enabled(os.environ, _stored(db))
            if enabled:
                check_for_update()
        except Exception:  # never let the check break start-up or the settings request
            log.warning("background update check failed", exc_info=True)

    thread = threading.Thread(target=run, name="update-check", daemon=True)
    _background["last"] = thread
    thread.start()


def wait_for_background(timeout: float) -> bool:
    """For tests: wait for the last background check. True when none is still running."""
    thread = _background.get("last")
    if thread is not None:
        thread.join(timeout)
    return thread is None or not thread.is_alive()


# --- settings toggle ------------------------------------------------------------------------------


def update_check_enabled(env: Mapping[str, str], stored: bool | None) -> bool:
    """env `RP_UPDATE_CHECK=0` wins; then the stored toggle; then the default for the install."""
    if env.get("RP_UPDATE_CHECK") == "0":
        return False
    if stored is not None:
        return stored
    return env.get("RP_ENVIRONMENT") in ("desktop", "docker") or env.get("RP_UPDATE_CHECK") == "1"


router = APIRouter(prefix="/api/update", tags=["update"])


def _get_db(request: Request) -> Any:
    with request.app.state.sessions() as session:
        yield session


Db = Annotated[Session, Depends(_get_db)]


def _stored(db: Session) -> bool | None:
    row = db.get(AppSetting, SETTING_KEY)
    return None if row is None else row.value == "1"


class UpdateSettings(BaseModel):
    enabled: StrictBool


def _settings_body(db: Session) -> dict[str, Any]:
    env = os.environ
    default = update_check_enabled(env, None)
    return {
        "enabled": update_check_enabled(env, _stored(db)),
        "default_enabled": default,
        "locked_by_env": env.get("RP_UPDATE_CHECK") == "0",
        "environment": environment(),
    }


@router.get("/settings")
def get_settings(db: Db) -> dict[str, Any]:
    return _settings_body(db)


@router.put("/settings")
def put_settings(body: UpdateSettings, request: Request, db: Db) -> dict[str, Any]:
    was_enabled = update_check_enabled(os.environ, _stored(db))
    row = db.get(AppSetting, SETTING_KEY)
    if row is None:
        db.add(AppSetting(key=SETTING_KEY, value="1" if body.enabled else "0"))
    else:
        row.value = "1" if body.enabled else "0"
    db.commit()
    if body.enabled and not was_enabled:
        reset_cache()  # switched on: ask now, not when the old result or backoff runs out
        check_in_background(request.app.state.sessions)
    return _settings_body(db)


def _run_check(db: Session, refresh: bool) -> dict[str, Any]:
    if not update_check_enabled(os.environ, _stored(db)):
        return {"disabled": True, "current": app_version()}
    result = check_for_update(refresh=refresh)
    result["environment"] = environment()
    tag = image_tag()
    if tag:
        result["image_tag"] = tag
    return result


@router.get("/check")
def get_check(db: Db, refresh: Annotated[int, Query()] = 0) -> dict[str, Any]:
    return _run_check(db, bool(refresh))


class UpdateBusy(RuntimeError):
    """An update is already running."""


class DesktopUpdater(Protocol):
    """What the desktop launcher registers as `app.state.updater` (see desktop/updater.py)."""

    def start(self, check: dict[str, Any]) -> None: ...

    def status(self) -> dict[str, Any]: ...


MANUAL_UPDATE = (
    "One-click update is only available in the Windows desktop app. Update manually: download the "
    "newer installer (Windows) or run the update script (Docker) as described on the release page."
)


def _desktop_updater(request: Request) -> DesktopUpdater | None:
    if environment() != "desktop":
        return None
    updater: DesktopUpdater | None = getattr(request.app.state, "updater", None)
    return updater


@router.post("/apply", status_code=202)
def post_apply(request: Request, db: Db) -> dict[str, Any]:
    updater = _desktop_updater(request)
    if updater is None:
        raise HTTPException(status_code=409, detail=MANUAL_UPDATE)
    check = _run_check(db, refresh=False)
    if not check.get("newer"):
        raise HTTPException(status_code=409, detail="There is no newer version to install.")
    try:
        updater.start(check)
    except UpdateBusy as err:
        raise HTTPException(status_code=409, detail=str(err)) from err
    return {**updater.status(), "supported": True}


@router.get("/status")
def get_status(request: Request) -> dict[str, Any]:
    updater = _desktop_updater(request)
    if updater is None:
        return {"stage": "idle", "supported": False}
    return {**updater.status(), "supported": True}
