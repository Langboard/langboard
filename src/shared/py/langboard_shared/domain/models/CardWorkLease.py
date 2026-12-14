"""Short-lived AI agent work slot lease with fencing generation and subtle non-overlapping glyph."""

from typing import Any
from ...core.db import BaseDbModel, DateTimeField, Field, SnowflakeIDField
from ...core.types import SafeDateTime


class CardWorkLease(BaseDbModel, table=True):
    __tablename__ = "card_work_lease"

    project_id: int = SnowflakeIDField(nullable=False, index=True)
    card_id: int = SnowflakeIDField(nullable=False, index=True)
    slot_index: int = Field(nullable=False)
    glyph_id: str = Field(nullable=False, max_length=32)
    holder_name: str = Field(nullable=False, max_length=120)
    holder_user_id: int | None = SnowflakeIDField(nullable=True)
    lease_token_hash: str = Field(nullable=False, max_length=64)
    generation: int = Field(default=0, nullable=False)
    state: str = Field(default="active", nullable=False, max_length=32)
    outcome: str | None = Field(default=None, nullable=True, max_length=32)
    expires_at: SafeDateTime = DateTimeField(default=SafeDateTime.now, nullable=False)
    released_at: SafeDateTime | None = DateTimeField(default=None, nullable=True)

    def notification_data(self) -> dict[str, Any]:
        return {}

    def _get_repr_keys(self):
        return ["project_id", "card_id", "slot_index", "holder_name", "state"]
