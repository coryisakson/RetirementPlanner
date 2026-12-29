"""The app version. One source: the `VERSION` file at the repository root.

It reaches a running app as a `version.txt` file: the PyInstaller bundle and the Docker image both
copy `VERSION` to it (the image points `RP_VERSION_FILE` at it). In a checkout the root `VERSION`
file is read directly; installed package metadata is the last resort, then "dev".
"""

from __future__ import annotations

import os
import re
import sys
from collections.abc import Sequence
from importlib import metadata
from pathlib import Path

_SEMVER = re.compile(r"^\d+\.\d+\.\d+$")
_REPO_ROOT = Path(__file__).resolve().parents[2]
DEV = "dev"
# Set by scripts/bump-app-version.sh, so every build (desktop, Docker, Olares) knows its date.
RELEASE_DATE = "2026-12-29"


def _read(path: Path) -> str | None:
    try:
        text = path.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return text if _SEMVER.match(text) else None


def _default_search() -> list[Path]:
    paths: list[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        paths.append(Path(meipass) / "version.txt")
    paths.append(_REPO_ROOT / "VERSION")
    return paths


def app_version(search: Sequence[Path] | None = None) -> str:
    """`x.y.z` from `RP_VERSION_FILE`, then `search` (default: bundle, repo root), else "dev"."""
    env = os.environ.get("RP_VERSION_FILE")
    candidates = ([Path(env)] if env else []) + list(
        _default_search() if search is None else search
    )
    for path in candidates:
        found = _read(path)
        if found:
            return found
    if search is None:
        try:
            installed = metadata.version("retirement-planner")
        except metadata.PackageNotFoundError:
            return DEV
        if _SEMVER.match(installed):
            return installed
    return DEV


def build_id() -> str:
    """Build identifier (git sha) baked into the image or bundle; "dev" otherwise."""
    return os.environ.get("RP_BUILD") or DEV


def release(version: str) -> dict[str, str]:
    """What the footer shows: the deployed release and its date. A packaged deployment (the
    Olares chart) sets `RP_RELEASE_VERSION` / `RP_RELEASE_DATE`; otherwise the app version and
    the image's build date (`RP_BUILD_DATE`), when there is one."""
    out = {"release": os.environ.get("RP_RELEASE_VERSION") or version}
    date = os.environ.get("RP_RELEASE_DATE") or os.environ.get("RP_BUILD_DATE") or RELEASE_DATE
    out["released"] = date[:10]
    return out


def environment() -> str:
    """Where the app runs: "desktop" (the launcher sets it), "docker" (the image) or "other"."""
    return os.environ.get("RP_ENVIRONMENT") or "other"


def image_tag() -> str | None:
    """The Docker image tag this container was started from (compose passes it), if any."""
    return os.environ.get("RP_IMAGE_TAG") or None
