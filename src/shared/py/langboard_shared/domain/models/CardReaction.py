from ...core.db import SnowflakeIDField
from ...core.types import SnowflakeID
from .bases import BaseReactionModel
from .Card import Card
from .User import User
from ...core.db import Field


class CardReaction(BaseReactionModel, table=True):
    card_id: SnowflakeID = SnowflakeIDField(foreign_key=Card, nullable=False, index=True, unique_groups=("card_user_type",))
    user_id: SnowflakeID = SnowflakeIDField(foreign_key=User, nullable=False, unique_groups=("card_user_type",))

    reaction_type: str = Field(nullable=False, unique_groups=("card_user_type",))

    @staticmethod
    def get_target_column_name() -> str:
        return "card_id"
