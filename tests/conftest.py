"""Shared test setup."""

from __future__ import annotations

import copy
import threading
import urllib.request
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient

from planner_api import updates
from planner_api.main import create_app
from planner_engine.rules import TaxRules, load_rules_file
from planner_engine.rules.loader import _DecimalLoader

_real_urlopen = urllib.request.urlopen


@pytest.fixture(autouse=True)
def _no_github(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Apps started as desktop or docker check for updates at start-up; keep that off the network.
    Localhost requests (the launcher's health probe) still go through."""

    def guarded(url: Any, *args: Any, **kwargs: Any) -> Any:
        target = url.full_url if isinstance(url, urllib.request.Request) else str(url)
        if "api.github.com" in target:
            raise OSError("network disabled in tests")
        return _real_urlopen(url, *args, **kwargs)

    monkeypatch.setattr(urllib.request, "urlopen", guarded)
    yield
    updates.wait_for_background(10)  # a start-up check must not outlive the guard


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "planner.db")) as c:
        yield c


@pytest.fixture(scope="session")
def rules_2026() -> TaxRules:
    return load_rules_file(Path(__file__).resolve().parents[1] / "rules" / "2026.yaml")


@pytest.fixture(scope="module")
def rules(rules_2026: TaxRules) -> list[TaxRules]:
    return [rules_2026]


class _Health(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *args: Any) -> None:
        pass


@pytest.fixture
def health() -> Iterator[int]:
    """Port of a localhost server that answers any GET with 200 and `{}`."""
    srv = HTTPServer(("127.0.0.1", 0), _Health)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield int(srv.server_address[1])
    srv.shutdown()


@pytest.fixture
def raw() -> dict[str, Any]:
    """The 2026 rules file as a fresh, mutable dict (decimals intact)."""
    path = Path(__file__).resolve().parents[1] / "rules" / "2026.yaml"
    data = yaml.load(path.read_text(), Loader=_DecimalLoader)
    assert isinstance(data, dict)
    return copy.deepcopy(data)
