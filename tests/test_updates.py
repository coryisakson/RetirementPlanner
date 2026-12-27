"""Update check: version compare, release parsing, cache, failure handling, the settings toggle and
the endpoints. No test touches the network: the HTTP layer is a injected fake."""

from __future__ import annotations

import json
import threading
import time
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from planner_api import updates
from planner_api.main import create_app

REPO_URL = "https://api.github.com/repos/coryisakson/RetirementPlanner/releases/latest"


def release(tag: str = "v0.2.0", **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "tag_name": tag,
        "name": f"Release {tag}",
        "body": "## Changes\n- faster",
        "prerelease": False,
        "draft": False,
        "published_at": "2026-12-01T10:00:00Z",
        "html_url": f"https://github.com/coryisakson/RetirementPlanner/releases/tag/{tag}",
        "assets": [
            {
                "name": "RetirementPlanner-Setup-0.2.0.exe",
                "browser_download_url": "https://example.test/dl/RetirementPlanner-Setup-0.2.0.exe",
            },
            {"name": "SHA256SUMS", "browser_download_url": "https://example.test/dl/SHA256SUMS"},
        ],
    }
    body.update(over)
    return body


class FakeHttp:
    def __init__(self, payload: Any = None, error: Exception | None = None) -> None:
        self.payload = payload
        self.error = error
        self.calls: list[tuple[str, float]] = []

    def __call__(self, url: str, timeout: float) -> bytes:
        self.calls.append((url, timeout))
        if self.error:
            raise self.error
        if isinstance(self.payload, bytes):
            return self.payload
        return json.dumps(self.payload).encode()


@pytest.fixture(autouse=True)
def _clean(monkeypatch: pytest.MonkeyPatch) -> None:
    updates.reset_cache()
    for k in ("RP_UPDATE_CHECK", "RP_ENVIRONMENT", "RP_IMAGE_TAG"):
        monkeypatch.delenv(k, raising=False)


def check(tmp_path: Path, http: FakeHttp, **kw: Any) -> dict[str, Any]:
    kw.setdefault("current", "0.1.0")
    kw.setdefault("platform", "win32")
    return updates.check_for_update(fetch=http, cache_dir=tmp_path, environ={}, **kw)


# --- versions -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tag", "expected"),
    [
        ("v1.2.3", (1, 2, 3)),
        ("1.2.3", (1, 2, 3)),
        ("desktop-v0.1.0", (0, 1, 0)),
        ("v1.2.3-rc1", None),
        ("v1.2", None),
        ("latest", None),
        ("", None),
    ],
)
def test_parse_version(tag: str, expected: tuple[int, int, int] | None) -> None:
    assert updates.parse_version(tag) == expected


def test_versions_compare_numerically_not_as_text() -> None:
    assert updates.is_newer("0.10.0", "0.9.0")
    assert updates.is_newer("1.0.0", "0.99.99")
    assert not updates.is_newer("0.1.0", "0.1.0")
    assert not updates.is_newer("0.1.0", "0.2.0")


def test_dev_build_is_never_told_to_update() -> None:
    assert not updates.is_newer("0.2.0", "dev")


# --- check_for_update -------------------------------------------------------------------------


def test_newer_release(tmp_path: Path) -> None:
    http = FakeHttp(release())
    r = check(tmp_path, http)
    assert r == {
        "current": "0.1.0",
        "latest": "0.2.0",
        "newer": True,
        "notes_markdown": "## Changes\n- faster",
        "asset_name": "RetirementPlanner-Setup-0.2.0.exe",
        "asset_url": "https://example.test/dl/RetirementPlanner-Setup-0.2.0.exe",
        "sha256_url": "https://example.test/dl/SHA256SUMS",
        "published_at": "2026-12-01T10:00:00Z",
        "release_url": "https://github.com/coryisakson/RetirementPlanner/releases/tag/v0.2.0",
    }
    assert http.calls == [(REPO_URL, 5.0)]


def test_same_version_is_not_newer(tmp_path: Path) -> None:
    r = check(tmp_path, FakeHttp(release("v0.1.0")))
    assert r["latest"] == "0.1.0"
    assert r["newer"] is False


def test_older_release_is_not_newer(tmp_path: Path) -> None:
    r = check(tmp_path, FakeHttp(release("v0.0.9")), current="0.1.0")
    assert r["newer"] is False


def test_prerelease_is_ignored(tmp_path: Path) -> None:
    r = check(tmp_path, FakeHttp(release("v0.3.0", prerelease=True)))
    assert r["newer"] is False
    assert r["latest"] is None


def test_prerelease_tag_suffix_is_ignored(tmp_path: Path) -> None:
    r = check(tmp_path, FakeHttp(release("v0.3.0-rc1")))
    assert r["newer"] is False
    assert r["latest"] is None


def test_draft_is_ignored(tmp_path: Path) -> None:
    assert check(tmp_path, FakeHttp(release(draft=True)))["newer"] is False


def test_no_matching_asset_on_other_platforms(tmp_path: Path) -> None:
    r = check(tmp_path, FakeHttp(release()), platform="linux")
    assert r["newer"] is True
    assert r["asset_name"] is None
    assert r["asset_url"] is None
    assert r["sha256_url"] == "https://example.test/dl/SHA256SUMS"


def test_network_error_returns_error_and_does_not_raise(tmp_path: Path) -> None:
    r = check(tmp_path, FakeHttp(error=OSError("no route to host")))
    assert set(r) == {"error"}
    assert "no route to host" in r["error"]


def test_timeout_returns_error(tmp_path: Path) -> None:
    assert "error" in check(tmp_path, FakeHttp(error=TimeoutError("timed out")))


@pytest.mark.parametrize(
    "payload", [b"<html>rate limited</html>", b"[]", b"null", b'{"tag_name": 5}']
)
def test_malformed_json_returns_error(tmp_path: Path, payload: bytes) -> None:
    r = check(tmp_path, FakeHttp(payload))
    assert set(r) == {"error"}


def test_unparseable_tag_returns_error(tmp_path: Path) -> None:
    assert "error" in check(tmp_path, FakeHttp(release("nightly")))


def test_malformed_assets_are_skipped(tmp_path: Path) -> None:
    r = check(tmp_path, FakeHttp(release(assets=[None, {"name": 3}, "x"])))
    assert r["newer"] is True
    assert r["asset_url"] is None


# --- cache --------------------------------------------------------------------------------------


def test_result_is_cached_in_memory_for_six_hours(tmp_path: Path) -> None:
    http = FakeHttp(release())
    clock = [1_000_000.0]
    kw: dict[str, Any] = {"now": lambda: clock[0]}
    check(tmp_path, http, **kw)
    clock[0] += 6 * 3600 - 1
    check(tmp_path, http, **kw)
    assert len(http.calls) == 1
    clock[0] += 2
    check(tmp_path, http, **kw)
    assert len(http.calls) == 2


def test_refresh_forces_a_new_request(tmp_path: Path) -> None:
    http = FakeHttp(release())
    check(tmp_path, http)
    check(tmp_path, http, refresh=True)
    assert len(http.calls) == 2


def test_cache_survives_a_restart_via_the_data_folder(tmp_path: Path) -> None:
    http = FakeHttp(release())
    check(tmp_path, http)
    assert (tmp_path / updates.CACHE_FILE).is_file()
    updates.reset_cache()  # a new process: memory is empty
    again = check(tmp_path, FakeHttp(error=OSError("offline")))
    assert again["newer"] is True
    assert len(http.calls) == 1


def test_cached_result_is_judged_against_the_current_version(tmp_path: Path) -> None:
    check(tmp_path, FakeHttp(release("v0.2.0")), current="0.1.0")
    after_upgrade = check(tmp_path, FakeHttp(error=OSError("offline")), current="0.2.0")
    assert after_upgrade["current"] == "0.2.0"
    assert after_upgrade["newer"] is False


def test_corrupt_cache_file_is_ignored(tmp_path: Path) -> None:
    (tmp_path / updates.CACHE_FILE).write_text("{not json")
    assert check(tmp_path, FakeHttp(release()))["newer"] is True


def test_errors_are_not_written_to_the_disk_cache(tmp_path: Path) -> None:
    check(tmp_path, FakeHttp(error=OSError("x")))
    assert not (tmp_path / updates.CACHE_FILE).exists()


def test_error_is_remembered_briefly_so_an_offline_machine_is_not_hammered(
    tmp_path: Path,
) -> None:
    http = FakeHttp(error=OSError("offline"))
    clock = [1_000_000.0]
    check(tmp_path, http, now=lambda: clock[0])
    check(tmp_path, http, now=lambda: clock[0] + 60)
    assert len(http.calls) == 1
    check(tmp_path, http, now=lambda: clock[0] + updates.ERROR_BACKOFF_SECONDS + 1)
    assert len(http.calls) == 2


def test_unwritable_cache_folder_does_not_break_the_check(tmp_path: Path) -> None:
    blocker = tmp_path / "file"
    blocker.write_text("x")
    r = updates.check_for_update(
        fetch=FakeHttp(release()),
        cache_dir=blocker / "sub",
        environ={},
        current="0.1.0",
        platform="win32",
    )
    assert r["newer"] is True


# --- disabled / default ---------------------------------------------------------------------------


def test_disabled_by_env_makes_no_request(tmp_path: Path) -> None:
    http = FakeHttp(release())
    r = updates.check_for_update(
        fetch=http, cache_dir=tmp_path, environ={"RP_UPDATE_CHECK": "0"}, current="0.1.0"
    )
    assert r == {"disabled": True, "current": "0.1.0"}
    assert http.calls == []


@pytest.mark.parametrize(
    ("env", "db", "expected"),
    [
        ({"RP_ENVIRONMENT": "desktop"}, None, True),
        ({"RP_ENVIRONMENT": "desktop"}, False, False),
        ({"RP_ENVIRONMENT": "docker"}, None, True),
        ({"RP_ENVIRONMENT": "docker"}, True, True),
        ({"RP_ENVIRONMENT": "docker", "RP_UPDATE_CHECK": "1"}, None, True),
        ({"RP_ENVIRONMENT": "docker", "RP_UPDATE_CHECK": "1"}, False, False),
        ({}, None, False),
        ({"RP_ENVIRONMENT": "desktop", "RP_UPDATE_CHECK": "0"}, True, False),
        ({"RP_UPDATE_CHECK": "0"}, True, False),
    ],
)
def test_enabled_resolution(env: dict[str, str], db: bool | None, expected: bool) -> None:
    assert updates.update_check_enabled(env, db) is expected


def test_default_fetcher_sends_user_agent_and_no_token_with_a_5_second_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, Any] = {}

    class Resp:
        def __enter__(self) -> Resp:
            return self

        def __exit__(self, *a: object) -> None:
            return None

        def read(self, n: int = -1) -> bytes:
            return b"{}"

    def fake_urlopen(req: urllib.request.Request, timeout: float) -> Resp:
        seen["req"], seen["timeout"] = req, timeout
        return Resp()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    assert updates.http_get(REPO_URL, 5.0) == b"{}"
    headers = {k.lower(): v for k, v in seen["req"].header_items()}
    assert headers["user-agent"].startswith("RetirementPlanner/")
    assert "authorization" not in headers
    assert seen["timeout"] == 5.0


def test_repo_slug_is_one_constant() -> None:
    assert updates.GITHUB_REPO == "coryisakson/RetirementPlanner"
    assert updates.LATEST_URL == REPO_URL


# --- endpoints ------------------------------------------------------------------------------------


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RP_VERSION_FILE", str(tmp_path / "v.txt"))
    (tmp_path / "v.txt").write_text("0.1.0\n")
    with TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "t.db")) as c:
        yield c


def test_endpoint_is_off_by_default_outside_the_desktop(client: TestClient) -> None:
    r = client.get("/api/update/check")
    assert r.status_code == 200
    assert r.json() == {"disabled": True, "current": "0.1.0"}


def test_endpoint_checks_when_env_enables_it(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    http = FakeHttp(release())
    monkeypatch.setattr(updates, "http_get", http)
    monkeypatch.setenv("RP_UPDATE_CHECK", "1")
    r = client.get("/api/update/check")
    assert r.json()["newer"] is True
    assert r.json()["environment"] == "other"
    client.get("/api/update/check")
    assert len(http.calls) == 1
    client.get("/api/update/check?refresh=1")
    assert len(http.calls) == 2


def test_endpoint_reports_the_environment(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(updates, "http_get", FakeHttp(release()))
    monkeypatch.setenv("RP_ENVIRONMENT", "docker")
    monkeypatch.setenv("RP_IMAGE_TAG", "stable")
    monkeypatch.setenv("RP_UPDATE_CHECK", "1")
    body = client.get("/api/update/check").json()
    assert body["environment"] == "docker"
    assert body["image_tag"] == "stable"


def test_endpoint_returns_error_body_not_a_server_error(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(updates, "http_get", FakeHttp(error=OSError("offline")))
    monkeypatch.setenv("RP_UPDATE_CHECK", "1")
    r = client.get("/api/update/check")
    assert r.status_code == 200
    assert "error" in r.json()


def test_settings_toggle_is_stored_in_the_database(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(updates, "http_get", FakeHttp(release()))
    s = client.get("/api/update/settings").json()
    assert s == {
        "enabled": False,
        "default_enabled": False,
        "locked_by_env": False,
        "environment": "other",
    }
    assert client.put("/api/update/settings", json={"enabled": True}).json()["enabled"] is True
    assert client.get("/api/update/settings").json()["enabled"] is True
    assert client.get("/api/update/check").json()["newer"] is True
    client.put("/api/update/settings", json={"enabled": False})
    assert client.get("/api/update/check").json()["disabled"] is True


def test_desktop_default_is_on_and_toggle_can_turn_it_off(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    assert client.get("/api/update/settings").json()["enabled"] is True
    client.put("/api/update/settings", json={"enabled": False})
    assert client.get("/api/update/settings").json()["enabled"] is False


def test_env_zero_locks_the_toggle_off(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RP_UPDATE_CHECK", "0")
    client.put("/api/update/settings", json={"enabled": True})
    s = client.get("/api/update/settings").json()
    assert s["enabled"] is False
    assert s["locked_by_env"] is True


def test_settings_rejects_non_boolean(client: TestClient) -> None:
    assert client.put("/api/update/settings", json={"enabled": "maybe"}).status_code == 422


# --- check at start and when switched on ----------------------------------------------------------


def test_a_new_process_asks_again_instead_of_trusting_the_disk_cache(tmp_path: Path) -> None:
    check(tmp_path, FakeHttp(release("v0.2.0")))
    updates.reset_cache()  # restart within the 6 h window
    http = FakeHttp(release("v0.3.0"))
    assert check(tmp_path, http)["latest"] == "0.3.0"
    assert len(http.calls) == 1


def test_offline_start_falls_back_to_the_disk_cache_during_backoff(tmp_path: Path) -> None:
    check(tmp_path, FakeHttp(release("v0.2.0")))
    updates.reset_cache()
    offline = FakeHttp(error=OSError("offline"))
    assert check(tmp_path, offline)["latest"] == "0.2.0"
    assert check(tmp_path, offline)["latest"] == "0.2.0"  # inside the error backoff
    assert len(offline.calls) == 1


def test_refresh_reports_the_error_instead_of_the_disk_cache(tmp_path: Path) -> None:
    check(tmp_path, FakeHttp(release("v0.2.0")))
    r = check(tmp_path, FakeHttp(error=OSError("offline")), refresh=True)
    assert set(r) == {"error"}


def _app_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RP_VERSION_FILE", str(tmp_path / "v.txt"))
    (tmp_path / "v.txt").write_text("0.1.0\n")
    return TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "t.db"))


@pytest.mark.parametrize("env", ["desktop", "docker"])
def test_app_start_checks_at_once_in_the_background(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, env: str
) -> None:
    last_run = {"fetched_at": 9e12, "platform": "win32", "release": {"latest": "0.1.0"}}
    (tmp_path / updates.CACHE_FILE).write_text(json.dumps(last_run))  # a "fresh" cache
    http = FakeHttp(release("v0.3.0"))
    monkeypatch.setattr(updates, "http_get", http)
    monkeypatch.setattr(updates, "_platform", lambda: "win32")
    monkeypatch.setenv("RP_ENVIRONMENT", env)
    with _app_client(tmp_path, monkeypatch) as c:
        assert updates.wait_for_background(5)
        assert len(http.calls) == 1
        assert c.get("/api/update/check").json()["latest"] == "0.3.0"
        assert len(http.calls) == 1  # the page reuses the start-up result


def test_app_start_makes_no_request_when_the_setting_is_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    http = FakeHttp(release())
    monkeypatch.setattr(updates, "http_get", http)
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    with _app_client(tmp_path, monkeypatch) as c:
        assert updates.wait_for_background(5)
        c.put("/api/update/settings", json={"enabled": False})
    updates.reset_cache()
    http.calls.clear()
    with _app_client(tmp_path, monkeypatch):  # next start: stored off
        assert updates.wait_for_background(5)
    assert http.calls == []


def test_app_start_makes_no_request_when_env_locks_it_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    http = FakeHttp(release())
    monkeypatch.setattr(updates, "http_get", http)
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    monkeypatch.setenv("RP_UPDATE_CHECK", "0")
    with _app_client(tmp_path, monkeypatch) as c:
        assert updates.wait_for_background(5)
        assert c.get("/api/health").status_code == 200
    assert http.calls == []


def test_a_slow_or_failing_check_never_delays_or_breaks_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    gate = threading.Event()

    def hang(url: str, timeout: float) -> bytes:
        gate.wait(10)
        raise OSError("offline")

    monkeypatch.setattr(updates, "http_get", hang)
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    t0 = time.monotonic()
    with _app_client(tmp_path, monkeypatch) as c:
        assert c.get("/api/health").status_code == 200
        assert time.monotonic() - t0 < 5
        gate.set()
        assert updates.wait_for_background(5)
        assert "error" in c.get("/api/update/check").json()


def test_a_broken_settings_read_does_not_break_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(db: Any) -> bool | None:
        raise RuntimeError("db locked")

    monkeypatch.setattr(updates, "_stored", boom)
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    with _app_client(tmp_path, monkeypatch) as c:
        assert updates.wait_for_background(5)
        assert c.get("/api/health").status_code == 200


def test_switching_the_setting_on_checks_at_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    http = FakeHttp(release("v0.2.0"))
    monkeypatch.setattr(updates, "http_get", http)
    monkeypatch.setenv("RP_ENVIRONMENT", "desktop")
    with _app_client(tmp_path, monkeypatch) as c:
        assert updates.wait_for_background(5)
        c.put("/api/update/settings", json={"enabled": False})
        http.payload = release("v0.3.0")
        http.calls.clear()
        c.put("/api/update/settings", json={"enabled": True})
        assert updates.wait_for_background(5)
        assert len(http.calls) == 1  # not held back by the 6 h cache
        assert c.get("/api/update/check").json()["latest"] == "0.3.0"
        c.put("/api/update/settings", json={"enabled": True})  # already on: no new check
        assert updates.wait_for_background(5)
        assert len(http.calls) == 1


def test_switching_the_setting_off_makes_no_request(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    http = FakeHttp(release())
    monkeypatch.setattr(updates, "http_get", http)
    with _app_client(tmp_path, monkeypatch) as c:  # "other": off by default
        assert updates.wait_for_background(5)
        c.put("/api/update/settings", json={"enabled": False})
        assert updates.wait_for_background(5)
    assert http.calls == []
