"""Bring the database schema to the latest Alembic revision (idempotent; never drops data).

Run at container start by the entrypoint (`python -m planner_api.db.migrate`) and again by the
app on startup, so `make dev` and tests get the same schema.
"""

from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine

from planner_api.db.engine import database_path, make_engine

MIGRATIONS = Path(__file__).resolve().parents[1] / "migrations"


def alembic_config() -> Config:
    cfg = Config()
    cfg.set_main_option("script_location", str(MIGRATIONS))
    return cfg


def upgrade(engine: Engine, revision: str = "head") -> None:
    cfg = alembic_config()
    with engine.begin() as conn:
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, revision)


def main() -> None:
    path = database_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    engine = make_engine(path)
    try:
        upgrade(engine)
    finally:
        engine.dispose()
    print(f"migrate: {path} is at the latest schema")


if __name__ == "__main__":
    main()
