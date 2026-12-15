from ...core.db import ApiField, SnowflakeIDField
from ...core.types import SnowflakeID
from ..constants.DomainEventType import DomainEventType
from .bases import BaseBotScopeModel
from .Project import Project
from .ProjectColumnBotScope import ProjectColumnBotScope


class ProjectBotScope(BaseBotScopeModel, table=True):
    project_id: SnowflakeID = SnowflakeIDField(
        foreign_key=Project, nullable=False, index=True, api_field=ApiField(name="project_uid")
    )

    @staticmethod
    def get_available_conditions() -> set[DomainEventType]:
        return {
            DomainEventType.ProjectUpdated,
            DomainEventType.ProjectDeleted,
            DomainEventType.ProjectLabelCreated,
            DomainEventType.ProjectLabelUpdated,
            DomainEventType.ProjectLabelDeleted,
            DomainEventType.ProjectWikiCreated,
            DomainEventType.ProjectWikiUpdated,
            DomainEventType.ProjectWikiPublicityChanged,
            DomainEventType.ProjectWikiDeleted,
            DomainEventType.ProjectColumnCreated,
            *ProjectColumnBotScope.get_available_conditions(),
        }

    @staticmethod
    def get_scope_column_name() -> str:
        return "project_id"
