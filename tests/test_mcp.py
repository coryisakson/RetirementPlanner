"""The MCP server at /mcp, against a live server on a free local port: the token gate, the host
check, the seven tools, and the two things the feature is for (add a Roth IRA and see it arrive in
the browser's event stream and undo cleanly; answer the three what-if questions with deltas).
Synthetic plan (the app's sample) throughout."""

from __future__ import annotations

import asyncio
import copy
import json
import sys
import threading
import time
from collections.abc import Callable, Coroutine, Iterator
from pathlib import Path
from typing import Any

import anyio
import httpx
import httpx2
import pytest
import uvicorn
from mcp import Client
from mcp.client.stdio import StdioServerParameters
from mcp.client.streamable_http import streamable_http_client

from planner_api.assistant import mcp_server
from planner_api.assistant.secrets import make_token, read_token
from planner_api.main import create_app
from planner_api.sample import sample_scenario

TOKEN = "t" * 40


class Live:
    def __init__(self, base: str, app: Any) -> None:
        self.base = base
        self.url = f"{base}/mcp"
        self.app = app
        self.http = httpx.Client(base_url=base, timeout=60)

    def plan(self) -> int:
        s = copy.deepcopy(sample_scenario())
        s["accounts"][0]["account"]["features"] = {"allows_after_tax": True}
        s["accounts"].append(
            {
                "account": {
                    "kind": "traditional_ira",
                    "id": "sam-ira",
                    "name": "Sam IRA",
                    "owner": "spouse",
                    "balance": "150000.00",
                },
                "asset_mix": {"stocks": "0.60", "bonds": "0.40"},
            }
        )
        r = self.http.post("/api/plans", json={"name": "MCP", "scenario": s})
        assert r.status_code == 201, r.text
        return int(r.json()["id"])


@pytest.fixture
def live(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Live]:
    monkeypatch.setenv("RP_MCP_TOKEN", TOKEN)
    monkeypatch.delenv("RP_MCP_ALLOWED_HOSTS", raising=False)
    app = create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 20
    while not server.started and time.time() < deadline:
        time.sleep(0.02)
    assert server.started
    port = server.servers[0].sockets[0].getsockname()[1]
    box = Live(f"http://127.0.0.1:{port}", app)
    yield box
    box.http.close()
    server.should_exit = True
    thread.join(20)


def _client(url: str, token: str = TOKEN) -> Client:
    http = httpx2.AsyncClient(headers={"Authorization": f"Bearer {token}"}, timeout=120)
    return Client(streamable_http_client(url, http_client=http))


def fixed(pct: int) -> list[dict[str, Any]]:
    return [{"op": "update_account", "account_id": "sam-ira", "fixed_return": pct}]


def run[T](fn: Callable[[], Coroutine[Any, Any, T]]) -> T:
    return anyio.run(fn)


async def call(client: Client, name: str, args: dict[str, Any] | None = None) -> Any:
    result = await client.call_tool(name, args or {})
    assert not result.is_error, result.content
    return result.structured_content or json.loads(result.content[0].text)  # type: ignore[union-attr]


def _data(payload: Any) -> dict[str, Any]:
    return payload.get("result", payload) if isinstance(payload, dict) else payload  # type: ignore[no-any-return]


# --- the gate -----------------------------------------------------------------------------------


def test_no_token_configured_means_off(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("RP_MCP_TOKEN", raising=False)
    from fastapi.testclient import TestClient

    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        r = c.post("/mcp", json={})
        assert r.status_code == 503 and "MCP is off" in r.json()["error"]
        assert c.get("/mcp/").status_code == 503


def test_token_is_required_and_compared_exactly(live: Live) -> None:
    for headers in (
        {},
        {"Authorization": "Bearer wrong"},
        {"Authorization": f"Basic {TOKEN}"},
        {"Authorization": f"Bearer {TOKEN}x"},
    ):
        r = httpx.post(live.url, json={}, headers=headers)
        assert r.status_code == 401, headers
        assert r.headers["www-authenticate"] == "Bearer"
    r = httpx.post(live.url, json={}, headers={"Authorization": f"Bearer {TOKEN}"})
    assert r.status_code != 401  # past the gate (the empty body is then a protocol error)


def test_other_hosts_are_refused_even_with_the_token(live: Live) -> None:
    good = {"Authorization": f"Bearer {TOKEN}", "Accept": "application/json, text/event-stream"}
    body = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    r = httpx.post(live.url, json=body, headers={**good, "Host": "planner.example.com"})
    assert r.status_code in (400, 403, 421), r.text
    r = httpx.post(live.url, json=body, headers={**good, "Origin": "https://evil.example"})
    assert r.status_code in (400, 403, 421), r.text


def test_extra_hosts_come_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RP_MCP_ALLOWED_HOSTS", "planner:*, 192.168.1.5:*")
    assert mcp_server.allowed_hosts()[-2:] == ["planner:*", "192.168.1.5:*"]
    assert "http://planner:*" in mcp_server.transport_security().allowed_origins


def test_token_helpers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("RP_MCP_TOKEN", raising=False)
    assert read_token(tmp_path) is None
    token = make_token(tmp_path)
    assert token and read_token(tmp_path) == token
    assert make_token(tmp_path) is None  # never replaces one
    assert (tmp_path / "secrets.json").stat().st_mode & 0o777 == 0o600
    monkeypatch.setenv("RP_MCP_TOKEN", "e" * 20)
    assert read_token(tmp_path) == "e" * 20  # the environment wins
    monkeypatch.setenv("RP_MCP_TOKEN", "short")
    assert read_token(tmp_path) is None  # a too-short token switches MCP off; no fallback
    (tmp_path / "secrets.json").write_text("not json")
    monkeypatch.delenv("RP_MCP_TOKEN")
    assert read_token(tmp_path) is None


def test_the_token_is_not_in_exports(live: Live) -> None:
    pid = live.plan()
    export = live.http.get(f"/api/plans/{pid}/export").text
    assert TOKEN not in export and "mcp_token" not in export


def test_telemetry_is_the_no_op_api_only() -> None:
    """The SDK's spans use opentelemetry-api; with no SDK installed and no exporter configured they
    go nowhere."""
    import importlib.util

    from opentelemetry import trace

    assert importlib.util.find_spec("opentelemetry.sdk") is None
    assert type(trace.get_tracer_provider()).__name__ in (
        "ProxyTracerProvider",
        "NoOpTracerProvider",
    )


def test_no_connection_leaves_the_machine(live: Live, monkeypatch: pytest.MonkeyPatch) -> None:
    """Every socket connection made while the tools run (client side included) is to 127.0.0.1."""
    import socket

    destinations: set[str] = set()
    real_connect, real_connect_ex = socket.socket.connect, socket.socket.connect_ex

    def connect(self: socket.socket, address: Any) -> Any:
        destinations.add(str(address[0]) if isinstance(address, tuple) else str(address))
        return real_connect(self, address)

    def connect_ex(self: socket.socket, address: Any) -> Any:
        destinations.add(str(address[0]) if isinstance(address, tuple) else str(address))
        return real_connect_ex(self, address)

    monkeypatch.setattr(socket.socket, "connect", connect)
    monkeypatch.setattr(socket.socket, "connect_ex", connect_ex)
    live.plan()

    async def go() -> None:
        async with _client(live.url) as c:
            await call(c, "get_summary")
            await call(c, "add_account", {"kind": "cash", "balance": 5})
            await call(
                c,
                "what_if",
                {"changes": [{"op": "set_parameter", "path": "spending.annual", "value": 1}]},
            )
            await call(c, "undo")

    run(go)
    assert destinations and destinations <= {"127.0.0.1"}, destinations


def test_tab_names_match_the_web_app() -> None:
    import re

    web = Path(__file__).resolve().parents[1] / "web" / "src"
    if not web.exists():
        pytest.skip("web sources are not in this checkout")
    outputs = (web / "ProjectionPage.tsx").read_text()
    block = outputs[outputs.index("export const OUTPUT_TABS") :]
    block = block[: block.index("] as const")]
    # Version history is a toolbar button and "Review your inputs" leads the inputs (UX P-S9).
    history = re.findall(r'HISTORY_TAB = \{ id: "(\w+)"', outputs)
    review = re.findall(r'REVIEW_TAB = \{ id: "(\w+)"', outputs)
    assert tuple(re.findall(r'id: "(\w+)"', block) + history) == mcp_server.OUTPUT_TABS
    inputs = (web / "ScenarioForm.tsx").read_text()
    block = inputs[inputs.index("export const INPUT_TABS") :]
    block = block[: block.index("] as const")]
    found = review + re.findall(r'^    id: "(\w+)"', block, re.M)
    assert tuple(found) == mcp_server.INPUT_TABS


def test_the_server_module_has_no_client_code() -> None:
    src = Path(mcp_server.__file__).read_text()
    assert "mcp.client" not in src and "httpx" not in src


# --- the tools ----------------------------------------------------------------------------------


def test_the_seven_tools(live: Live) -> None:
    async def go() -> list[str]:
        async with _client(live.url) as c:
            return sorted(t.name for t in (await c.list_tools()).tools)

    assert run(go) == [
        "add_account",
        "get_inputs",
        "get_summary",
        "set_parameter",
        "show_tab",
        "undo",
        "what_if",
    ]


def test_roth_ira_arrives_in_the_browser_stream_and_undoes_cleanly(live: Live) -> None:
    pid = live.plan()
    seen: list[dict[str, Any]] = []
    stream_up = threading.Event()

    def browser() -> None:
        with httpx.stream("GET", f"{live.base}/api/events?limit=2", timeout=60) as r:
            frame: dict[str, str] = {}
            for line in r.iter_lines():
                if line == "":
                    if frame.get("event") == "hello":
                        stream_up.set()
                    elif frame.get("event"):
                        seen.append({"type": frame["event"], **json.loads(frame["data"])})
                    frame = {}
                elif not line.startswith(":") and ":" in line:
                    k, v = line.split(":", 1)
                    frame[k] = v.strip()

    t = threading.Thread(target=browser)
    t.start()
    assert stream_up.wait(20)

    async def go() -> tuple[dict[str, Any], dict[str, Any]]:
        async with _client(live.url) as c:
            added = _data(
                await call(
                    c, "add_account", {"kind": "roth_ira", "balance": 40000, "name": "Roth IRA"}
                )
            )
            undone = _data(await call(c, "undo"))
            return added, undone

    added, undone = run(go)
    t.join(30)
    assert added["summary"] == "added a Roth IRA, $40,000" and added["rev"] == 1
    assert added["changes"][0]["after"] == "Roth IRA, $40,000"
    assert set(added["deltas"]) == {
        "net_to_heirs",
        "ending_balance",
        "lifetime_federal_tax",
        "first_shortfall_year",
    }
    assert undone["rev"] == 2 and float(undone["deltas"]["ending_balance"]["change"]) < 0
    first, second = seen
    assert (
        first["type"] == "draft.changed" and first["source"] == "chat" and first["plan_id"] == pid
    )
    assert first["summary"] == added["summary"] and first["deltas"] == added["deltas"]
    assert second["summary"].startswith("Undid: ") and second["source"] == "chat"
    d = live.http.get(f"/api/plans/{pid}").json()
    assert d["draft"] is None  # back to the saved version exactly


def test_the_three_what_if_questions_answer_with_deltas(live: Live) -> None:
    pid = live.plan()

    async def go() -> list[dict[str, Any]]:
        async with _client(live.url) as c:
            a = _data(
                await call(
                    c,
                    "what_if",
                    {
                        "changes": [
                            {
                                "op": "update_account",
                                "account_id": "alex-401k",
                                "extra_contribution": {
                                    "per_year": 100,
                                    "years": 2,
                                    "start_year": 2027,
                                    "type": "after_tax",
                                },
                            }
                        ]
                    },
                )
            )
            b = _data(
                await call(
                    c,
                    "what_if",
                    {
                        "changes": [
                            {
                                "op": "set_parameter",
                                "path": "taxpayer.retirement_date",
                                "value": "+6 months",
                            }
                        ]
                    },
                )
            )
            r = _data(
                await call(
                    c,
                    "what_if",
                    {
                        "variants": [
                            {"label": "5%", "changes": fixed(5)},
                            {"label": "8%", "changes": fixed(8)},
                        ]
                    },
                )
            )
            return [a, b, r]

    a, b, r = run(go)
    assert a["variants"][0]["reading"].endswith("$100 per year, 2027 to 2028")
    assert b["variants"][0]["reading"] == "set Alex's retirement date to 2031-01-01"
    assert [v["label"] for v in r["variants"]] == ["5%", "8%"]
    for answer in (a, b, r):
        for v in answer["variants"]:
            assert set(v["delta"]) == {
                "net_to_heirs",
                "ending_balance",
                "lifetime_federal_tax",
                "first_shortfall_year",
            }
    assert float(r["variants"][1]["delta_vs_first_variant"]["ending_balance"]["change"]) > 0
    d = live.http.get(f"/api/plans/{pid}").json()
    assert d["draft"] is None and d["draft_rev"] == 0  # nothing was written


def test_set_parameter_summary_inputs_and_show_tab(live: Live) -> None:
    pid = live.plan()
    bus = live.app.state.events
    got: list[dict[str, Any]] = []

    async def go() -> dict[str, Any]:
        async with _client(live.url) as c:
            out: dict[str, Any] = {}
            out["set"] = _data(
                await call(c, "set_parameter", {"path": "assumptions.inflation", "value": "3%"})
            )
            out["summary"] = _data(await call(c, "get_summary", {"plan_id": pid}))
            out["inputs"] = await call(c, "get_inputs", {"path": "assumptions"})
            # "cliffs" is a retired tab id, still accepted (it opens part of "taxes").
            out["tab_none"] = _data(await call(c, "show_tab", {"tab": "cliffs"}))
            out["taxes"] = _data(await call(c, "show_tab", {"tab": "taxes"}))
            # "levers" and "recommendations" are retired too: they open parts of "ideas".
            out["ideas"] = _data(await call(c, "show_tab", {"tab": "ideas"}))
            out["levers"] = _data(await call(c, "show_tab", {"tab": "levers"}))
            sub = bus.subscribe()
            out["tab"] = _data(await call(c, "show_tab", {"tab": "accounts"}))
            got.append(await sub.get(5))
            # Plan summary moved to the inputs, "Review your inputs" (UX P-S9): the old id opens it.
            out["summary_tab"] = _data(await call(c, "show_tab", {"tab": "summary"}))
            got.append(await sub.get(5))
            out["review"] = _data(await call(c, "show_tab", {"tab": "review"}))
            got.append(await sub.get(5))
            bus.unsubscribe(sub)
            bad = await c.call_tool("show_tab", {"tab": "nope"})
            out["bad_is_error"] = bad.is_error
            refused = await c.call_tool("set_parameter", {"path": "estate", "value": 1})
            out["refused"] = refused.content[0].text  # type: ignore[union-attr]
            return out

    out = run(go)
    assert out["set"]["changes"][0]["after"] == "3%"
    assert out["summary"]["plan"]["unsaved_changes"] is True
    assert out["summary"]["headline"]["net_to_heirs"] is not None
    inputs = out["inputs"].get("result", out["inputs"])
    assert inputs["inflation"] == "0.03"
    assert out["tab_none"]["browser_open"] is False and "No browser" in out["tab_none"]["note"]
    assert out["taxes"]["tab"] == "taxes"
    assert out["ideas"]["tab"] == "ideas" and out["levers"]["tab"] == "levers"
    assert out["tab"]["browser_open"] is True
    assert got[0]["type"] == "ui.navigate"
    assert got[0]["data"] == {"plan_id": pid, "group": "in", "tab": "accounts"}
    assert out["summary_tab"]["tab"] == "review" and out["review"]["tab"] == "review"
    assert got[1]["data"] == {"plan_id": pid, "group": "in", "tab": "review"}
    assert got[2]["data"] == got[1]["data"]
    assert out["bad_is_error"] is True
    assert "cannot be set from chat" in out["refused"]


def test_stdio_shim_forwards_to_the_http_endpoint(live: Live) -> None:
    live.plan()
    params = StdioServerParameters(
        command=sys.executable,
        args=["-m", "planner_api.assistant.stdio_shim", "--url", live.url],
        env={"RP_MCP_TOKEN": TOKEN, "PATH": "/usr/bin:/bin"},
    )

    async def go() -> tuple[int, str]:
        async with Client(params) as c:
            tools = (await c.list_tools()).tools
            summary = _data(await call(c, "get_summary"))
            return len(tools), summary["plan"]["name"]

    assert run(go) == (7, "MCP")


def test_the_shim_refuses_to_start_without_a_token(monkeypatch: pytest.MonkeyPatch) -> None:
    from planner_api.assistant import stdio_shim

    monkeypatch.delenv("RP_MCP_TOKEN", raising=False)
    with pytest.raises(SystemExit):
        stdio_shim.main(["--url", "http://127.0.0.1:1/mcp"])


async def _unused() -> None:  # keeps asyncio imported for the type-checker's sake
    await asyncio.sleep(0)
