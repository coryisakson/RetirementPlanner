"""Install kit sanity: Docker compose file and scripts, image workflow platforms."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
KIT = ROOT / "install" / "docker"
SCRIPTS = ["install.sh", "install.ps1", "update.sh", "update.ps1"]


def _compose() -> dict[str, Any]:
    data: dict[str, Any] = yaml.safe_load((KIT / "compose.yaml").read_text())
    return data


def test_compose_uses_public_image_and_tag_variable() -> None:
    svc = _compose()["services"]["planner"]
    # The kit follows the verified `stable` channel by default (was `latest` before the stable tag
    # existed); the app reports the tag it runs as RP_IMAGE_TAG.
    assert svc["image"] == "ghcr.io/coryisakson/retirementplanner:${RP_TAG:-stable}"
    assert svc["environment"]["RP_IMAGE_TAG"] == "${RP_TAG:-stable}"
    assert "build" not in svc


def test_compose_binds_only_localhost() -> None:
    ports = _compose()["services"]["planner"]["ports"]
    assert ports == ["127.0.0.1:8080:8080"]


def test_compose_has_volume_restart_and_healthcheck() -> None:
    svc = _compose()["services"]["planner"]
    assert "planner-data:/data" in svc["volumes"]
    assert "planner-data" in _compose()["volumes"]
    assert svc["restart"] == "unless-stopped"
    assert "/api/health" in " ".join(svc["healthcheck"]["test"])


@pytest.mark.parametrize("name", SCRIPTS)
def test_scripts_exist_and_are_clean(name: str) -> None:
    text = (KIT / name).read_text()
    assert text.strip()
    assert not re.search(r"(password|token|secret)\s*[=:]\s*\S", text, re.I)
    assert "ghp_" not in text


@pytest.mark.parametrize("name", [n for n in SCRIPTS if n.endswith(".sh")])
def test_shell_scripts_have_shebang_and_strict_mode(name: str) -> None:
    lines = (KIT / name).read_text().splitlines()
    assert lines[0].startswith("#!")
    assert "set -eu" in lines


def test_install_scripts_embed_the_compose_file() -> None:
    for name in ("install.sh", "install.ps1"):
        text = (KIT / name).read_text()
        assert "127.0.0.1:8080:8080" in text
        assert "ghcr.io/coryisakson/retirementplanner" in text


def test_embedded_compose_matches_the_kit_file() -> None:
    """The scripts embed compose.yaml; keep the copies identical."""
    compose = (KIT / "compose.yaml").read_text().strip()
    for name in ("install.sh", "install.ps1"):
        assert compose in (KIT / name).read_text().replace("\r\n", "\n"), name


def test_image_workflow_builds_amd64_and_arm64() -> None:
    wf = yaml.safe_load((ROOT / ".github" / "workflows" / "image.yml").read_text())
    steps = wf["jobs"]["build-push"]["steps"]
    build = next(s for s in steps if s.get("uses", "").startswith("docker/build-push-action"))
    assert set(build["with"]["platforms"].split(",")) == {"linux/amd64", "linux/arm64"}
    uses = [s["uses"].split("@")[0] for s in steps if "uses" in s]
    assert uses.index("docker/setup-qemu-action") < uses.index("docker/setup-buildx-action")


def test_desktop_workflow_parses_and_scopes_permissions() -> None:
    path = ROOT / ".github" / "workflows" / "desktop-windows.yml"
    wf = yaml.safe_load(path.read_text())
    triggers = wf.get("on", wf.get(True))  # PyYAML reads the bare key `on` as True
    assert "workflow_dispatch" in triggers and triggers["push"]["tags"] == ["desktop-v*"]
    assert wf["permissions"] == {"contents": "read"}
    assert wf["jobs"]["build"]["runs-on"] == "windows-latest"
    assert wf["jobs"]["release"]["permissions"] == {"contents": "write"}
    text = path.read_text()
    assert text.count("--selftest") >= 2  # bundle and installed copy
    assert "/VERYSILENT" in text and "SHA256" in text
    steps = wf["jobs"]["build"]["steps"]
    node = next(s for s in steps if str(s.get("uses", "")).startswith("actions/setup-node"))
    major = node["with"]["node-version"]
    assert f"node:{major}-" in (ROOT / "docker" / "Dockerfile").read_text()


def test_readme_docker_section_is_honest_and_matches_the_kit() -> None:
    """The README must not promise a 'one-line script' that does not exist, and its docker-run
    one-liner must track the kit's image, channel and bindings so the two never drift apart."""
    text = (ROOT / "README.md").read_text()
    assert "one-line script" not in text
    line = next((ln for ln in text.splitlines() if ln.strip().startswith("docker run ")), None)
    assert line is not None, "README must carry the docker-run one-liner"
    svc = _compose()["services"]["planner"]
    image = svc["image"].replace("${RP_TAG:-stable}", "stable")
    assert image in line
    assert "-p 127.0.0.1:8080:8080" in line
    assert "-v planner-data:/data" in line
    assert "--restart unless-stopped" in line
