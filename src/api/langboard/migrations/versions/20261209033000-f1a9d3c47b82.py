"""Allow multiple built-in card relationship presets per machine_semantic."""

import sqlalchemy as sa
from alembic import op


revision: str = "f1a9d3c47b82"
down_revision: str = "e4b8c2a19f03"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_index("uq_global_relationship_system_semantic", table_name="global_card_relationship_type")
    op.create_index(
        "uq_global_relationship_system_pair",
        "global_card_relationship_type",
        ["machine_semantic", "parent_name", "child_name"],
        unique=True,
        postgresql_where=sa.text("is_system_default = true"),
        sqlite_where=sa.text("is_system_default = 1"),
    )


def downgrade() -> None:
    op.drop_index("uq_global_relationship_system_pair", table_name="global_card_relationship_type")
    op.create_index(
        "uq_global_relationship_system_semantic",
        "global_card_relationship_type",
        ["machine_semantic"],
        unique=True,
        postgresql_where=sa.text("is_system_default = true AND machine_semantic IS NOT NULL"),
        sqlite_where=sa.text("is_system_default = 1 AND machine_semantic IS NOT NULL"),
    )
