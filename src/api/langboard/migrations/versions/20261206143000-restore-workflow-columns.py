"""Restore legacy workflow columns required by the current native API model."""

import sqlalchemy as sa
from alembic import op


revision = "restore_workflow_20261206"
down_revision = "merge_pg_vault_20261206"
branch_labels = None
depends_on = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    columns = {column["name"] for column in inspector.get_columns("workflow_stage_definition")}
    additions = (
        ("entry_effects", sa.JSON(), "'[]'"),
        ("entry_bots", sa.JSON(), "'[]'"),
        ("policy_bots", sa.JSON(), "'[]'"),
        ("continuous_effects", sa.JSON(), "'{}'"),
    )
    for name, column_type, default in additions:
        if name not in columns:
            op.add_column(
                "workflow_stage_definition",
                sa.Column(name, column_type, nullable=False, server_default=sa.text(default)),
            )


def downgrade():
    inspector = sa.inspect(op.get_bind())
    columns = {column["name"] for column in inspector.get_columns("workflow_stage_definition")}
    for name in ("continuous_effects", "policy_bots", "entry_bots", "entry_effects"):
        if name in columns:
            op.drop_column("workflow_stage_definition", name)
