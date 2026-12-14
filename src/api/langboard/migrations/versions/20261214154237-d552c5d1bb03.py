"""platform operator groups

Revision ID: d552c5d1bb03
Revises: 9c9ec6273d25
Create Date: 2026-12-14 15:42:37.903002

"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from langboard_shared.core.db.ColumnTypes import SnowflakeIDType

# revision identifiers, used by Alembic.
revision: str = 'd552c5d1bb03'
down_revision: Union[str, None] = '9c9ec6273d25'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table('directory_group_edge',
    sa.Column('id', SnowflakeIDType, autoincrement=False, nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('parent_id', SnowflakeIDType, nullable=False),
    sa.Column('child_id', SnowflakeIDType, nullable=False),
    sa.ForeignKeyConstraint(['child_id'], ['scim_group.id'], name=op.f('fk_directory_group_edge_child_id_scim_group'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['parent_id'], ['scim_group.id'], name=op.f('fk_directory_group_edge_parent_id_scim_group'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_directory_group_edge')),
    sa.UniqueConstraint('parent_id', 'child_id', name='uq_directory_group_edge_edge')
    )
    op.create_index(op.f('ix_directory_group_edge_child_id'), 'directory_group_edge', ['child_id'], unique=False)
    op.add_column("employee_membership_policy", sa.Column("email_domains", sa.JSON(), nullable=False, server_default="[]"))
    op.add_column("employee_membership_policy", sa.Column("revision", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("user_identity_link", sa.Column("email_verified", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    with op.batch_alter_table("user_identity_link") as batch:
        batch.drop_column("email_verified")
    with op.batch_alter_table("employee_membership_policy") as batch:
        batch.drop_column("revision")
        batch.drop_column("email_domains")
    op.drop_table("directory_group_edge")
