"""Add the board App submission scope."""

import sqlalchemy as sa
from alembic import op


revision = "faac09f27288"
down_revision = "4f62a31d9c87"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "board_app_binding",
        sa.Column("submission_scope", sa.String(), server_default="members", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("board_app_binding", "submission_scope")
