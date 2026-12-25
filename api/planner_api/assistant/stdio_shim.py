"""A stdio shim for MCP clients that can only start a local command (Claude Desktop's config file):
it speaks MCP over stdin/stdout and forwards every message to the planner's Streamable HTTP
endpoint, with the bearer token. It holds no state and talks only to the URL it is given.

    python -m planner_api.assistant.stdio_shim --url http://127.0.0.1:8080/mcp

The token comes from `--token`, else from the `RP_MCP_TOKEN` environment variable (put it in the
client's `env`, not on the command line, where other users can see it).

Desktop mode (`--desktop --data-dir DIR`, what `RetirementPlanner.exe --mcp-shim` runs): no URL or
token is needed. The port comes from `desktop-port.json` and the token from `secrets.json` in the
data folder. Explicit `--url`, `RP_MCP_URL`, `--token` and `RP_MCP_TOKEN` still win. When the app is
not running, every request is answered with a plain-language error. Nothing but protocol messages
is ever written to stdout.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import TextIO

import anyio
import httpx2
from mcp.client.streamable_http import streamable_http_client
from mcp.server.stdio import stdio_server

from planner_api.assistant import desktop_port
from planner_api.assistant.secrets import read_token

NOT_RUNNING = "Open Retirement Planner first, then try again."
NO_TOKEN = "In Retirement Planner, click Connect to Claude Desktop, then try again."
DEFAULT_URL = "http://127.0.0.1:8080/mcp"


async def bridge(url: str, token: str) -> None:
    http = httpx2.AsyncClient(
        headers={"Authorization": f"Bearer {token}"},
        timeout=httpx2.Timeout(30.0, read=300.0),
    )
    async with (
        http,
        streamable_http_client(url, http_client=http) as (remote_read, remote_write),
        stdio_server() as (local_read, local_write),
    ):

        async def up() -> None:
            async for message in local_read:
                if isinstance(message, Exception):
                    continue
                await remote_write.send(message)

        async def down() -> None:
            async for message in remote_read:
                if isinstance(message, Exception):
                    print(f"planner MCP: {message}", file=sys.stderr)
                    continue
                await local_write.send(message)

        async with anyio.create_task_group() as tg:
            tg.start_soon(up)
            tg.start_soon(down)


def offline(stdin: TextIO, stdout: TextIO, message: str = NOT_RUNNING) -> None:
    """Answer every request (initialize, tools/call, ...) with `message` until stdin closes."""
    for line in stdin:
        try:
            request = json.loads(line)
        except ValueError:
            continue
        if not isinstance(request, dict) or "id" not in request or "method" not in request:
            continue  # notifications and stray responses need no answer
        error = {"code": -32000, "message": message}
        stdout.write(json.dumps({"jsonrpc": "2.0", "id": request["id"], "error": error}) + "\n")
        stdout.flush()


def resolve_desktop(data_dir: Path, url: str | None, token: str | None) -> tuple[str, str] | str:
    """(mcp url, token) for the desktop app, or the plain-language reason it cannot be reached."""
    if url is None:
        base = desktop_port.live_url(data_dir)
        if base is None:
            return NOT_RUNNING
        url = f"{base}/mcp"
    token = token or read_token(data_dir)
    return (url, token) if token else NO_TOKEN


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    parser.add_argument("--url", default=os.environ.get("RP_MCP_URL"))
    parser.add_argument("--token", default=os.environ.get("RP_MCP_TOKEN", ""))
    parser.add_argument("--desktop", action="store_true", help="find the port and token itself")
    parser.add_argument("--data-dir", type=Path, default=None)
    args = parser.parse_args(argv)
    if args.desktop:
        data_dir = args.data_dir
        if data_dir is None:
            from planner_api.db.engine import data_dir as default_data_dir

            data_dir = default_data_dir()
        found = resolve_desktop(data_dir, args.url, args.token)
        if isinstance(found, str):
            offline(sys.stdin, sys.stdout, found)
            return
        anyio.run(bridge, *found)
        return
    if not args.token:
        parser.error("no token: set RP_MCP_TOKEN or pass --token")
    anyio.run(bridge, args.url or DEFAULT_URL, args.token)


if __name__ == "__main__":
    main()
