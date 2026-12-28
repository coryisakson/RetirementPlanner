"""Release pipeline: workflow YAML parses, wires the jobs together, and only references files that
exist; the upgrade docs describe what is built."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
ALL = sorted(p.name for p in WORKFLOWS.glob("*.yml"))
REPO_PATH = re.compile(
    r"(?<![\w./-])((?:desktop|web|scripts|docker|install|docs|rules|api|engine)/[\w./-]*\w)"
)


def load(name: str) -> dict[str, Any]:
    data: dict[str, Any] = yaml.safe_load((WORKFLOWS / name).read_text())
    return data


def triggers(wf: dict[str, Any]) -> dict[str, Any]:
    return wf.get("on", wf.get(True))  # PyYAML reads the bare key `on` as True


def step_text(job: dict[str, Any]) -> str:
    return "\n".join(str(s.get("run", "")) for s in job.get("steps", []))


@pytest.mark.parametrize("name", ALL)
def test_every_workflow_parses_with_jobs_and_least_privilege_defaults(name: str) -> None:
    wf = load(name)
    assert wf["jobs"]
    assert wf["permissions"].get("contents") in {"read", "write"}


@pytest.mark.parametrize("name", ALL)
def test_workflows_only_reference_files_that_exist(name: str) -> None:
    text = (WORKFLOWS / name).read_text()
    missing: list[str] = []
    # `uses: docker/login-action@v3` is an action, not a path in this repository.
    paths_only = re.sub(r"(?m)^\s*-?\s*uses:.*$", "", text)
    for m in REPO_PATH.finditer(paths_only):
        path = m.group(1)
        if "*" in path or path.startswith(("web/dist", "docs/UPGRADES.md#")):
            continue
        if not (ROOT / path).exists():
            missing.append(path)
    assert not missing, f"{name} references missing files: {missing}"
    for local in re.findall(r"uses:\s*(\./\S+)", text):
        assert (ROOT / local).is_file(), local


def test_release_triggers_on_v_tags_only() -> None:
    wf = load("release.yml")
    assert triggers(wf) == {"push": {"tags": ["v*"]}}
    assert wf["permissions"] == {"contents": "read"}


def test_release_verifies_the_tag_against_the_version_file_first() -> None:
    wf = load("release.yml")
    verify = wf["jobs"]["verify"]
    text = step_text(verify)
    assert "VERSION" in text and '"v$version"' in text and "exit 1" in text
    for job in ("windows", "mac-intel"):
        assert wf["jobs"][job]["needs"] == "verify"
    assert "publish" not in verify.get("needs", [])


def test_release_reuses_the_windows_workflow_instead_of_duplicating_it() -> None:
    wf = load("release.yml")
    windows = wf["jobs"]["windows"]
    assert windows["uses"] == "./.github/workflows/desktop-windows.yml"
    assert "steps" not in windows
    called = load("desktop-windows.yml")
    assert "workflow_call" in triggers(called)
    assert triggers(called)["workflow_call"]["outputs"]["version"]["value"]
    # still usable on its own
    assert "workflow_dispatch" in triggers(called)
    assert triggers(called)["push"]["tags"] == ["desktop-v*"]
    # the nested desktop-v release job needs write, so the caller must grant it
    assert windows["permissions"] == {"contents": "write"}
    assert called["jobs"]["release"]["permissions"] == {"contents": "write"}


def test_windows_version_comes_from_the_version_file() -> None:
    text = (WORKFLOWS / "desktop-windows.yml").read_text()
    assert "Get-Content VERSION" in text
    assert "desktop/version.txt" not in text


def test_mac_intel_is_optional_unsigned_and_builds_the_same_launcher() -> None:
    mac = load("release.yml")["jobs"]["mac-intel"]
    assert mac["runs-on"] == "macos-15-intel"
    assert mac["continue-on-error"] is True
    text = step_text(mac)
    assert "desktop/build_windows.py" in text  # same PyInstaller spec as Windows
    assert "--selftest" in text
    assert "ditto -c -k" in text and "RetirementPlanner-macOS-Intel-" in text
    assert "unsigned" in (WORKFLOWS / "release.yml").read_text().lower()
    uploads = [s for s in mac["steps"] if str(s.get("uses", "")).startswith("actions/upload")]
    assert uploads


def test_publish_does_not_depend_on_the_mac_result_and_writes_the_release() -> None:
    wf = load("release.yml")
    publish = wf["jobs"]["publish"]
    assert set(publish["needs"]) == {"verify", "windows", "mac-intel"}
    assert "needs.windows.result == 'success'" in publish["if"]
    assert "mac-intel.result" not in publish["if"]
    assert publish["permissions"] == {"contents": "write"}
    downloads = [
        s for s in publish["steps"] if str(s.get("uses", "")).startswith("actions/download")
    ]
    mac_dl = next(s for s in downloads if "macOS" in s["with"]["name"])
    assert mac_dl["continue-on-error"] is True
    win_dl = next(s for s in downloads if "Windows" in s["with"]["name"])
    assert win_dl.get("continue-on-error") is not True


def test_publish_writes_sha256sums_for_every_asset_and_generates_notes() -> None:
    text = step_text(load("release.yml")["jobs"]["publish"])
    assert "sha256sum RetirementPlanner-* > SHA256SUMS" in text
    assert "rm -f SHA256SUMS" in text  # the per-artifact file is replaced by the combined one
    assert "gh release create" in text and "--generate-notes" in text
    assert "release/*" in text


def test_user_inputs_are_not_interpolated_into_scripts() -> None:
    for name in ("release.yml", "promote-stable.yml"):
        for job in load(name)["jobs"].values():
            for s in job.get("steps", []):
                run = str(s.get("run", ""))
                assert "github.event.inputs" not in run and "inputs.version" not in run


def test_version_file_and_desktop_copy_agree() -> None:
    assert (ROOT / "VERSION").read_text() == (ROOT / "desktop" / "version.txt").read_text()
    assert re.fullmatch(r"\d+\.\d+\.\d+\n", (ROOT / "VERSION").read_text())


# --- docs ---------------------------------------------------------------------------


def test_upgrades_doc_describes_what_exists() -> None:
    text = (ROOT / "docs" / "UPGRADES.md").read_text()
    assert "planned, not built" not in text.lower()
    for needle in (
        "stable",
        "latest",
        "promote-stable",
        "bump-app-version.sh",
        "git tag v",
        "SHA256SUMS",
        "rollback",
        "RP_UPDATE_CHECK",
        "Update now",
        "experimental",
    ):
        assert needle.lower() in text.lower(), needle


def test_upgrades_doc_links_to_files_that_exist() -> None:
    text = (ROOT / "docs" / "UPGRADES.md").read_text()
    for target in re.findall(r"\]\((?!https?:)([^)#]+)\)", text):
        assert (ROOT / "docs" / target).resolve().exists(), target


def test_readme_update_section_points_to_the_upgrade_doc() -> None:
    text = (ROOT / "README.md").read_text()
    section = text.split("### 4. Updating and rollback")[1].split("\n## ")[0]
    assert "docs/UPGRADES.md" in section
    assert "only planned" not in section
    assert "tags named `desktop-v" not in text


def test_docs_say_docker_and_olares_check_for_updates_by_default() -> None:
    # Owner decision: Docker (and Olares, same image) has the update check on by default.
    assert "RP_ENVIRONMENT=docker" in (ROOT / "docker" / "Dockerfile").read_text()
    for name in ("CLAUDE.md", "README.md", "docs/UPGRADES.md", "docs/DEVELOPMENT.md"):
        text = " ".join((ROOT / name).read_text().split()).lower()
        assert "off for docker" not in text, name
        assert "off in docker" not in text, name
        assert "desktop app only" not in text, name
        assert "no network calls at runtime:" not in text, name
