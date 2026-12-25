"""`desktop-port.json` in the data folder: where the running desktop app listens (port and pid).

The launcher writes it once the server is healthy and removes it on exit; the stdio shim reads it
to find the app without any URL in Claude Desktop's config. A file left behind by a crash is
harmless: `live_url` only returns an address that answers `/api/health`.
"""

from __future__ import annotations

import contextlib
import json
import os
import urllib.request
from pathlib import Path

FILENAME = "desktop-port.json"
HOST = "127.0.0.1"


def write(data_dir: Path, port: int) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    path = data_dir / FILENAME
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"port": port, "pid": os.getpid()}))
    tmp.replace(path)


def remove(data_dir: Path) -> None:
    with contextlib.suppress(OSError):
        (data_dir / FILENAME).unlink()


def _healthy(base: str) -> bool:
    try:
        with urllib.request.urlopen(f"{base}/api/health", timeout=2) as r:
            return bool(r.status == 200)
    except OSError:
        return False


def live_url(data_dir: Path) -> str | None:
    """Base URL (no path) of the running desktop app, or None when it is not running."""
    try:
        info = json.loads((data_dir / FILENAME).read_text())
        base = f"http://{HOST}:{int(info['port'])}"
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return base if _healthy(base) else None
