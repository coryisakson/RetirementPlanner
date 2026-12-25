"""Build the Windows bundle: dist/RetirementPlanner/RetirementPlanner.exe (PyInstaller onedir).

Run from the repository root after `npm run build` in web/ and `pip install . -r
desktop/requirements-desktop.txt`:

    python desktop/build_windows.py

The console is kept (not --windowed) so `--selftest` can print; the launcher hides the console
window on a normal start.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def version_txt() -> Path:
    """Copy VERSION to build/version.txt, the name the app looks for inside the bundle."""
    out = ROOT / "build" / "version.txt"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text((ROOT / "VERSION").read_text())
    return out


def pyinstaller_args() -> list[str]:
    sep = os.pathsep
    args = [
        str(ROOT / "desktop" / "launcher.py"),
        "--name",
        "RetirementPlanner",
        "--onedir",
        "--noconfirm",
        "--clean",
        "--distpath",
        str(ROOT / "dist"),
        "--workpath",
        str(ROOT / "build" / "pyinstaller"),
        "--specpath",
        str(ROOT / "build"),
        "--add-data",
        f"{ROOT / 'web' / 'dist'}{sep}web/dist",
        "--add-data",
        f"{ROOT / 'rules'}{sep}rules",
        "--add-data",
        f"{ROOT / 'data' / 'historical'}{sep}data/historical",
        "--add-data",
        f"{version_txt()}{sep}.",
        "--paths",
        str(ROOT / "engine"),
        "--paths",
        str(ROOT / "api"),
        "--hidden-import",
        "updater",
        "--hidden-import",
        "uvicorn.logging",
        "--hidden-import",
        "uvicorn.loops.auto",
        "--hidden-import",
        "uvicorn.protocols.http.auto",
        "--hidden-import",
        "uvicorn.lifespan.on",
    ]
    for pkg in ("planner_api", "planner_engine"):
        args += ["--collect-submodules", pkg, "--collect-data", pkg]
    # `RetirementPlanner.exe --mcp-shim` (Claude Desktop's stdio bridge) imports these lazily.
    for pkg in ("mcp", "httpx2", "anyio"):
        args += ["--collect-all", pkg]
    # Alembic loads migration scripts from disk (not from the frozen archive) at runtime.
    args += [
        "--add-data",
        f"{ROOT / 'api' / 'planner_api' / 'migrations'}{sep}planner_api/migrations",
    ]
    return args


def main() -> int:
    if not (ROOT / "web" / "dist" / "index.html").is_file():
        print("web/dist is missing: run `npm ci && npm run build` in web/ first", file=sys.stderr)
        return 1
    from PyInstaller.__main__ import run

    run(pyinstaller_args())
    return 0


if __name__ == "__main__":
    sys.exit(main())
