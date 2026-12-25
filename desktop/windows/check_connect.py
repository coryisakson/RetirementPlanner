"""CI proof for "Connect to Claude Desktop": read the config the app wrote, run the command in
it the way Claude Desktop does, and speak MCP to it over stdin/stdout.

    python check_connect.py CONFIG_JSON [--expect-command EXE] [--tools 7] [--timeout 60]

Checks: the config has `mcpServers["retirement-planner"]` (pointing at EXE when given); the command
answers `initialize` and `tools/list` with the expected number of tools; and every line it printed
on stdout is a JSON-RPC message (stdout is the protocol channel). Exit 0 on success.
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

NAME = "retirement-planner"


def _same_path(a: str, b: str) -> bool:
    return os.path.normcase(os.path.normpath(a)) == os.path.normcase(os.path.normpath(b))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("config", type=Path)
    parser.add_argument("--expect-command")
    parser.add_argument("--tools", type=int, default=7)
    parser.add_argument("--timeout", type=float, default=60.0)
    args = parser.parse_args(argv)

    entry = json.loads(args.config.read_text(encoding="utf-8-sig"))["mcpServers"][NAME]
    if args.expect_command and not _same_path(entry["command"], args.expect_command):
        print(f"FAIL: config command {entry['command']!r} is not {args.expect_command!r}")
        return 1
    print(f"config command: {entry['command']} {entry.get('args', [])}")

    proc = subprocess.Popen(
        [entry["command"], *entry.get("args", [])],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        env={**os.environ, **entry.get("env", {})},
    )
    assert proc.stdin and proc.stdout
    lines: queue.Queue[str | None] = queue.Queue()
    seen: list[str] = []

    def pump() -> None:
        assert proc.stdout
        for line in proc.stdout:
            lines.put(line)
        lines.put(None)

    threading.Thread(target=pump, daemon=True).start()

    def send(message: dict[str, Any]) -> None:
        assert proc.stdin
        proc.stdin.write(json.dumps(message) + "\n")
        proc.stdin.flush()

    def reply(request_id: int) -> dict[str, Any]:
        while True:
            try:
                line = lines.get(timeout=args.timeout)
            except queue.Empty:
                raise SystemExit(
                    f"FAIL: no answer to request {request_id} in {args.timeout}s"
                ) from None
            if line is None:
                stderr = proc.stderr.read() if proc.stderr else ""
                raise SystemExit(f"FAIL: the command exited early; stderr: {stderr}")
            seen.append(line)
            message = json.loads(line)  # a non-JSON line on stdout breaks the protocol: fail
            if message.get("id") == request_id:
                if "error" in message:
                    raise SystemExit(f"FAIL: {message['error']}")
                return dict(message["result"])

    try:
        send(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": {"name": "check_connect", "version": "1"},
                },
            }
        )
        info = reply(1)
        print(f"initialize ok: {info.get('serverInfo')}")
        send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        send({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        tools = [t["name"] for t in reply(2)["tools"]]
        print(f"tools: {tools}")
        if len(tools) != args.tools:
            print(f"FAIL: expected {args.tools} tools, got {len(tools)}")
            return 1
    finally:
        proc.stdin.close()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
    print("OK: every stdout line was a JSON-RPC message")
    return 0


if __name__ == "__main__":
    sys.exit(main())
