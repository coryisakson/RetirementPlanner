"""Every relative link in the README and docs points at a file that exists."""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = [ROOT / "README.md", *sorted((ROOT / "docs").glob("*.md"))]


def test_relative_markdown_links_resolve() -> None:
    missing = []
    for f in FILES:
        for target in re.findall(r"\]\((?!https?:|mailto:|#)([^)#\s]+)", f.read_text()):
            if not (f.parent / target).resolve().exists():
                missing.append(f"{f.relative_to(ROOT)} -> {target}")
    assert not missing, missing
