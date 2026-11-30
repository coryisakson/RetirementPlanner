"""Alembic environment.

Programmatic use (`planner_api.db.migrate.upgrade`) passes an open connection in
`config.attributes["connection"]`. From the CLI (`alembic upgrade head` with the repo's
alembic.ini) the database is `$DATA_DIR/planner.db`.
"""

from __future__ import annotations

from alembic import context
from sqlalchemy.engine import Connection

from planner_api.db.engine import database_path, make_engine
from planner_api.db.models import Base

target_metadata = Base.metadata


def _run(connection: Connection) -> None:
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        render_as_batch=True,  # SQLite cannot ALTER most things; batch mode copies the table
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connection = context.config.attributes.get("connection")
    if connection is not None:
        _run(connection)
        return
    path = database_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    engine = make_engine(path)
    try:
        with engine.begin() as conn:
            _run(conn)
    finally:
        engine.dispose()


if context.is_offline_mode():
    raise SystemExit("offline (SQL script) migrations are not supported")
run_migrations_online()
