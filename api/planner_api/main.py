"""Application entry point: `uvicorn planner_api.main:app`."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import sessionmaker
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint

from planner_api.alt_presets import router as alt_presets_router
from planner_api.assistant import Assistant, mcp_server
from planner_api.assistant.claude_desktop import router as claude_desktop_router
from planner_api.assistant.secrets import read_token
from planner_api.assistant.settings import router as assistant_settings_router
from planner_api.db.engine import database_path, make_engine
from planner_api.db.migrate import upgrade
from planner_api.events import EventBus
from planner_api.events import router as events_router
from planner_api.locations import router as locations_router
from planner_api.optimizer import router as optimizer_router
from planner_api.plans import router as plans_router
from planner_api.projection import router as projection_router
from planner_api.projection_cache import ProjectionCache
from planner_api.recommendations import router as recommendations_router
from planner_api.simulation import router as simulation_router
from planner_api.strategies import router as strategies_router
from planner_api.strategies import saved_router as saved_strategies_router
from planner_api.updates import check_in_background
from planner_api.updates import router as updates_router
from planner_api.version import app_version, build_id, image_tag, release
from planner_api.wizard import router as wizard_router
from planner_engine import engine_version

# Same-origin only: the app must never load or call anything off-host.
CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; "
    "frame-ancestors 'self'; form-action 'self'"
)

DEFAULT_STATIC_DIR = Path(__file__).resolve().parents[2] / "web" / "dist"


class SecurityHeaders(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        response = await call_next(request)
        response.headers.setdefault("Content-Security-Policy", CSP)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        return response


def create_app(static_dir: Path | None = None, db_path: Path | None = None) -> FastAPI:
    """Build the app. The database (`$DATA_DIR/planner.db` unless `db_path` is given) is opened
    lazily and migrated to the latest schema on startup (idempotent)."""
    static_dir = static_dir or Path(os.environ.get("STATIC_DIR", DEFAULT_STATIC_DIR))
    db_path = db_path or database_path()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        upgrade(app.state.engine)
        check_in_background(app.state.sessions)  # at once on start; never waits for the network
        async with app.state.mcp.session_manager.run():
            yield
        app.state.engine.dispose()

    app = FastAPI(
        title="Retirement & Tax Planner",
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
        lifespan=lifespan,
    )
    # create_engine does not open the file; the first connection does (startup migration).
    app.state.engine = make_engine(db_path)
    app.state.data_dir = db_path.parent
    app.state.sessions = sessionmaker(app.state.engine, expire_on_commit=False)
    app.state.projection_cache = ProjectionCache(app.state.sessions)
    app.state.events = EventBus()
    app.state.assistant = Assistant(
        app.state.sessions, app.state.projection_cache, app.state.events
    )
    app.add_middleware(SecurityHeaders)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "engine_version": engine_version()}

    @app.get("/api/version")
    def version() -> dict[str, str]:
        body = {"version": app_version(), "build": build_id(), **release(app_version())}
        tag = image_tag()
        if tag:
            body["image_tag"] = tag
        return body

    app.include_router(projection_router)
    app.include_router(plans_router)
    app.include_router(locations_router)
    app.include_router(alt_presets_router)
    app.include_router(strategies_router)
    app.include_router(saved_strategies_router)
    app.include_router(optimizer_router)
    app.include_router(simulation_router)
    app.include_router(recommendations_router)
    app.include_router(updates_router)
    app.include_router(wizard_router)
    app.include_router(events_router)
    app.include_router(assistant_settings_router)
    app.include_router(claude_desktop_router)
    # The MCP endpoint (bearer token, localhost hosts) must come before the page fallback below.
    app.state.mcp = mcp_server.mount(app, app.state.assistant, lambda: read_token(db_path.parent))

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
    def api_not_found(path: str) -> None:
        raise HTTPException(status_code=404, detail="Not found")

    index = static_dir / "index.html"
    if index.is_file():
        assets = static_dir / "assets"
        if assets.is_dir():
            app.mount("/assets", StaticFiles(directory=assets), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str) -> FileResponse:
            # Serve real files from the build root (favicon etc.), else the SPA shell.
            candidate = (static_dir / path).resolve()
            if path and candidate.is_file() and candidate.is_relative_to(static_dir.resolve()):
                return FileResponse(candidate)
            return FileResponse(index)

    return app


app = create_app()
