"""Database location and connection setup.

The database is one SQLite file, `$DATA_DIR/planner.db` (default `/data`, the container volume).
Every connection turns on foreign keys and WAL, and every transaction starts with
`BEGIN IMMEDIATE`, so writers are serialised by SQLite itself: two saves at once cannot read the
same "last version number" (single-user app, so the lost read concurrency does not matter).
"""

from __future__ import annotations

import os
import sqlite3
from pathlib import Path
from typing import Any

from sqlalchemy import Engine, create_engine, event

DEFAULT_DATA_DIR = "/data"
DB_FILENAME = "planner.db"


def data_dir() -> Path:
    return Path(os.environ.get("DATA_DIR", DEFAULT_DATA_DIR))


def database_path(directory: Path | None = None) -> Path:
    return (directory or data_dir()) / DB_FILENAME


def make_engine(db_path: Path | None = None) -> Engine:
    """Engine for the SQLite file; opens nothing yet (the directory must exist by first use)."""
    path = db_path or database_path()
    engine = create_engine(
        f"sqlite:///{path}",
        # Wait for a competing writer instead of failing at once with "database is locked".
        connect_args={"timeout": 30, "check_same_thread": False},
    )

    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_conn: sqlite3.Connection, _record: Any) -> None:
        # Take transaction control away from the sqlite3 module so BEGIN below is ours.
        dbapi_conn.isolation_level = None
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.close()

    @event.listens_for(engine, "begin")
    def _on_begin(conn: Any) -> None:
        conn.exec_driver_sql("BEGIN IMMEDIATE")

    return engine
