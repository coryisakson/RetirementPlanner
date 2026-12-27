"""Shared test setup."""

from __future__ import annotations

import urllib.request
from collections.abc import Iterator
from typing import Any

import pytest

from planner_api import updates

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
