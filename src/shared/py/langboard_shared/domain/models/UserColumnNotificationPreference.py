"""Personal column notification preferences for card creation and arrival."""

from typing import Literal
from ...core.db import BaseDbModel, Field, SnowflakeIDField
from ...core.types import SnowflakeID
from .ProjectColumn import ProjectColumn
from .User import User


ColumnActivityMode = Literal["off", "card_created", "card_created_and_arrived"]


class UserColumnNotificationPreference(BaseDbModel, table=True):
    user_id: SnowflakeID = SnowflakeIDField(foreign_key=User, nullable=False, unique_groups=("subscription",))
    project_column_id: SnowflakeID = SnowflakeIDField(
        foreign_key=ProjectColumn, nullable=False, index=True, unique_groups=("subscription",)
    )
    mode: str = Field(default="off", nullable=False)

    def notification_data(self) -> dict:
        return {}

    def _get_repr_keys(self):
        return ["user_id", "project_column_id", "mode"]
