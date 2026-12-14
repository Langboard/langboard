"""Add per-secret reveal_policy and reveal_user_ids ACL columns.

Revision ID: e7b2c4f9a103
Revises: d4e8a7f1b302
Create Date: 2026-12-11 07:10:00.000000
"""

from alembic import op
import sqlalchemy as sa

revision = "e7b2c4f9a103"
down_revision = "d4e8a7f1b302"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "secret_reference",
        sa.Column("reveal_policy", sa.String(), nullable=False, server_default="board_editors"),
    )
    op.add_column(
        "secret_reference",
        sa.Column("reveal_user_ids", sa.JSON(), nullable=False, server_default="[]"),
    )


def downgrade() -> None:
    op.drop_column("secret_reference", "reveal_user_ids")
    op.drop_column("secret_reference", "reveal_policy")
