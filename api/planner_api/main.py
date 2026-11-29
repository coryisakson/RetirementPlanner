"""Application entry point: `uvicorn planner_api.main:app`."""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint

from planner_api.projection import router as projection_router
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


def create_app(static_dir: Path | None = None) -> FastAPI:
    static_dir = static_dir or Path(os.environ.get("STATIC_DIR", DEFAULT_STATIC_DIR))
    app = FastAPI(
        title="Retirement & Tax Planner", docs_url="/api/docs", openapi_url="/api/openapi.json"
    )
    app.add_middleware(SecurityHeaders)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "engine_version": engine_version()}

    app.include_router(projection_router)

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
