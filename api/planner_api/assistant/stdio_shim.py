"""A stdio shim for MCP clients that can only start a local command (Claude Desktop's config file):
it speaks MCP over stdin/stdout and forwards every message to the planner's Streamable HTTP
endpoint, with the bearer token. It holds no state and talks only to the URL it is given.

    python -m planner_api.assistant.stdio_shim --url http://127.0.0.1:8080/mcp

The token comes from `--token`, else from the `RP_MCP_TOKEN` environment variable (put it in the
client's `env`, not on the command line, where other users can see it).
"""

from __future__ import annotations

import argparse
import os
import sys

import anyio
import httpx2
from mcp.client.streamable_http import streamable_http_client
from mcp.server.stdio import stdio_server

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


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--url", default=os.environ.get("RP_MCP_URL", DEFAULT_URL))
    parser.add_argument("--token", default=os.environ.get("RP_MCP_TOKEN", ""))
    args = parser.parse_args(argv)
    if not args.token:
        parser.error("no token: set RP_MCP_TOKEN or pass --token")
    anyio.run(bridge, args.url, args.token)


if __name__ == "__main__":
    main()
