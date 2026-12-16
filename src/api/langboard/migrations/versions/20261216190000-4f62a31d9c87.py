"""Install the existing card work lease model on migrated databases."""

import sqlalchemy as sa
from alembic import op


revision = "4f62a31d9c87"
down_revision = "b9a0763cfb83"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Some installations bootstrap the model schema before running migrations.
    if not sa.inspect(op.get_bind()).has_table("card_work_lease"):
        op.create_table(
            "card_work_lease",
            sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("project_id", sa.BigInteger(), nullable=False),
            sa.Column("card_id", sa.BigInteger(), nullable=False),
            sa.Column("slot_index", sa.Integer(), nullable=False),
            sa.Column("glyph_id", sa.String(32), nullable=False),
            sa.Column("holder_name", sa.String(120), nullable=False),
            sa.Column("holder_user_id", sa.BigInteger()),
            sa.Column("lease_token_hash", sa.String(64), nullable=False),
            sa.Column("generation", sa.Integer(), nullable=False),
            sa.Column("state", sa.String(32), nullable=False),
            sa.Column("outcome", sa.String(32)),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("released_at", sa.DateTime(timezone=True)),
        )
        for key in ("project_id", "card_id"):
            op.create_index(f"ix_card_work_lease_{key}", "card_work_lease", [key])


def downgrade() -> None:
    # The preceding version already reads this table. Preserve active leases and history.
    pass
