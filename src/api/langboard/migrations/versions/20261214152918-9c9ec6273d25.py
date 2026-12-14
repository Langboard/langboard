"""identity connections

Revision ID: 9c9ec6273d25
Revises: merge_runtime_20261214
Create Date: 2026-12-14 15:29:18.938615

"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from langboard_shared.core.db.ColumnTypes import SnowflakeIDType

# revision identifiers, used by Alembic.
revision: str = '9c9ec6273d25'
down_revision: Union[str, None] = 'merge_runtime_20261214'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table('identity_connection',
    sa.Column('id', SnowflakeIDType, autoincrement=False, nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('name', sa.String(), nullable=False),
    sa.Column('issuer', sa.String(), nullable=False),
    sa.Column('client_id', sa.String(), nullable=False),
    sa.Column('client_secret_locator', sa.String(), nullable=True),
    sa.Column('oidc_enabled', sa.Boolean(), nullable=False),
    sa.Column('scim_enabled', sa.Boolean(), nullable=False),
    sa.Column('scim_token_digest', sa.String(), nullable=True),
    sa.Column('group_external_ids', sa.JSON(), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_identity_connection')),
    sa.UniqueConstraint('issuer', name=op.f('uq_identity_connection_issuer')),
    sa.UniqueConstraint('scim_token_digest', name=op.f('uq_identity_connection_scim_token_digest'))
    )


def downgrade() -> None:
    op.drop_table("identity_connection")
