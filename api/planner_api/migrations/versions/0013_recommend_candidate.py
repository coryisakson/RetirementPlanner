"""Saved recommendation candidate metrics: `recommend_candidate` (lets a stopped search resume).

Revision ID: 0013
Revises: 0012
Create Date: 2027-01-01
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "recommend_candidate",
        sa.Column("scenario_hash", sa.String(length=64), nullable=False),
        sa.Column("paths_hash", sa.String(length=64), nullable=False),
        sa.Column("engine_version", sa.String(length=50), nullable=False),
        sa.Column("rules_hash", sa.String(length=64), nullable=False),
        sa.Column("metrics_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint(
            "scenario_hash",
            "paths_hash",
            "engine_version",
            "rules_hash",
            name=op.f("pk_recommend_candidate"),
        ),
    )
    op.create_index(
        op.f("ix_recommend_candidate_created_at"), "recommend_candidate", ["created_at"]
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_recommend_candidate_created_at"), table_name="recommend_candidate")
    op.drop_table("recommend_candidate")
