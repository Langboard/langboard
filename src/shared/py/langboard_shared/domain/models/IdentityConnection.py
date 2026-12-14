from sqlalchemy import JSON
from ...core.db import BaseDbModel, Field


class IdentityConnection(BaseDbModel, table=True):
    name: str = Field(nullable=False)
    issuer: str = Field(nullable=False, unique=True)
    client_id: str = Field(default="", nullable=False)
    client_secret_locator: str | None = Field(default=None)
    oidc_enabled: bool = Field(default=False, nullable=False)
    scim_enabled: bool = Field(default=False, nullable=False)
    scim_token_digest: str | None = Field(default=None, unique=True)
    group_external_ids: list[str] = Field(default_factory=list, nullable=False, sa_type=JSON)
    version: int = Field(default=1, nullable=False)

    def notification_data(self) -> dict:
        return {}

    def _get_repr_keys(self):
        return ["name", "issuer"]
