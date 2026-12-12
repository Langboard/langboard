"""Widen mail_delivery_attempt.recipient_masked to 255 characters."""

import sqlalchemy as sa
from alembic import op


revision: str = "b8e4f2c1a905"
down_revision: str = "f1a9d3c47b82"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("mail_delivery_attempt") as batch_op:
        batch_op.alter_column(
            "recipient_masked",
            existing_type=sa.String(length=16),
            type_=sa.String(length=255),
            existing_nullable=False,
        )


def downgrade() -> None:
    with op.batch_alter_table("mail_delivery_attempt") as batch_op:
        batch_op.alter_column(
            "recipient_masked",
            existing_type=sa.String(length=255),
            type_=sa.String(length=16),
            existing_nullable=False,
        )
