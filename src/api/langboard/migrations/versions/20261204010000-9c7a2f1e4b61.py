"""Store encrypted application key material in Postgres."""

import sqlalchemy as sa
from alembic import op


revision = "9c7a2f1e4b61"
down_revision = "7a3c9e1f4b20"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "key_material",
        sa.Column("key_id", sa.String(256), primary_key=True),
        sa.Column("ciphertext", sa.Text(), nullable=False),
        sa.Column("ciphertext_sha256", sa.String(64), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )


def downgrade():
    op.drop_table("key_material")
