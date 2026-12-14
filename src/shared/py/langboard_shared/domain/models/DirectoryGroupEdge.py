from typing import Any
from ...core.db import BaseDbModel, SnowflakeIDField
from ...core.types import SnowflakeID
from .ScimGroup import ScimGroup


class DirectoryGroupEdge(BaseDbModel, table=True):
    parent_id: SnowflakeID = SnowflakeIDField(foreign_key=ScimGroup, nullable=False, unique_groups=("edge",))
    child_id: SnowflakeID = SnowflakeIDField(foreign_key=ScimGroup, nullable=False, index=True, unique_groups=("edge",))

    def notification_data(self) -> dict[str, Any]:
        return {}

    def _get_repr_keys(self):
        return ["parent_id", "child_id"]
