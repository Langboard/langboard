"""Add contact, bio, and working_hours columns to user_profile."""

import sqlalchemy as sa
from alembic import op


revision: str = "e4b8c2a19f03"
down_revision: str = "9c7a2f1e4b61"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("user_profile", sa.Column("contact", sa.String(), nullable=True))
    op.add_column("user_profile", sa.Column("bio", sa.String(), nullable=True))
    op.add_column("user_profile", sa.Column("working_hours", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("user_profile", "working_hours")
    op.drop_column("user_profile", "bio")
    op.drop_column("user_profile", "contact")
