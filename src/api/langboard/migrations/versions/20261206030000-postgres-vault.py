"""Add encrypted PostgreSQL key storage for the native postgres provider."""

import sqlalchemy as sa
from alembic import op

revision = "postgres_vault_20261206"
down_revision = "a28196e32054"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "langboard_vault_secret",
        sa.Column("key_id", sa.String(length=256), primary_key=True),
        sa.Column("encrypted_material", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade():
    op.drop_table("langboard_vault_secret")
