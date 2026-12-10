"""Windows one-click update: download the installer, verify it, back up the database, run it.

Order: validate the check result -> fetch SHA256SUMS -> download the installer (progress) -> verify
the SHA256 (a mismatch deletes the file and stops) -> back up planner.db with SQLite's backup API
(keep the last 3; a failed backup stops everything) -> launch the installer detached with
`/SILENT /CLOSEAPPLICATIONS /RESTARTAPPLICATIONS` -> exit the app.

The installer URL is never taken from the browser: the API passes the server-side check result, and
`validate_asset` accepts only a `RetirementPlanner-Setup-x.y.z.exe` that is a release download of
this project's repository. Network, process launch and app exit are injected so tests run without
any of them.
"""

from __future__ import annotations

import hashlib
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import date
from pathlib import Path
from typing import Any

from planner_api.updates import GITHUB_REPO, UpdateBusy

__all__ = ["ChecksumMismatch", "UpdateBusy", "UpdateError", "Updater"]

BACKUP_KEEP = 3
BACKUP_GLOB = "planner-*.db"
CHUNK = 64 * 1024
MAX_INSTALLER_BYTES = 500 * 1024 * 1024
_SETUP_NAME = re.compile(r"^RetirementPlanner-Setup-\d+\.\d+\.\d+\.exe$")
_SUMS_LINE = re.compile(r"^([0-9a-fA-F]{64})\s+\*?(\S.*)$")
_DOWNLOAD_PREFIX = f"/{GITHUB_REPO}/releases/download/"
_DOWNLOAD_HOST = "github.com"

Progress = Callable[[int, int], None]


class UpdateError(Exception):
    """The update stopped; the message is shown to the user."""


class ChecksumMismatch(UpdateError):
    """The downloaded installer does not match the release's SHA256SUMS."""


# --- pure helpers ---------------------------------------------------------------------------------


def parse_sha256sums(text: str) -> dict[str, str]:
    """`<hex>  <name>` lines (`sha256sum` output, `*` = binary mode) -> {name: lowercase hex}."""
    sums: dict[str, str] = {}
    for line in text.splitlines():
        m = _SUMS_LINE.match(line.strip())
        if m:
            sums[m[2].strip()] = m[1].lower()
    return sums


def expected_hash(sums_text: str, asset_name: str) -> str:
    found = parse_sha256sums(sums_text).get(asset_name)
    if found is None:
        raise UpdateError(f"{asset_name} is not listed in the release's SHA256SUMS; not installing")
    return found


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def verify_installer(path: Path, expected: str) -> None:
    """Raise `ChecksumMismatch` (after deleting the file) unless the SHA256 matches."""
    actual = sha256_of(path)
    if actual != expected.lower():
        path.unlink(missing_ok=True)
        raise ChecksumMismatch(
            "The downloaded installer failed its checksum, so it was deleted and nothing was "
            "installed. Try again later or download it from the release page."
        )


def installer_command(installer: Path) -> list[str]:
    return [
        str(installer),
        "/SILENT",
        "/SUPPRESSMSGBOXES",
        "/NORESTART",
        "/CLOSEAPPLICATIONS",
        "/RESTARTAPPLICATIONS",
        "/RELAUNCH=1",
    ]


def _release_download(url: Any) -> bool:
    if not isinstance(url, str):
        return False
    parts = urllib.parse.urlsplit(url)
    return (
        parts.scheme == "https"
        and parts.hostname == _DOWNLOAD_HOST
        and parts.port is None
        and not parts.username
        and parts.path.startswith(_DOWNLOAD_PREFIX)
        and ".." not in parts.path
    )


def validate_asset(check: dict[str, Any]) -> tuple[str, str, str]:
    """(installer name, installer url, SHA256SUMS url) from a check result, or `UpdateError`."""
    name, url, sums = check.get("asset_name"), check.get("asset_url"), check.get("sha256_url")
    if not isinstance(name, str) or not _SETUP_NAME.match(name):
        raise UpdateError("This release has no Windows installer to download.")
    if not _release_download(url) or not isinstance(url, str):
        raise UpdateError("The installer address is not a release download of this project.")
    if not _release_download(sums) or not isinstance(sums, str):
        raise UpdateError(
            "The release has no SHA256SUMS file, so the installer cannot be verified."
        )
    return name, url, sums


# --- backups --------------------------------------------------------------------------------------


def rotate_backups(directory: Path, keep: int = BACKUP_KEEP) -> list[Path]:
    """Delete all but the `keep` newest `planner-*.db` files; returns what was removed."""
    files = sorted(
        (p for p in directory.glob(BACKUP_GLOB) if p.is_file()),
        key=lambda p: (p.stat().st_mtime, p.name),
        reverse=True,
    )
    removed = files[keep:]
    for p in removed:
        p.unlink(missing_ok=True)
    return removed


def backup_database(db_path: Path, backups_dir: Path, version: str, today: date) -> Path | None:
    """Copy planner.db to `planner-<version>-<date>.db` with SQLite's backup API (consistent even
    while the app has the database open). None if there is no database yet."""
    if not db_path.is_file():
        return None
    backups_dir.mkdir(parents=True, exist_ok=True)
    dest = backups_dir / f"planner-{version}-{today.isoformat()}.db"
    partial = dest.with_suffix(".db.partial")
    src = dst = None
    try:
        src = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True, timeout=30)
        dst = sqlite3.connect(partial)
        src.backup(dst)
        if dst.execute("PRAGMA integrity_check").fetchone() != ("ok",):
            raise sqlite3.DatabaseError("integrity check failed on the copy")
        dst.close()
        dst = None
        partial.replace(dest)
    except (sqlite3.Error, OSError) as err:
        partial.unlink(missing_ok=True)
        raise UpdateError(f"The database backup failed ({err}); nothing was installed.") from err
    finally:
        if dst is not None:
            dst.close()
        if src is not None:
            src.close()
    rotate_backups(backups_dir)
    return dest


# --- real I/O (injected in tests) -----------------------------------------------------------------


def _open(url: str) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "RetirementPlanner-updater"})
    return urllib.request.urlopen(req, timeout=30)


def fetch_text(url: str) -> str:
    with _open(url) as resp:
        data: bytes = resp.read(1_000_000)
    return data.decode("utf-8", errors="replace")


def download_file(url: str, dest: Path, progress: Progress) -> None:
    with _open(url) as resp, dest.open("wb") as out:
        total = int(resp.headers.get("Content-Length") or 0)
        done = 0
        while chunk := resp.read(CHUNK):
            done += len(chunk)
            if done > MAX_INSTALLER_BYTES:
                raise UpdateError("The installer is larger than expected; stopped.")
            out.write(chunk)
            progress(done, total)


def launch_detached(args: list[str]) -> None:
    flags = 0
    if sys.platform == "win32":
        flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    subprocess.Popen(args, creationflags=flags, close_fds=True)


# --- the update job -------------------------------------------------------------------------------


class Updater:
    """Runs one update at a time on a background thread; `status()` is polled by the UI."""

    def __init__(
        self,
        *,
        data_dir: Path,
        current_version: str,
        exit_app: Callable[[], None],
        fetch_text: Callable[[str], str] = fetch_text,
        download: Callable[[str, Path, Progress], None] = download_file,
        launch: Callable[[list[str]], None] = launch_detached,
        temp_root: Path | None = None,
        today: Callable[[], date] = date.today,
    ) -> None:
        self.data_dir = data_dir
        self.current_version = current_version
        self._exit_app = exit_app
        self._fetch_text = fetch_text
        self._download = download
        self._launch = launch
        self._temp_root = temp_root
        self._today = today
        self._lock = threading.Lock()
        self._state: dict[str, Any] = self._fresh("idle")

    @staticmethod
    def _fresh(stage: str) -> dict[str, Any]:
        return {"stage": stage, "bytes_done": 0, "bytes_total": 0, "error": None, "version": None}

    def status(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def _set(self, **changes: Any) -> None:
        with self._lock:
            self._state.update(changes)

    def start(self, check: dict[str, Any]) -> None:
        """Begin in the background; raises `UpdateBusy` if an update is already running."""
        with self._lock:
            if self._state["stage"] in ("downloading", "verifying", "backing_up", "launching"):
                raise UpdateBusy("An update is already in progress.")
            self._state = self._fresh("downloading")
        threading.Thread(target=self.run, args=(check,), daemon=True).start()

    def run(self, check: dict[str, Any]) -> None:
        """The whole sequence, synchronously. Failures end in stage "error", never an exception."""
        temp: Path | None = None
        try:
            if not check.get("newer"):
                raise UpdateError("There is no newer version to install.")
            name, url, sums_url = validate_asset(check)
            self._set(**{**self._fresh("downloading"), "version": check.get("latest")})
            temp_root = self._temp_root
            if temp_root is not None:
                temp_root.mkdir(parents=True, exist_ok=True)
            temp = Path(tempfile.mkdtemp(prefix="rp-update-", dir=temp_root))
            expected = expected_hash(self._fetch_text(sums_url), name)
            installer = temp / name
            self._download(url, installer, lambda d, t: self._set(bytes_done=d, bytes_total=t))
            self._set(stage="verifying")
            verify_installer(installer, expected)
            self._set(stage="backing_up")
            backup_database(
                self.data_dir / "planner.db",
                self.data_dir / "backups",
                self.current_version,
                self._today(),
            )
            self._set(stage="launching")
            self._launch(installer_command(installer))
        except Exception as err:
            message = str(err) if isinstance(err, UpdateError) else f"{type(err).__name__}: {err}"
            self._set(stage="error", error=message)
            if temp is not None:
                shutil.rmtree(temp, ignore_errors=True)
            return
        self._exit_app()
