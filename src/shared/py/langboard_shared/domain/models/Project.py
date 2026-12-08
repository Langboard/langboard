from datetime import timedelta
from typing import Annotated, Any, Literal
from pydantic import BaseModel, StringConstraints
from sqlalchemy import TEXT
from ...core.db import ApiField, Field, ModelColumnType, SnowflakeIDField
from ...core.storage import FileModel
from ...core.types import SafeDateTime, SnowflakeID
from .BaseNotificationScheduleModel import BaseNotificationScheduleModel
from .Organization import Organization
from .User import User


BOARD_TRASH_RETENTION_DAYS = 30


class ProjectIdentity(BaseModel):
    style: Literal["auto", "logo", "icon", "abbreviation"] = "auto"
    color: Literal["plum", "mauve", "denim", "sage", "clay", "slate"] | None = None
    icon: Literal["folder-kanban", "briefcase", "code", "globe", "layers"] | None = None
    abbreviation: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4)] | None = None


class Project(BaseNotificationScheduleModel, table=True):
    identity: ProjectIdentity | None = Field(
        default=None, sa_type=ModelColumnType(ProjectIdentity), api_field=ApiField()
    )
    owner_id: SnowflakeID = SnowflakeIDField(
        foreign_key=User, nullable=False, index=True, api_field=ApiField(name="owner_uid")
    )
    organization_id: SnowflakeID | None = SnowflakeIDField(
        foreign_key=Organization.expr("id"), nullable=True, index=True, api_field=ApiField(name="organization_uid")
    )
    avatar: FileModel | None = Field(
        default=None, sa_type=ModelColumnType(FileModel), api_field=ApiField(field_base_model="path")
    )
    previous_avatar: FileModel | None = Field(default=None, sa_type=ModelColumnType(FileModel))
    avatar_revision: int = Field(
        default=0, nullable=False, sa_column_kwargs={"server_default": "0"}, api_field=ApiField()
    )
    title: str = Field(nullable=False, api_field=ApiField())
    description: str | None = Field(default=None, sa_type=TEXT, api_field=ApiField())
    ai_description: str | None = Field(default=None, sa_type=TEXT, api_field=ApiField())
    project_type: str = Field(default="Other", nullable=False, api_field=ApiField())
    archive_visible_days: int = Field(default=3, nullable=False, api_field=ApiField())
    dock_revision: int = Field(
        default=0,
        nullable=False,
        sa_column_kwargs={"server_default": "0"},
        api_field=ApiField(),
    )
    archived_at: SafeDateTime | None = Field(default=None, nullable=True, index=True, api_field=ApiField())
    archived_by_user_id: SnowflakeID | None = SnowflakeIDField(
        foreign_key=User, nullable=True, api_field=ApiField(name="archived_by_user_uid")
    )
    trashed_at: SafeDateTime | None = Field(default=None, nullable=True, index=True, api_field=ApiField())
    trashed_by_user_id: SnowflakeID | None = SnowflakeIDField(
        foreign_key=User, nullable=True, api_field=ApiField(name="trashed_by_user_uid")
    )

    @property
    def lifecycle_state(self) -> Literal["active", "archived", "trashed"]:
        if self.trashed_at is not None:
            return "trashed"
        if self.archived_at is not None:
            return "archived"
        return "active"

    @property
    def is_writable(self) -> bool:
        return self.archived_at is None and self.trashed_at is None

    @property
    def purge_after_at(self) -> SafeDateTime | None:
        if self.trashed_at is None:
            return None
        return self.trashed_at + timedelta(days=BOARD_TRASH_RETENTION_DAYS)

    def notification_data(self) -> dict[str, Any]:
        return {
            "uid": self.get_uid(),
            "title": self.title,
        }

    @classmethod
    def get_notification_schedule_rule_fields(cls) -> list[dict[str, Any]]:
        return [
            {"key": "created_at", "operators": [cls.OPERATOR_OLDER_THAN_DAYS]},
            {"key": "updated_at", "operators": [cls.OPERATOR_OLDER_THAN_DAYS]},
        ]

    @classmethod
    def get_notification_schedule_rule_recipients(cls) -> list[str]:
        return [cls.RECIPIENT_PROJECT_OWNER, cls.RECIPIENT_PROJECT_MEMBERS]

    def _get_repr_keys(self) -> list[str | tuple[str, str]]:
        return ["owner_id", "organization_id", "title", "project_type", "archive_visible_days"]
