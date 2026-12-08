"""Add board archive and trash lifecycle columns to project."""

import sqlalchemy as sa
from alembic import op


revision: str = "7a3c9e1f4b20"
down_revision: str = "ea78603573e6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("project", sa.Column("archived_at", sa.DateTime(), nullable=True))
    op.add_column("project", sa.Column("archived_by_user_id", sa.BigInteger(), nullable=True))
    op.add_column("project", sa.Column("trashed_at", sa.DateTime(), nullable=True))
    op.add_column("project", sa.Column("trashed_by_user_id", sa.BigInteger(), nullable=True))
    op.create_index("ix_project_archived_at", "project", ["archived_at"], unique=False)
    op.create_index("ix_project_trashed_at", "project", ["trashed_at"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_project_trashed_at", table_name="project")
    op.drop_index("ix_project_archived_at", table_name="project")
    op.drop_column("project", "trashed_by_user_id")
    op.drop_column("project", "trashed_at")
    op.drop_column("project", "archived_by_user_id")
    op.drop_column("project", "archived_at")
