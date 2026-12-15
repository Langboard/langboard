from ...core.db import ApiField, SnowflakeIDField
from ...core.types import SnowflakeID
from ..constants.DomainEventType import DomainEventType
from .bases import BaseBotScopeModel
from .CardBotScope import CardBotScope
from .ProjectColumn import ProjectColumn


class ProjectColumnBotScope(BaseBotScopeModel, table=True):
    project_column_id: SnowflakeID = SnowflakeIDField(
        foreign_key=ProjectColumn, nullable=False, index=True, api_field=ApiField(name="project_column_uid")
    )

    @staticmethod
    def get_available_conditions() -> set[DomainEventType]:
        return {
            DomainEventType.ProjectColumnNameChanged,
            DomainEventType.ProjectColumnDeleted,
            DomainEventType.CardCreated,
            *CardBotScope.get_available_conditions(),
        }

    @staticmethod
    def get_scope_column_name() -> str:
        return "project_column_id"
