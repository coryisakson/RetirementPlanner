"""The MCP server: the command layer as seven tools over Streamable HTTP at `/mcp`.

Access: a bearer token (`secrets.py`) is required on every request, and with no token set the
endpoint answers 503 and does nothing. The endpoint is meant for this machine: the Host header must
be localhost, 127.0.0.1 or [::1] unless `RP_MCP_ALLOWED_HOSTS` adds names (for another container on
the same host), which also guards against DNS rebinding from a web page. Publish the container's
port on 127.0.0.1 only if nothing else on the network should reach it.

The SDK (`mcp`, the official Python SDK) is used for the protocol only. It makes no network calls
of its own on the server side (it only listens) and has no telemetry: its OpenTelemetry spans use
`opentelemetry-api` without an exporter, which does nothing unless the host process installs one.
"""

from __future__ import annotations

import hmac
import json
import os
from collections.abc import Callable
from functools import partial
from typing import Any

import anyio.to_thread
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.streamable_http_manager import StreamableHTTPASGIApp
from mcp.server.transport_security import TransportSecuritySettings
from starlette.types import Receive, Scope, Send

from planner_api.assistant.service import Assistant, AssistantError

INSTRUCTIONS = """\
Tools to read and edit a household's retirement plan in a self-hosted planner.
Edits go to the plan's DRAFT (never to a saved version) and show up in the open browser at once;
`undo` reverses the last one. To ask "what if" without changing anything, use `what_if`.
Money is in dollars. A contribution amount without a period means per year. Rates are in percent
(5 means 5%). Always tell the person what changed, using the before/after the tool returns."""

OUTPUT_TABS = (
    "overview",
    "projection",
    "taxes",
    "strategy",
    "inheritance",
    "compare",
    "montecarlo",
    "ideas",
    "roth",
    "history",
)
# Retired results tabs, still accepted: the browser opens their part of the tab that replaced them.
OLD_OUTPUT_TABS = ("waterfall", "cliffs", "levers", "recommendations", "locations")
INPUT_TABS = (
    "household",
    "income",
    "accounts",
    "spending",
    "mortgage",
    "health",
    "locations",
    "estate",
    "review",
)
# Plan summary moved to the inputs as "Review your inputs"; its old results id still opens it.
OLD_SUMMARY_TAB = "summary"

LOCAL_HOSTS = ["127.0.0.1:*", "localhost:*", "[::1]:*"]


def allowed_hosts() -> list[str]:
    extra = [h.strip() for h in os.environ.get("RP_MCP_ALLOWED_HOSTS", "").split(",") if h.strip()]
    return LOCAL_HOSTS + extra


def transport_security() -> TransportSecuritySettings:
    hosts = allowed_hosts()
    origins = [f"http://{h}" for h in hosts] + [f"https://{h}" for h in hosts]
    return TransportSecuritySettings(
        enable_dns_rebinding_protection=True, allowed_hosts=hosts, allowed_origins=origins
    )


async def _run[T](fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    """Run a blocking command (database, engine) off the event loop."""
    try:
        return await anyio.to_thread.run_sync(partial(fn, *args, **kwargs))
    except AssistantError as err:
        detail = ""
        if err.errors:
            detail = " " + json.dumps(err.errors[:5])
        raise ToolError(err.message + detail) from None


def build_server(assistant: Assistant) -> MCPServer:
    mcp = MCPServer("retirement-planner", instructions=INSTRUCTIONS, log_level="WARNING")

    @mcp.tool()
    async def get_summary(plan_id: int | None = None) -> dict[str, Any]:
        """The plan at a glance: people, accounts with balances, spending, the headline numbers
        (net to heirs, ending balance, lifetime federal tax, first shortfall year), the plan's
        draft revision and the other plans. `plan_id` defaults to the most recently changed plan."""
        return await _run(assistant.get_summary, plan_id)

    @mcp.tool()
    async def get_inputs(plan_id: int | None = None, path: str | None = None) -> Any:
        """The plan's inputs. With no `path`, the top-level sections. A `path` such as `spending`,
        `accounts`, `accounts.<account id>`, `taxpayer.social_security` returns that part."""
        return await _run(assistant.get_inputs, plan_id, path)

    @mcp.tool()
    async def add_account(
        kind: str,
        balance: float | str,
        name: str | None = None,
        owner: str = "taxpayer",
        cost_basis: float | str | None = None,
        asset_mix: dict[str, float] | None = None,
        contribution_per_year: float | str | None = None,
        contributions_basis: float | str | None = None,
        first_contribution_year: int | None = None,
        plan_id: int | None = None,
    ) -> dict[str, Any]:
        """Add an account to the draft. `kind`: cash, taxable, traditional_ira, roth_ira,
        employer_plan or hsa. `balance` in dollars. `owner`: taxpayer or spouse. `asset_mix` is
        like {"stocks": 60, "bonds": 40} (percent; default 60/40, and the answer says so).
        `contribution_per_year` is dollars PER YEAR (a bare amount always means per year).
        Roth IRA: the whole balance is treated as contributions unless `contributions_basis` is
        given. Returns what changed (field, before, after), the new draft revision `rev`, any
        assumptions made in `notes`, and the headline `deltas`."""
        spec = {
            k: v
            for k, v in {
                "kind": kind,
                "balance": balance,
                "name": name,
                "owner": owner,
                "cost_basis": cost_basis,
                "asset_mix": asset_mix,
                "contribution_per_year": contribution_per_year,
                "contributions_basis": contributions_basis,
                "first_contribution_year": first_contribution_year,
            }.items()
            if v is not None
        }
        return await _run(assistant.add_account, plan_id, **spec)

    @mcp.tool()
    async def set_parameter(
        path: str, value: float | str | bool, plan_id: int | None = None
    ) -> dict[str, Any]:
        """Set one plan input on the draft. Settable `path`s: spending.annual (dollars per year),
        spending.medical_annual, assumptions.inflation, assumptions.health_inflation (blank or
        "none" = same as inflation) and assumptions.returns.stocks|bonds|cash|real_estate
        (percent: 3 or "3%"), end_year, and for taxpayer or spouse: retirement_date
        (YYYY-MM-DD, or a shift such as "+6 months"), wages, life_expectancy,
        social_security.claim_age_years|claim_age_months|pia_monthly. Anything else is refused.
        Returns what changed (before, after), the new draft revision and the headline deltas."""
        return await _run(assistant.set_parameter, plan_id, path, value)

    @mcp.tool()
    async def undo(plan_id: int | None = None) -> dict[str, Any]:
        """Undo the newest change to the draft (a chat edit, a browser edit or an earlier undo; an
        undo can itself be undone). Refused when the draft was saved or discarded since."""
        return await _run(assistant.undo, plan_id)

    @mcp.tool()
    async def show_tab(
        tab: str, group: str | None = None, plan_id: int | None = None
    ) -> dict[str, Any]:
        """Open a tab in the browser the planner is open in. Results tabs: overview, projection
        (year by year), taxes (taxes and cliffs: the income waterfall, RMD threshold and cliff
        chart; "waterfall" and "cliffs" open those parts), strategy (withdrawals), inheritance
        (heirs), compare (pinned versions, strategy presets, ACA income limits, location
        timelines and other plans; "locations" opens the location timelines), montecarlo
        (market risk), ideas (one change at a time and the full recommendations; "levers" and
        "recommendations" open those parts), roth, history (version history). Input tabs:
        household, income, accounts (savings), spending, mortgage (home and property), health
        (health care), locations (where you live), estate (heirs), review (review your inputs:
        the plan summary; "summary" opens it too). "locations" is both: `group`
        ("results" or "inputs") says which; without it the results one (Compare's location
        timelines) opens."""
        if group not in (None, "results", "inputs"):
            raise ToolError('group is "results" or "inputs"')
        if tab == OLD_SUMMARY_TAB and group != "inputs":
            tab, group = "review", "inputs"
        if group == "inputs":
            where = "in" if tab in INPUT_TABS else None
        elif group == "results":
            where = "out" if tab in OUTPUT_TABS + OLD_OUTPUT_TABS else None
        else:
            where = (
                "out"
                if tab in OUTPUT_TABS + OLD_OUTPUT_TABS
                else "in"
                if tab in INPUT_TABS
                else None
            )
        if where is None:
            raise ToolError(
                f"No tab {tab!r}. Results: {', '.join(OUTPUT_TABS)}."
                f" Inputs: {', '.join(INPUT_TABS)}."
            )
        pid = await _run(assistant.resolve_plan, plan_id)
        browsers = assistant.bus.subscriber_count
        assistant.bus.publish("ui.navigate", {"plan_id": pid, "group": where, "tab": tab})
        return {
            "plan_id": pid,
            "tab": tab,
            "browser_open": browsers > 0,
            "note": None if browsers else "No browser has the planner open, so nothing moved.",
        }

    @mcp.tool()
    async def what_if(
        changes: list[dict[str, Any]] | None = None,
        variants: list[dict[str, Any]] | None = None,
        keep: str | int | None = None,
        plan_id: int | None = None,
    ) -> dict[str, Any]:
        """Compare the plan with changed versions of it WITHOUT changing the plan. Give `changes`
        (one variant) or `variants` ([{"label": "5%", "changes": [...]}, ...], up to 8). Each change
        is an operation:
          {"op": "set_parameter", "path": "taxpayer.retirement_date", "value": "+6 months"}
          {"op": "update_account", "account_id": "alex-401k", "extra_contribution":
              {"per_year": 100, "years": 2, "start_year": 2027, "type": "after_tax"}}
          {"op": "update_account", "account_id": "my-ira", "fixed_return": 5}   (5 percent a year;
              null removes it)
          {"op": "update_account", "account_id": "...", "balance": 40000}  (also cost_basis,
              asset_mix, contribution_per_year, employer_contribution_per_year, name)
          {"op": "add_account", "kind": "roth_ira", "balance": 40000}
        A bare dollar amount is per year. For "the next N years" pass start_year explicitly;
        it defaults to the plan's first year. Each variant answers with `reading` (what was
        understood: say it back), headline numbers, `delta` against the plan as it is
        (net to heirs, ending balance, lifetime federal tax, first shortfall year), and a
        suggested `view` (use show_tab with its `tab`). With several variants, later ones also
        carry `delta_vs_first_variant`. To make a variant real, call again with `keep` set to its
        label or index: it is applied to the draft as an ordinary change that `undo` reverses."""
        return await _run(assistant.what_if, plan_id, changes, variants, keep)

    return mcp


class McpGate:
    """ASGI front door of `/mcp`: refuses without the bearer token, then hands the request to the
    SDK's Streamable HTTP handler (which also checks the Host and Origin headers)."""

    def __init__(self, inner: StreamableHTTPASGIApp, token: Callable[[], str | None]) -> None:
        self.inner = inner
        self.token = token

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return
        expected = self.token()
        if expected is None:
            await _reply(
                send,
                503,
                "MCP is off: set RP_MCP_TOKEN or run `python -m planner_api.assistant.secrets`.",
            )
            return
        given = ""
        for key, value in scope["headers"]:
            if key == b"authorization":
                given = value.decode("latin-1")
        scheme, _, presented = given.partition(" ")
        if scheme.lower() != "bearer" or not hmac.compare_digest(
            presented.strip().encode(), expected.encode()
        ):
            await _reply(
                send, 401, "A valid bearer token is required.", {"www-authenticate": "Bearer"}
            )
            return
        await self.inner(scope, receive, send)


async def _reply(
    send: Send, status: int, message: str, headers: dict[str, str] | None = None
) -> None:
    body = json.dumps({"error": message}).encode()
    raw = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
    raw += [(k.encode(), v.encode()) for k, v in (headers or {}).items()]
    await send({"type": "http.response.start", "status": status, "headers": raw})
    await send({"type": "http.response.body", "body": body})


def mount(app: Any, assistant: Assistant, token: Callable[[], str | None]) -> MCPServer:
    """Serve the MCP server at `/mcp` (and `/mcp/`) of a FastAPI app. The caller keeps the SDK's
    session manager running for the life of the app: `async with mcp.session_manager.run():`."""
    from starlette.routing import Route

    mcp = build_server(assistant)
    mcp.streamable_http_app(streamable_http_path="/mcp", transport_security=transport_security())
    gate = McpGate(StreamableHTTPASGIApp(mcp.session_manager), token)
    app.router.routes.append(Route("/mcp", gate))
    app.router.routes.append(Route("/mcp/", gate))
    return mcp
