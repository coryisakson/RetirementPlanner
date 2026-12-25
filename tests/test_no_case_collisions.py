"""Windows and macOS compare module names without case, and TypeScript resolves imports without
the extension, so `ChatNotice.tsx` next to `chatNotice.ts` breaks `tsc` there while Linux passes."""

import subprocess
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_no_two_web_modules_differ_only_by_case() -> None:
    names = subprocess.run(
        ["git", "ls-files", "web/src"], cwd=ROOT, capture_output=True, text=True, check=True
    ).stdout.split()
    seen: dict[str, list[str]] = defaultdict(list)
    for n in names:
        if n.endswith((".ts", ".tsx")):
            seen[n.rsplit(".", 1)[0].lower()].append(n)
    clashes = {k: v for k, v in seen.items() if len(v) > 1}
    assert not clashes, clashes
