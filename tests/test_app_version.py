"""App version: one source (VERSION), the bundled version.txt, the dev fallback, /api/version,
and the bump script."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from planner_api.main import create_app
from planner_api.version import RELEASE_DATE, app_version, build_id, image_tag, release

ROOT = Path(__file__).resolve().parents[1]
SEMVER = re.compile(r"^\d+\.\d+\.\d+$")


def test_repo_version_file_is_semver_and_drives_app_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("RP_VERSION_FILE", raising=False)
    text = (ROOT / "VERSION").read_text().strip()
    assert SEMVER.match(text)
    assert app_version() == text


def test_bundled_version_file_is_read(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    f = tmp_path / "version.txt"
    f.write_text("3.4.5\n")
    monkeypatch.setenv("RP_VERSION_FILE", str(f))
    assert app_version() == "3.4.5"


def test_falls_back_to_dev_when_nothing_is_readable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("RP_VERSION_FILE", str(tmp_path / "missing.txt"))
    assert app_version(search=[tmp_path / "nope"]) == "dev"


def test_garbage_version_file_is_ignored(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    f = tmp_path / "version.txt"
    f.write_text("<html>oops</html>")
    monkeypatch.setenv("RP_VERSION_FILE", str(f))
    assert app_version(search=[]) == "dev"


def test_build_and_image_tag_come_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RP_BUILD", "abc1234")
    monkeypatch.setenv("RP_IMAGE_TAG", "stable")
    assert build_id() == "abc1234"
    assert image_tag() == "stable"
    monkeypatch.delenv("RP_BUILD")
    monkeypatch.delenv("RP_IMAGE_TAG")
    assert build_id() == "dev"
    assert image_tag() is None


def test_version_endpoint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RP_BUILD", "abc1234")
    monkeypatch.delenv("RP_IMAGE_TAG", raising=False)
    client = TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "t.db"))
    r = client.get("/api/version")
    assert r.status_code == 200
    assert r.json() == {
        "version": app_version(),
        "build": "abc1234",
        "release": app_version(),
        "released": RELEASE_DATE,
    }


def test_version_endpoint_includes_image_tag_when_set(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("RP_IMAGE_TAG", "latest")
    client = TestClient(create_app(static_dir=tmp_path, db_path=tmp_path / "t.db"))
    assert client.get("/api/version").json()["image_tag"] == "latest"


def test_pyproject_reads_version_from_the_version_file() -> None:
    text = (ROOT / "pyproject.toml").read_text()
    assert 'dynamic = ["version"]' in text
    assert 'version = {file = ["VERSION"]}' in text


def test_pyinstaller_bundles_version_txt() -> None:
    assert "version.txt" in (ROOT / "desktop" / "build_windows.py").read_text()


def test_dockerfile_bundles_version_txt() -> None:
    text = (ROOT / "docker" / "Dockerfile").read_text()
    assert "RP_VERSION_FILE=/app/version.txt" in text
    assert "VERSION /app/version.txt" in text


def _bump(tmp_path: Path, *args: str) -> subprocess.CompletedProcess[str]:
    (tmp_path / "scripts").mkdir(exist_ok=True)
    shutil.copy(ROOT / "scripts" / "bump-app-version.sh", tmp_path / "scripts")
    (tmp_path / "desktop").mkdir(exist_ok=True)
    (tmp_path / "VERSION").write_text("0.1.0\n")
    (tmp_path / "api" / "planner_api").mkdir(parents=True, exist_ok=True)
    (tmp_path / "api" / "planner_api" / "version.py").write_text('RELEASE_DATE = "2000-01-01"\n')
    (tmp_path / "desktop" / "version.txt").write_text("0.1.0\n")
    return subprocess.run(
        ["sh", str(tmp_path / "scripts" / "bump-app-version.sh"), *args],
        capture_output=True,
        text=True,
        check=False,
    )


def test_bump_script_writes_version_and_desktop_copy(tmp_path: Path) -> None:
    r = _bump(tmp_path, "0.2.0")
    assert r.returncode == 0, r.stderr
    assert (tmp_path / "VERSION").read_text() == "0.2.0\n"
    assert (tmp_path / "desktop" / "version.txt").read_text() == "0.2.0\n"
    stamped = (tmp_path / "api" / "planner_api" / "version.py").read_text()
    assert re.fullmatch(r'RELEASE_DATE = "20\d\d-\d\d-\d\d"\n', stamped)
    assert "2000-01-01" not in stamped


@pytest.mark.parametrize("bad", ["1.2", "v1.2.3", "1.2.3-rc1", "abc", ""])
def test_bump_script_rejects_non_semver(tmp_path: Path, bad: str) -> None:
    r = _bump(tmp_path, bad)
    assert r.returncode != 0
    assert (tmp_path / "VERSION").read_text() == "0.1.0\n"


def test_bump_script_leaves_the_olares_chart_alone() -> None:
    assert "olares" not in (ROOT / "scripts" / "bump-app-version.sh").read_text().lower()


def test_release_prefers_the_deployment_values(monkeypatch) -> None:
    for name in ("RP_RELEASE_VERSION", "RP_RELEASE_DATE", "RP_BUILD_DATE"):
        monkeypatch.delenv(name, raising=False)
    assert release("1.2.3") == {"release": "1.2.3", "released": RELEASE_DATE}
    monkeypatch.setenv("RP_BUILD_DATE", "2026-01-02T03:04:05Z")
    assert release("1.2.3") == {"release": "1.2.3", "released": "2026-01-02"}
    monkeypatch.setenv("RP_RELEASE_VERSION", "9.9.9")
    monkeypatch.setenv("RP_RELEASE_DATE", "2026-02-03")
    assert release("1.2.3") == {"release": "9.9.9", "released": "2026-02-03"}
