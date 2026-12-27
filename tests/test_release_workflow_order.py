"""actions/checkout wipes the workspace, so it must run before any artifact download."""

from __future__ import annotations

from pathlib import Path

WORKFLOW = Path(__file__).resolve().parents[1] / ".github" / "workflows" / "release.yml"


def test_publish_checks_out_before_downloading_artifacts() -> None:
    publish = WORKFLOW.read_text().split("\n  publish:\n")[1]
    assert publish.index("actions/checkout@") < publish.index("actions/download-artifact@")
