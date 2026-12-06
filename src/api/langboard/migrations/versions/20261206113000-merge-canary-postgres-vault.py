"""Merge the canary integration and PostgreSQL vault migration heads."""

from alembic import op

revision = "merge_canary_postgres_vault_20261206"
down_revision = ("canary_integration_20260917", "postgres_vault_20261206", "6ee7b62c61e6")
branch_labels = None
depends_on = None


def upgrade():
    pass


def downgrade():
    pass
