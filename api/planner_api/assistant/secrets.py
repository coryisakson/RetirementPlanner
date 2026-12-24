"""The MCP access token: from `RP_MCP_TOKEN`, else `mcp_token` in `secrets.json` next to the
database. Nothing else in the app reads this file, and plan exports and versions never carry it.

`python -m planner_api.assistant.secrets` makes a token and stores it (once; it prints the token
only when it creates one).
"""

from __future__ import annotations

import json
import os
import secrets
from pathlib import Path

ENV_TOKEN = "RP_MCP_TOKEN"
FILENAME = "secrets.json"
MIN_TOKEN_LENGTH = 16


def secrets_path(directory: Path) -> Path:
    return directory / FILENAME


def read_token(directory: Path) -> str | None:
    """The configured token, or None (MCP stays off). The file is read on every request, so a new
    or changed token takes effect without a restart; a too-short token counts as not set."""
    env = os.environ.get(ENV_TOKEN, "").strip()
    token = env or _from_file(secrets_path(directory))
    return token if token and len(token) >= MIN_TOKEN_LENGTH else None


def _from_file(path: Path) -> str | None:
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    value = data.get("mcp_token") if isinstance(data, dict) else None
    return value.strip() if isinstance(value, str) else None


def make_token(directory: Path) -> str | None:
    """Store a new random token in `secrets.json` unless one is set there. Returns it when made."""
    path = secrets_path(directory)
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    if _from_file(path):
        return None
    token = secrets.token_urlsafe(32)
    data["mcp_token"] = token
    directory.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent=2)
    tmp.replace(path)
    return token


def main() -> None:
    from planner_api.db.engine import data_dir

    directory = data_dir()
    token = make_token(directory)
    if token is None:
        print(f"{secrets_path(directory)} already has an mcp_token; it was not changed.")
    else:
        print(f"Wrote mcp_token to {secrets_path(directory)} (mode 600). Token:\n{token}")


if __name__ == "__main__":
    main()
