from typing import Any, ClassVar
from sqlalchemy import JSON, TEXT, BigInteger, CheckConstraint
from ...core.db import ApiField, DateTimeField, EditorContentModel, Field, ModelColumnType, SnowflakeIDField
from ...core.types import SafeDateTime, SnowflakeID
from .BaseNotificationScheduleModel import BaseNotificationScheduleModel
from .Project import Project
from .ProjectColumn import ProjectColumn


class Card(BaseNotificationScheduleModel, table=True):
    __table_args__ = (CheckConstraint("priority IN ('P0','P1','P2','P3')", name="ck_card_priority"),)

    priority: str = Field(default="P2", nullable=False, sa_column_kwargs={"server_default": "P2"}, api_field=ApiField())
    LINKED_RESOURCE_PROJECT_WIKI: ClassVar[str] = "project_wiki"
    LINKED_RESOURCE_PROJECT_CARD: ClassVar[str] = "project_card"

    created_by_user_id: SnowflakeID | None = SnowflakeIDField(nullable=True, index=True)
    created_by_bot_id: SnowflakeID | None = SnowflakeIDField(nullable=True, index=True)
    project_id: SnowflakeID = SnowflakeIDField(
        foreign_key=Project,
        nullable=False,
        index=True,
        unique_groups=["linked_resource"],
        api_field=ApiField(name="project_uid"),
    )
    project_column_id: SnowflakeID = SnowflakeIDField(
        foreign_key=ProjectColumn, nullable=False, index=True, api_field=ApiField(name="project_column_uid")
    )
    # Authorized board/detail projections expose scope; generic payloads do not.
    # External membership never rewrites this persisted value.
    visibility: str = Field(default="INTERNAL", nullable=False, sa_column_kwargs={"server_default": "INTERNAL"})
    approver_uids: list[str] | None = Field(default=None, sa_type=JSON(none_as_null=True), nullable=True)
    owner_user_id: SnowflakeID | None = SnowflakeIDField(foreign_key="user.id", nullable=True)
    title: str = Field(nullable=False, api_field=ApiField())
    description: EditorContentModel = Field(
        default=EditorContentModel(), sa_type=ModelColumnType(EditorContentModel),
        api_field=ApiField(by_conditions={"include_body": ("both", True)}),
    )
    ai_description: str | None = Field(
        default=None, sa_type=TEXT, api_field=ApiField(by_conditions={"include_body": ("both", True)})
    )
    next_action: str | None = Field(default=None, nullable=True, sa_type=TEXT, exclude=True)
    deadline_at: SafeDateTime | None = DateTimeField(default=None, nullable=True, api_field=ApiField())
    order: int = Field(default=0, nullable=False, api_field=ApiField())
    archived_at: SafeDateTime | None = DateTimeField(default=None, nullable=True, api_field=ApiField())
    # No legacy backfill: only a committed workflow transition proves residency.
    workflow_stage_entered_key: str | None = Field(default=None, nullable=True)
    workflow_stage_entered_at: SafeDateTime | None = DateTimeField(default=None, nullable=True)
    source_type: str | None = Field(
        default=None,
        nullable=True,
        unique_groups=["linked_resource"],
        api_field=ApiField(),
    )
    source_uid: str | None = Field(
        default=None,
        nullable=True,
        unique_groups=["linked_resource"],
        api_field=ApiField(),
    )

    @property
    def is_linked_resource(self) -> bool:
        return self.source_type is not None and self.source_uid is not None

    # Counts are complete only for receipts strictly newer than this legacy boundary.
    change_count_since_seq: int = Field(default=0, nullable=False, sa_type=BigInteger, sa_column_kwargs={"server_default": "0"})

    last_change_seq: int = Field(default=0, nullable=False, sa_column_kwargs={"server_default": "0"}, api_field=ApiField())
    last_change_target_type: str = Field(
        default="none", nullable=False, sa_column_kwargs={"server_default": "none"}, api_field=ApiField()
    )
    last_change_target_id: SnowflakeID | None = SnowflakeIDField(
        nullable=True, api_field=ApiField(name="last_change_target_uid")
    )
    last_change_at: SafeDateTime | None = DateTimeField(default=None, nullable=True, api_field=ApiField())

    def board_api_response(
        self,
        count_comment: int,
        member_uids: list[str],
        relationships: list[dict[str, Any]],
        labels: list[dict[str, Any]],
        creator: dict[str, Any] | None = None,
        completed: bool = False,
        is_check_card: bool = False,
        *, include_body: bool = True,
    ) -> dict[str, Any]:
        return {
            **self.api_response(include_body=include_body),
            "visibility": self.visibility,
            "count_comment": count_comment,
            "member_uids": member_uids,
            "relationships": relationships,
            "labels": labels,
            "creator": creator,
            "has_description": bool(self.description.content.strip()),
            "completed": completed,
            "is_check_card": is_check_card,
        }

    @classmethod
    def api_schema(cls, schema: dict | None = None, *, include_body: bool = True, **kwargs) -> dict[str, Any]:
        return super().api_schema(schema, include_body=include_body, **kwargs)

    def api_response(self, *, include_body: bool = True, **kwargs) -> dict[str, Any]:
        return super().api_response(include_body=include_body, **kwargs)

    def notification_data(self) -> dict[str, Any]:
        return {
            "uid": self.get_uid(),
            "title": self.title,
        }

    @classmethod
    def get_notification_schedule_rule_fields(cls) -> list[dict[str, Any]]:
        return [
            {"key": "deadline_at", "operators": [cls.OPERATOR_WITHIN_NEXT_DAYS, cls.OPERATOR_OVERDUE]},
            {"key": "created_at", "operators": [cls.OPERATOR_OLDER_THAN_DAYS]},
            {"key": "archived_at", "operators": [cls.OPERATOR_IS_EMPTY, cls.OPERATOR_IS_NOT_EMPTY]},
        ]

    @classmethod
    def get_notification_schedule_rule_recipients(cls) -> list[str]:
        return [cls.RECIPIENT_CARD_ASSIGNEES, cls.RECIPIENT_PROJECT_OWNER, cls.RECIPIENT_PROJECT_MEMBERS]

    def get_notification_schedule_rule_message_vars(
        self,
        field: str | None,
        operator: str | None,
        now: SafeDateTime,
    ) -> dict[str, Any] | None:
        if self.is_linked_resource:
            return None
        if field != "deadline_at" or operator not in [self.OPERATOR_WITHIN_NEXT_DAYS, self.OPERATOR_OVERDUE]:
            return super().get_notification_schedule_rule_message_vars(field, operator, now)
        if not self.deadline_at:
            return None

        return {
            "deadline_at": self.deadline_at.isoformat(),
        }

    def _get_repr_keys(self) -> list[str | tuple[str, str]]:
        return ["project_id", "project_column_id", "title", "deadline_at", "order", "archived_at", "last_change_seq"]
