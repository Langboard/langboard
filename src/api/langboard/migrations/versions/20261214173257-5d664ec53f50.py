"""Card approvers and immutable approval timeline entries."""

import sqlalchemy as sa
from alembic import op


revision = "5d664ec53f50"
down_revision = "686706863da8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("card", sa.Column("approver_uids", sa.JSON(none_as_null=True), nullable=True))
    op.add_column("card_comment", sa.Column("approval_round_id", sa.String(36), nullable=True))


def downgrade() -> None:
    op.drop_column("card_comment", "approval_round_id")
    op.drop_column("card", "approver_uids")
