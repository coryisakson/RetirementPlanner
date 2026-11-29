import ast
from pathlib import Path

import planner_engine

ENGINE_DIR = Path(planner_engine.__file__).parent
FORBIDDEN = {
    "fastapi",
    "starlette",
    "sqlalchemy",
    "alembic",
    "requests",
    "httpx",
    "socket",
    "urllib",
}


def test_engine_version_is_semver_like() -> None:
    parts = planner_engine.engine_version().split(".")
    assert len(parts) == 3
    assert all(p.isdigit() for p in parts)


def test_engine_has_no_io_or_web_imports() -> None:
    for src in ENGINE_DIR.rglob("*.py"):
        for node in ast.walk(ast.parse(src.read_text())):
            if isinstance(node, ast.Import):
                names = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom):
                names = [node.module or ""]
            else:
                continue
            for name in names:
                assert name.split(".")[0] not in FORBIDDEN, f"{src}: imports {name}"
