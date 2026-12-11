"""Allow 'revealed' action in secret_reference_audit check constraint.

Revision ID: d4e8a7f1b302
Revises: c9f3a1b7d204
Create Date: 2026-12-11 06:26:00.000000
"""

from alembic import op
import sqlalchemy as sa

revision = "d4e8a7f1b302"
down_revision = "c9f3a1b7d204"
branch_labels = None
depends_on = None


def _replace(actions: str) -> None:
    with op.batch_alter_table("secret_reference_audit") as batch:
        batch.drop_constraint(sa.schema.conv("ck_secret_reference_audit_action"), type_="check")
        batch.create_check_constraint(sa.schema.conv("ck_secret_reference_audit_action"), f"action IN ({actions})")


def upgrade() -> None:
    _replace("'created','resolved','renamed','moved','revoked','rotated','bound','migrated','copied','revealed'")


def downgrade() -> None:
    _replace("'created','resolved','renamed','moved','revoked','rotated','bound','migrated','copied'")
