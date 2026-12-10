"""Static sanity checks for the image and deploy files (no Docker daemon needed)."""

import re
import tomllib
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[1]
DOCKERFILE = ROOT / "docker" / "Dockerfile"
CHART = ROOT / "olares" / "retirementplanner"


def _load(path: Path) -> Any:
    return yaml.safe_load(path.read_text())


def test_dockerfile_copy_sources_exist() -> None:
    for line in DOCKERFILE.read_text().splitlines():
        m = re.match(r"COPY (?!--from)(.+)", line)
        if m:
            for src in m.group(1).split()[:-1]:
                assert (ROOT / src).exists(), f"COPY source missing: {src}"


def test_dockerfile_runtime_contract() -> None:
    text = DOCKERFILE.read_text()
    assert text.count("FROM ") >= 3  # multi-stage
    assert "USER 1000:1000" in text
    assert "EXPOSE 8080" in text
    assert 'VOLUME ["/data"]' in text
    assert "HEALTHCHECK" in text and "/api/health" in text


def test_entrypoint_migrates_before_serving_on_writable_data() -> None:
    text = DOCKERFILE.read_text()
    assert "DATA_DIR=/data" in text and "chown 1000:1000 /data" in text
    entry = (ROOT / "docker" / "entrypoint.sh").read_text()
    migrate = entry.index("python -m planner_api.db.migrate")
    assert entry.index('[ ! -w "${DATA_DIR}" ]') < migrate < entry.index("exec uvicorn")
    package_data = tomllib.loads((ROOT / "pyproject.toml").read_text())["tool"]["setuptools"]
    assert "migrations/script.py.mako" in package_data["package-data"]["planner_api"]


def test_image_ships_rule_tables() -> None:
    text = DOCKERFILE.read_text()
    assert "COPY rules/ /app/rules/" in text
    assert "RULES_DIR=/app/rules" in text
    ignored = (ROOT / ".dockerignore").read_text().split()
    assert "rules" not in ignored and "rules/" not in ignored
    deps = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["dependencies"]
    assert any(d.lower().startswith("pyyaml") for d in deps)


def test_image_ships_historical_dataset() -> None:
    """Historical replay reads the bundled dataset; nothing is downloaded at runtime."""
    text = DOCKERFILE.read_text()
    assert "COPY data/historical/ /app/data/historical/" in text
    assert "HISTORICAL_DIR=/app/data/historical" in text
    ignored = (ROOT / ".dockerignore").read_text().split()
    assert "!data/historical" in ignored
    for name in ("jst_usa_annual.csv", "SOURCE.md", "LICENCE.md"):
        assert (ROOT / "data" / "historical" / name).is_file()


def test_compose_builds_from_repo_root() -> None:
    svc = _load(ROOT / "compose.yaml")["services"]["planner"]
    assert (ROOT / svc["build"]["context"] / svc["build"]["dockerfile"]).is_file()
    assert svc["ports"] == ["8080:8080"]
    assert [v.split(":")[1] for v in svc["volumes"]] == ["/data"]


def test_workflow_pushes_amd64_and_arm64_to_ghcr() -> None:
    wf = _load(ROOT / ".github" / "workflows" / "image.yml")
    assert wf["permissions"]["packages"] == "write"
    step = next(s for s in wf["jobs"]["build-push"]["steps"] if "build-push" in s.get("uses", ""))
    assert step["with"]["platforms"] == "linux/amd64,linux/arm64"
    assert step["with"]["file"] == "docker/Dockerfile"
    assert wf["env"]["IMAGE"] == "ghcr.io/coryisakson/retirementplanner"


def test_olares_chart_identity_and_versions() -> None:
    manifest = _load(CHART / "OlaresManifest.yaml")
    chart = _load(CHART / "Chart.yaml")
    meta = manifest["metadata"]
    assert meta["name"] == meta["appid"] == chart["name"] == CHART.name
    assert meta["version"] == chart["version"]
    assert manifest["spec"]["supportArch"] == ["amd64"]
    assert manifest["spec"]["runAsUser"] is True
    assert manifest["options"]["apiTimeout"] == 0
    assert manifest["permission"]["appData"] is True
    visible = [e for e in manifest["entrances"] if not e.get("invisible")]
    assert len(visible) == 1 and visible[0]["port"] == 8080
    assert _load(CHART / "values.yaml")["image"]["repository"] == (
        "ghcr.io/coryisakson/retirementplanner"
    )


def test_password_hash_is_never_hard_coded() -> None:
    envs = {e["envName"]: e for e in _load(CHART / "OlaresManifest.yaml")["envs"]}
    assert envs["APP_PASSWORD_HASH"]["required"] is True
    assert "default" not in envs["APP_PASSWORD_HASH"]
    for path in [*CHART.rglob("*.yaml"), ROOT / "compose.yaml", DOCKERFILE]:
        assert "$argon2id$v=" not in path.read_text(), path
