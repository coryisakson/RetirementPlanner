"""Docker update kit: required flags and wording in the scripts, the workflows, and the behaviour of
update.sh / install.sh / uninstall.sh run for real against fake `docker`, `curl`, `crontab`, `sleep`
and `uname` programs (no Docker, no network, no real crontab).

PowerShell cannot run here: update.ps1 / install.ps1 / uninstall.ps1 are only checked for the same
flags and wording."""

from __future__ import annotations

import os
import stat
import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
KIT = ROOT / "install" / "docker"
WORKFLOWS = ROOT / ".github" / "workflows"
PROMPT = "Check for updates automatically each week? [y/N]"


def _text(name: str) -> str:
    return (KIT / name).read_text()


# --- static checks --------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["update.sh", "update.ps1"])
def test_update_scripts_have_the_required_features(name: str) -> None:
    text = _text(name)
    for needle in (
        "stable",
        "latest",
        "RP_TAG",
        ".env",
        "update.log",
        "/api/version",
        "/api/health",
    ):
        assert needle in text, f"{name} lacks {needle}"
    assert "90" in text  # the health wait
    assert "rollback" in text.lower() or "rolling back" in text.lower()
    assert "backups" in text and "-Skip 3" in text.replace("tail -n +4", "-Skip 3")


def test_update_scripts_take_a_channel_flag() -> None:
    assert "--channel" in _text("update.sh")
    ps = _text("update.ps1")
    assert "$Channel" in ps and "ValidateSet('stable', 'latest')" in ps


@pytest.mark.parametrize("name", ["install.sh", "install.ps1"])
def test_install_scripts_ask_about_weekly_updates(name: str) -> None:
    assert PROMPT in _text(name)


def test_install_registers_a_weekly_job_per_platform() -> None:
    sh, ps = _text("install.sh"), _text("install.ps1")
    assert "crontab" in sh and "LaunchAgents" in sh and "launchctl" in sh
    assert "schtasks /Create" in ps and "/SC WEEKLY" in ps


def test_uninstall_removes_the_weekly_job_per_platform() -> None:
    sh, ps = _text("uninstall.sh"), _text("uninstall.ps1")
    assert "crontab" in sh and "LaunchAgents" in sh and "launchctl" in sh
    assert "schtasks /Delete" in ps


def test_compose_follows_stable_by_default() -> None:
    data = yaml.safe_load((KIT / "compose.yaml").read_text())
    assert data["services"]["planner"]["image"].endswith(":${RP_TAG:-stable}")


def test_image_workflow_adds_the_version_tag_only_when_version_changed() -> None:
    text = (WORKFLOWS / "image.yml").read_text()
    wf = yaml.safe_load(text)
    steps = wf["jobs"]["build-push"]["steps"]
    step = next(s for s in steps if s.get("id") == "version")
    assert "VERSION" in step["run"] and "git diff --quiet" in step["run"]
    build = next(s for s in steps if str(s.get("uses", "")).startswith("docker/build-push-action"))
    tags = build["with"]["tags"]
    assert "env.IMAGE }}:latest" in tags and "github.sha }}" in tags  # Olares pipeline unchanged
    assert "steps.version.outputs.tag" in tags
    assert "RP_BUILD=${{ github.sha }}" in build["with"]["build-args"]
    checkout = next(s for s in steps if str(s.get("uses", "")).startswith("actions/checkout"))
    assert checkout["with"]["fetch-depth"] == 0
    assert "stable" not in tags  # only promote-stable moves it


def test_promote_stable_workflow() -> None:
    text = (WORKFLOWS / "promote-stable.yml").read_text()
    wf = yaml.safe_load(text)
    triggers = wf.get("on", wf.get(True))
    assert list(triggers) == ["workflow_dispatch"]
    assert triggers["workflow_dispatch"]["inputs"]["version"]["required"] is True
    assert wf["permissions"] == {"contents": "read", "packages": "write"}
    assert "docker buildx imagetools create" in text
    assert '--tag "$IMAGE:stable" "$IMAGE:$VERSION"' in text
    # the input is passed through env, never interpolated into the script
    run_steps = [s["run"] for s in wf["jobs"]["promote"]["steps"] if "run" in s]
    assert not any("${{" in r for r in run_steps)


def test_dockerfile_declares_the_build_arg() -> None:
    text = (ROOT / "docker" / "Dockerfile").read_text()
    assert "ARG RP_BUILD" in text


# --- behaviour with fake programs -----------------------------------------------------------------

FAKE_DOCKER = r"""#!/bin/sh
S="$FAKE_STATE"
echo "docker $*" >> "$S/calls"
envtag() { sed -n 's/^RP_TAG=//p' "$PWD/.env" 2>/dev/null | tail -n 1; }
case "$1" in
  info) exit 0 ;;
  compose)
    shift
    case "$1" in
      version) exit 0 ;;
      ps) [ -f "$S/no_container" ] || echo cid123; exit 0 ;;
      pull) [ -f "$S/fail_pull" ] && exit 1; echo "$(envtag)" > "$S/pulled_tag"; exit 0 ;;
      stop|start|down|run) exit 0 ;;
      up)
        tag="$(envtag)"
        echo "$tag" >> "$S/up_tags"
        case "$tag" in
          0.1.0|previous) echo 0.1.0 > "$S/version" ;;
          *) [ -f "$S/pulled_tag" ] && echo 0.2.0 > "$S/version" ;;
        esac
        exit 0 ;;
    esac ;;
  inspect) echo sha256:oldimage; exit 0 ;;
  tag) exit 0 ;;
  image) exit 0 ;;
  cp)
    case "$2" in
      cid123:/data/planner.db)
        [ -f "$S/fail_cp" ] && exit 1
        cp "$S/volume.db" "$3"; exit $? ;;
      cid123:/data/planner.db-*) exit 1 ;;
    esac
    case "$3" in
      cid123:/data/planner.db) cp "$2" "$S/restored.db"; exit 0 ;;
    esac ;;
esac
exit 0
"""

FAKE_CURL = r"""#!/bin/sh
S="$FAKE_STATE"
for a in "$@"; do url="$a"; done
echo "curl $url" >> "$S/calls"
ver="$(cat "$S/version")"
case "$url" in
  */api/health)
    if [ -f "$S/unhealthy" ] && [ "$ver" != "0.1.0" ]; then exit 22; fi
    echo '{"status":"ok"}'; exit 0 ;;
  */api/version)
    [ -f "$S/old_has_no_version" ] && [ "$ver" = "0.1.0" ] && exit 22
    printf '{"version":"%s","build":"x"}' "$ver"; exit 0 ;;
esac
exit 22
"""

FAKE_CRONTAB = r"""#!/bin/sh
S="$FAKE_STATE"
if [ "$1" = "-l" ]; then
  [ -f "$S/crontab" ] && cat "$S/crontab" && exit 0
  exit 1
fi
cat > "$S/crontab.new"
mv "$S/crontab.new" "$S/crontab"
"""

FAKE_NOOP = "#!/bin/sh\nexit 0\n"
FAKE_UNAME = '#!/bin/sh\n[ "$1" = "-s" ] && echo "${FAKE_UNAME:-Linux}" || echo x\n'


class Rig:
    def __init__(self, tmp_path: Path) -> None:
        self.home = tmp_path / "home"
        self.dir = self.home / "RetirementPlanner"
        self.state = tmp_path / "state"
        self.bin = tmp_path / "bin"
        for d in (self.dir, self.state, self.bin):
            d.mkdir(parents=True)
        (self.dir / "compose.yaml").write_text((KIT / "compose.yaml").read_text())
        (self.dir / ".env").write_text("RP_TAG=stable\n")
        (self.state / "version").write_text("0.1.0")
        (self.state / "volume.db").write_bytes(b"SQLite format 3\x00 synthetic")
        for name, body in {
            "docker": FAKE_DOCKER,
            "curl": FAKE_CURL,
            "crontab": FAKE_CRONTAB,
            "sleep": FAKE_NOOP,
            "launchctl": FAKE_NOOP,
            "uname": FAKE_UNAME,
        }.items():
            f = self.bin / name
            f.write_text(body)
            f.chmod(f.stat().st_mode | stat.S_IXUSR)

    def run(
        self, script: str, *args: str, stdin: str = "", extra_env: dict[str, str] | None = None
    ) -> subprocess.CompletedProcess[str]:
        env = {
            "PATH": f"{self.bin}:/usr/bin:/bin",
            "HOME": str(self.home),
            "FAKE_STATE": str(self.state),
            "RP_HEALTH_TIMEOUT": "6",
            "RP_POLL_SECONDS": "2",
        }
        env.update(extra_env or {})
        return subprocess.run(
            ["sh", str(KIT / script), *args],
            input=stdin,
            capture_output=True,
            text=True,
            env=env,
            cwd=self.home,
            check=False,
            timeout=60,
        )

    def flag(self, name: str) -> None:
        (self.state / name).write_text("1")

    def calls(self) -> list[str]:
        f = self.state / "calls"
        return f.read_text().splitlines() if f.exists() else []

    def env_tag(self) -> str:
        for line in (self.dir / ".env").read_text().splitlines():
            if line.startswith("RP_TAG="):
                last = line.split("=", 1)[1]
        return last

    def log(self) -> str:
        return (self.dir / "update.log").read_text()


@pytest.fixture
def rig(tmp_path: Path) -> Rig:
    return Rig(tmp_path)


def test_update_happy_path_prints_old_and_new_version_and_logs(rig: Rig) -> None:
    r = rig.run("update.sh")
    assert r.returncode == 0, r.stderr + r.stdout
    assert "Updated: 0.1.0 -> 0.2.0 (channel stable)" in r.stdout
    assert "Updated: 0.1.0 -> 0.2.0" in rig.log()
    (backup,) = list((rig.dir / "backups").iterdir())
    assert (backup / "planner.db").read_bytes().startswith(b"SQLite format 3")
    calls = rig.calls()
    assert calls.index("docker compose pull") < calls.index("docker compose stop")
    assert calls.index("docker compose stop") < calls.index("docker compose up -d")


def test_update_keeps_the_three_newest_backups(rig: Rig) -> None:
    for name in ("20260101-000000", "20260102-000000", "20260103-000000", "20260104-000000"):
        (rig.dir / "backups" / name).mkdir(parents=True)
    r = rig.run("update.sh")
    assert r.returncode == 0, r.stderr
    kept = sorted(p.name for p in (rig.dir / "backups").iterdir())
    assert len(kept) == 3
    assert "20260101-000000" not in kept and "20260102-000000" not in kept


def test_backup_failure_changes_nothing_and_does_not_pull_up(rig: Rig) -> None:
    rig.flag("fail_cp")
    r = rig.run("update.sh")
    assert r.returncode == 1
    assert "Backup failed" in r.stdout
    assert "docker compose up -d" not in rig.calls()
    assert "docker compose start" in rig.calls()  # the old container is running again
    assert rig.env_tag() == "stable"
    assert not list((rig.dir / "backups").glob("*/planner.db"))


def test_missing_container_counts_as_a_failed_backup(rig: Rig) -> None:
    rig.flag("no_container")
    r = rig.run("update.sh")
    assert r.returncode == 1
    assert "docker compose up -d" not in rig.calls()


def test_pull_failure_changes_nothing(rig: Rig) -> None:
    rig.flag("fail_pull")
    r = rig.run("update.sh")
    assert r.returncode == 1
    assert "docker compose stop" not in rig.calls()
    assert rig.env_tag() == "stable"


def test_unhealthy_update_rolls_back_and_restores_the_backup(rig: Rig) -> None:
    rig.flag("unhealthy")
    r = rig.run("update.sh")
    assert r.returncode == 1
    assert "did not answer within 6s" in r.stdout
    assert "Rolled back: running 0.1.0 again with RP_TAG=0.1.0" in r.stdout
    assert rig.env_tag() == "0.1.0"  # pinned to the previous version
    assert (rig.state / "restored.db").read_bytes() == (rig.state / "volume.db").read_bytes()
    assert "docker tag sha256:oldimage ghcr.io/coryisakson/retirementplanner:0.1.0" in rig.calls()
    assert rig.state.joinpath("up_tags").read_text().split() == ["stable", "0.1.0"]
    assert "Rolled back" in rig.log()


def test_rollback_tag_is_previous_when_the_old_version_is_unknown(rig: Rig) -> None:
    rig.flag("unhealthy")
    rig.flag("old_has_no_version")
    r = rig.run("update.sh")
    assert r.returncode == 1
    assert rig.env_tag() == "previous"
    assert "running version unknown" in r.stdout


def test_channel_flag_is_remembered_in_env(rig: Rig) -> None:
    r = rig.run("update.sh", "--channel", "latest")
    assert r.returncode == 0, r.stderr
    assert rig.env_tag() == "latest"
    assert "(channel latest)" in r.stdout
    assert (rig.state / "pulled_tag").read_text().strip() == "latest"


def test_channel_comes_from_env_when_no_flag(rig: Rig) -> None:
    (rig.dir / ".env").write_text("RP_TAG=latest\n")
    assert rig.run("update.sh").returncode == 0
    assert (rig.state / "pulled_tag").read_text().strip() == "latest"


def test_default_channel_is_stable_without_an_env_file(rig: Rig) -> None:
    (rig.dir / ".env").unlink()
    assert rig.run("update.sh").returncode == 0
    assert rig.env_tag() == "stable"


def test_pinned_tag_is_left_alone_without_a_channel_flag(rig: Rig) -> None:
    (rig.dir / ".env").write_text("RP_TAG=0.1.0\n")
    r = rig.run("update.sh")
    assert r.returncode == 0
    assert "pinned to 0.1.0" in r.stdout
    assert "docker compose pull" not in rig.calls()
    assert rig.run("update.sh", "--channel", "stable").returncode == 0
    assert rig.env_tag() == "stable"


@pytest.mark.parametrize("args", [["--channel", "beta"], ["--channel"], ["--nope"]])
def test_bad_arguments_exit_2_before_touching_docker(rig: Rig, args: list[str]) -> None:
    r = rig.run("update.sh", *args)
    assert r.returncode == 2
    assert rig.calls() == []


def test_other_env_lines_survive_a_channel_change(rig: Rig) -> None:
    (rig.dir / ".env").write_text("FOO=bar\nRP_TAG=stable\n")
    assert rig.run("update.sh", "--channel", "latest").returncode == 0
    text = (rig.dir / ".env").read_text()
    assert "FOO=bar" in text and text.count("RP_TAG=") == 1


# --- install / uninstall scheduling ---------------------------------------------------------------


def _stage_install(rig: Rig, with_scripts: bool = True) -> Path:
    """Run install.sh from a copy of the kit so the sibling-script copy is exercised."""
    src = rig.home / "download"
    src.mkdir(exist_ok=True)
    for name in ("install.sh", "update.sh", "uninstall.sh", "UNINSTALL.md", "compose.yaml"):
        if name.endswith(".sh") and name != "install.sh" and not with_scripts:
            continue
        (src / name).write_text((KIT / name).read_text())
    return src


def _install(rig: Rig, answer: str, **kw: Any) -> subprocess.CompletedProcess[str]:
    src = _stage_install(rig, **kw)
    (rig.dir / "compose.yaml").unlink()
    (rig.dir / ".env").unlink()
    env = {
        "PATH": f"{rig.bin}:/usr/bin:/bin",
        "HOME": str(rig.home),
        "FAKE_STATE": str(rig.state),
        "RP_AUTO_UPDATE": answer,
        "FAKE_UNAME": os.environ.get("FAKE_UNAME", "Linux"),
    }
    return subprocess.run(
        ["sh", str(src / "install.sh")],
        capture_output=True,
        text=True,
        env=env,
        cwd=rig.home,
        check=False,
        timeout=60,
    )


def test_install_yes_adds_one_weekly_cron_line_and_copies_scripts(rig: Rig) -> None:
    (rig.state / "crontab").write_text("0 1 * * * echo keep-me\n")
    r = _install(rig, "y")
    assert r.returncode == 0, r.stderr + r.stdout
    cron = (rig.state / "crontab").read_text().splitlines()
    assert "0 1 * * * echo keep-me" in cron
    (ours,) = [c for c in cron if "retirement-planner-update" in c]
    assert ours.startswith("0 10 * * 1 ") and f"{rig.dir}/update.sh" in ours
    assert (rig.dir / "update.sh").is_file() and (rig.dir / "uninstall.sh").is_file()
    assert (rig.dir / ".env").read_text() == "RP_TAG=stable\n"
    assert "registered" in r.stdout


def test_install_twice_does_not_duplicate_the_cron_line(rig: Rig) -> None:
    assert _install(rig, "y").returncode == 0
    assert _install(rig, "y").returncode == 0
    cron = (rig.state / "crontab").read_text().splitlines()
    assert sum("retirement-planner-update" in c for c in cron) == 1


@pytest.mark.parametrize("answer", ["n", "N", "no", "x"])
def test_install_no_registers_nothing(rig: Rig, answer: str) -> None:
    r = _install(rig, answer)
    assert r.returncode == 0, r.stderr + r.stdout
    assert not (rig.state / "crontab").exists()
    assert "No automatic updates" in r.stdout


def test_install_prompts_when_not_preanswered_and_empty_input_means_no(rig: Rig) -> None:
    src = _stage_install(rig)
    (rig.dir / "compose.yaml").unlink()
    (rig.dir / ".env").unlink()
    env = {
        "PATH": f"{rig.bin}:/usr/bin:/bin",
        "HOME": str(rig.home),
        "FAKE_STATE": str(rig.state),
    }
    r = subprocess.run(
        ["sh", str(src / "install.sh")],
        input="\n",
        capture_output=True,
        text=True,
        env=env,
        cwd=rig.home,
        check=False,
        timeout=60,
        start_new_session=True,  # no controlling terminal: the answer comes from stdin
    )
    assert PROMPT in r.stdout
    assert not (rig.state / "crontab").exists()


def test_install_without_sibling_update_script_skips_the_job_and_says_so(rig: Rig) -> None:
    r = _install(rig, "y", with_scripts=False)
    assert r.returncode == 0, r.stderr + r.stdout
    assert not (rig.state / "crontab").exists()
    assert "update.sh was not next to install.sh" in r.stdout


def test_install_on_macos_writes_a_launchd_plist(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FAKE_UNAME", "Darwin")
    r = _install(rig, "y")
    assert r.returncode == 0, r.stderr + r.stdout
    plist = rig.home / "Library" / "LaunchAgents" / "com.retirementplanner.update.plist"
    text = plist.read_text()
    assert f"{rig.dir}/update.sh" in text and "<key>Weekday</key><integer>1</integer>" in text
    assert not (rig.state / "crontab").exists()


def test_uninstall_removes_only_our_cron_line_and_stops_the_container(rig: Rig) -> None:
    (rig.state / "crontab").write_text(
        "0 1 * * * echo keep-me\n0 10 * * 1 /bin/sh /x/update.sh # retirement-planner-update\n"
    )
    r = rig.run("uninstall.sh")
    assert r.returncode == 0, r.stderr + r.stdout
    assert (rig.state / "crontab").read_text() == "0 1 * * * echo keep-me\n"
    assert "docker compose down" in rig.calls()
    assert "docker compose down -v" not in rig.calls()  # data is kept


def test_uninstall_removes_the_launchd_plist(rig: Rig) -> None:
    plist = rig.home / "Library" / "LaunchAgents" / "com.retirementplanner.update.plist"
    plist.parent.mkdir(parents=True)
    plist.write_text("<plist/>")
    assert rig.run("uninstall.sh").returncode == 0
    assert not plist.exists()
