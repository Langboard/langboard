"""card reactions

Revision ID: 686706863da8
Revises: d552c5d1bb03
Create Date: 2026-12-14 16:19:21.002902

"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from langboard_shared.core.db.ColumnTypes import SnowflakeIDType

# revision identifiers, used by Alembic.
revision: str = '686706863da8'
down_revision: Union[str, None] = 'd552c5d1bb03'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table('card_reaction',
    sa.Column('id', SnowflakeIDType, autoincrement=False, nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('user_id', SnowflakeIDType, nullable=False),
    sa.Column('bot_id', SnowflakeIDType, nullable=True),
    sa.Column('reaction_type', sa.String(), nullable=False),
    sa.Column('card_id', SnowflakeIDType, nullable=False),
    sa.ForeignKeyConstraint(['bot_id'], ['bot.id'], name=op.f('fk_card_reaction_bot_id_bot'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['card_id'], ['card.id'], name=op.f('fk_card_reaction_card_id_card'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['user.id'], name=op.f('fk_card_reaction_user_id_user'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_card_reaction')),
    sa.UniqueConstraint('user_id', 'reaction_type', 'card_id', name='uq_card_reaction_card_user_type')
    )
    op.create_index(op.f('ix_card_reaction_card_id'), 'card_reaction', ['card_id'], unique=False)


def downgrade() -> None:
    op.drop_table("card_reaction")
