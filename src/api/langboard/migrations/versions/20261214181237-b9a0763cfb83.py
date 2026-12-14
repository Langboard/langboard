"""Add board column approval policies."""

import sqlalchemy as sa
from alembic import op


revision = "b9a0763cfb83"
down_revision = "5d664ec53f50"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("project_column", sa.Column("approval_policy", sa.JSON(none_as_null=True), nullable=True))


def downgrade() -> None:
    op.drop_column("project_column", "approval_policy")
