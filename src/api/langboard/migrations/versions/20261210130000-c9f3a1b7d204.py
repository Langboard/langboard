"""Add user_column_notification_preference table for column-level card notifications.

Revision ID: c9f3a1b7d204
Revises: b8e4f2c1a905
Create Date: 2026-12-10 13:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from langboard_shared.core.db import SnowflakeIDType


# revision identifiers, used by Alembic.
revision: str = "c9f3a1b7d204"
down_revision: str | Sequence[str] | None = "b8e4f2c1a905"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "user_column_notification_preference",
        sa.Column("id", SnowflakeIDType, primary_key=True, autoincrement=False, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", SnowflakeIDType, sa.ForeignKey("user.id"), nullable=False),
        sa.Column("project_column_id", SnowflakeIDType, sa.ForeignKey("project_column.id"), nullable=False),
        sa.Column("mode", sa.String(length=32), nullable=False, server_default="off"),
        sa.UniqueConstraint(
            "user_id",
            "project_column_id",
            name="uq_user_column_notification_preference_subscription",
        ),
        sa.CheckConstraint(
            "mode IN ('off','card_created','card_created_and_arrived')",
            name="ck_column_notification_mode",
        ),
    )
    op.create_index(
        "ix_user_column_notification_preference_project_column_id",
        "user_column_notification_preference",
        ["project_column_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_user_column_notification_preference_project_column_id",
        table_name="user_column_notification_preference",
    )
    op.drop_table("user_column_notification_preference")
