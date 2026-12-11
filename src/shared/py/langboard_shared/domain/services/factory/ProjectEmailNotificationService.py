from dataclasses import dataclass
from datetime import timedelta
from email.message import EmailMessage
from html import escape
from typing import Any, cast
from urllib.parse import urlparse
from pydantic import EmailStr, TypeAdapter, ValidationError
from ....core.domain import BaseDomainService
from ....core.types import SafeDateTime, SnowflakeID
from ....core.types.ParamTypes import TProjectParam
from ....core.utils.String import concat
from ....Env import UI_QUERY_NAMES, Env
from ....helpers import InfraHelper
from ....tasks.activities import ProjectActivityTask
from ...models import Bot, Card, Project, ProjectActivity, ProjectActivityEmailDelivery, ProjectColumn, ProjectWikiActivity, User
from ...models.NotificationEmailDelivery import NotificationEmailDeliveryStatus
from ...models.ProjectActivity import ProjectActivityType
from ...models.ProjectEmailNotificationPolicy import (
    ProjectEmailNotificationCategory,
    ProjectEmailNotificationPolicy,
)
from ...models.ProjectWikiActivity import ProjectWikiActivityType
from ..EmailDigestHelper import DigestEmailItem, localize_activity_label
from .EmailService import EmailService


_ACTIVITY_CATEGORY: dict[str, ProjectEmailNotificationCategory] = {
    **{
        activity_type.value: ProjectEmailNotificationCategory.Board
        for activity_type in (
            ProjectActivityType.ProjectCreated,
            ProjectActivityType.ProjectUpdated,
            ProjectActivityType.ProjectAssignedUsersUpdated,
            ProjectActivityType.ProjectInvitedUserAccepted,
            ProjectActivityType.ProjectDeleted,
            ProjectActivityType.ProjectColumnCreated,
            ProjectActivityType.ProjectColumnNameChanged,
            ProjectActivityType.ProjectColumnDeleted,
            ProjectActivityType.ProjectLabelCreated,
            ProjectActivityType.ProjectLabelUpdated,
            ProjectActivityType.ProjectLabelDeleted,
        )
    },
    **{
        activity_type.value: ProjectEmailNotificationCategory.Cards
        for activity_type in (
            ProjectActivityType.CardCreated,
            ProjectActivityType.CardUpdated,
            ProjectActivityType.CardMoved,
            ProjectActivityType.CardAssignedUsersUpdated,
            ProjectActivityType.CardLabelsUpdated,
            ProjectActivityType.CardDeleted,
            ProjectActivityType.CardRelationshipsUpdated,
        )
    },
    **{
        activity_type.value: ProjectEmailNotificationCategory.Comments
        for activity_type in (
            ProjectActivityType.CardCommentAdded,
            ProjectActivityType.CardCommentUpdated,
            ProjectActivityType.CardCommentDeleted,
            ProjectActivityType.CardCommentReacted,
            ProjectActivityType.CardCommentUnreacted,
        )
    },
    **{
        activity_type.value: ProjectEmailNotificationCategory.Attachments
        for activity_type in (
            ProjectActivityType.CardAttachmentUploaded,
            ProjectActivityType.CardAttachmentNameChanged,
            ProjectActivityType.CardAttachmentDeleted,
        )
    },
    **{
        activity_type.value: ProjectEmailNotificationCategory.Checklists
        for activity_type in ProjectActivityType
        if activity_type.value.startswith("card_checklist_") or activity_type.value.startswith("card_checkitem_")
    },
    **{activity_type.value: ProjectEmailNotificationCategory.Wiki for activity_type in ProjectWikiActivityType},
}


@dataclass(frozen=True)
class ProjectEmailDeliveryRecipient:
    """One policy-authorized delivery target resolved at execution time."""

    email: str
    language: str


_EMAIL_ADAPTER = TypeAdapter(EmailStr)


class ProjectEmailNotificationService(BaseDomainService):
    DEFAULT_CATEGORIES = [
        ProjectEmailNotificationCategory.Cards,
        ProjectEmailNotificationCategory.Comments,
    ]

    def count_deliveries_for_review(self) -> int:
        return self.repo.project_activity_email_delivery.count_for_review()

    def get_deliveries_for_review(self, limit: int = 20) -> list[ProjectActivityEmailDelivery]:
        if limit < 1 or limit > 100:
            raise ValueError("Review limit must be between 1 and 100")
        return self.repo.project_activity_email_delivery.get_review_items(limit)

    def resolve_delivery_review(
        self, delivery_id: SnowflakeID, action: str, ticket: str, acknowledge_uncertain: bool = False
    ) -> bool:
        if action not in ("retry", "confirm-sent", "close"):
            raise ValueError("Invalid email review action")
        ticket = ticket.strip()
        if not ticket or len(ticket) > 120:
            raise ValueError("A review ticket of at most 120 characters is required")
        repository = self.repo.project_activity_email_delivery
        delivery = repository.get_review_item(delivery_id)
        if delivery is None or delivery.status not in (
            NotificationEmailDeliveryStatus.Failed,
            NotificationEmailDeliveryStatus.Uncertain,
        ):
            return False
        if delivery.status == NotificationEmailDeliveryStatus.Uncertain and not acknowledge_uncertain:
            raise ValueError("An uncertain SMTP outcome requires explicit acknowledgement")
        if action == "confirm-sent" and delivery.status != NotificationEmailDeliveryStatus.Uncertain:
            raise ValueError("Only an uncertain delivery can be confirmed as sent")
        target_status = {
            "retry": NotificationEmailDeliveryStatus.Pending,
            "confirm-sent": NotificationEmailDeliveryStatus.ConfirmedSent,
            "close": NotificationEmailDeliveryStatus.Closed,
        }[action]
        note = f"Operator {action} under ticket {ticket}; previous outcome: {delivery.failure_reason or 'none'}"
        return repository.resolve_review_item(delivery_id, delivery.status, target_status, note[:1000])

    def purge_terminal_deliveries(self, limit: int = 100) -> int:
        retention_days = Env.NOTIFICATION_EMAIL_OUTBOX_RETENTION_DAYS
        if retention_days < 1 or limit < 1 or limit > 100:
            raise ValueError("Email outbox retention and cleanup limit must be positive")
        return self.repo.project_activity_email_delivery.purge_terminal_before(
            SafeDateTime.now() - timedelta(days=retention_days), limit
        )

    @staticmethod
    def name() -> str:
        """Return the factory key."""

        return "project_email_notification"

    def get_api_policy(self, project: TProjectParam) -> dict[str, Any] | None:
        """Return one board policy and the current eligible member list."""

        project_model = InfraHelper.get_by_id_like(Project, project)
        if not project_model:
            return None

        policy, recipients = self.repo.project_email_notification.get_with_recipients(project_model)
        members = self.repo.project_assigned_user.get_all_by_project(project_model)
        columns = [
            column for column, _ in self.repo.project_column.get_all_by_project(project_model) if not column.is_archive
        ]
        return {
            "is_enabled": policy.is_enabled if policy else False,
            "notify_all_members": policy.notify_all_members if policy else False,
            "categories": [category.value for category in (policy.categories if policy else self.DEFAULT_CATEGORIES)],
            "card_move_target_columns": policy.card_move_target_columns if policy else [],
            "recipient_user_uids": [recipient.get_uid() for recipient in recipients],
            "external_recipient_emails": policy.external_recipient_emails if policy else [],
            "available_recipients": [
                {
                    "uid": member.get_uid(),
                    "firstname": member.firstname,
                    "lastname": member.lastname,
                    "email": member.email,
                }
                for member, _ in members
                if member.deleted_at is None and member.activated_at is not None and bool(member.email)
            ],
            "available_columns": [column.name for column in sorted(columns, key=lambda item: item.order)],
            "smtp_available": self.smtp_available(),
            "last_delivery_status": policy.last_delivery_status if policy else None,
            "last_delivery_at": policy.last_delivery_at if policy else None,
            "last_delivery_recipient_email": policy.last_delivery_recipient_email if policy else None,
            "last_delivery_error": policy.last_delivery_error if policy else None,
        }

    def update_policy(
        self,
        project: TProjectParam,
        *,
        is_enabled: bool,
        notify_all_members: bool,
        categories: list[ProjectEmailNotificationCategory],
        recipient_user_uids: list[str],
        card_move_target_columns: list[str],
        external_recipient_emails: list[str],
        actor: User | None = None,
    ) -> dict[str, Any] | None:
        """Replace one board policy after checking every recipient is a current member."""

        project_model = InfraHelper.get_by_id_like(Project, project)
        if not project_model:
            return None
        existing_policy, _ = self.repo.project_email_notification.get_with_recipients(project_model)
        if len(categories) != len(set(categories)):
            raise ValueError("Email notification categories must be unique")
        if len(recipient_user_uids) != len(set(recipient_user_uids)):
            raise ValueError("Email notification recipients must be unique")
        if len(recipient_user_uids) > 50:
            raise ValueError("Email notification recipients are limited to 50")
        normalized_external_emails = self._normalize_external_emails(external_recipient_emails)
        if len(normalized_external_emails) > 50:
            raise ValueError("External email notification recipients are limited to 50")
        normalized_columns = [column.strip() for column in card_move_target_columns if column.strip()]
        if len(normalized_columns) != len(set(normalized_columns)):
            raise ValueError("Card move target columns must be unique")
        project_columns = {
            column.name
            for column, _ in self.repo.project_column.get_all_by_project(project_model)
            if not column.is_archive
        }
        if not set(normalized_columns).issubset(project_columns):
            raise ValueError("Every card move target column must exist on the project")
        if is_enabled and (
            not categories or (not notify_all_members and not recipient_user_uids and not normalized_external_emails)
        ):
            raise ValueError("Enabled email notifications require a category and recipient")

        recipient_ids = [SnowflakeID.from_short_code(uid) for uid in recipient_user_uids]
        members = self.repo.project_assigned_user.get_all_by_project(project_model, recipient_ids)
        eligible_members = {
            member.id: member
            for member, _ in members
            if member.deleted_at is None and member.activated_at is not None and member.email
        }
        if set(recipient_ids) != set(eligible_members):
            raise ValueError("Every email notification recipient must be an active project member")

        self.repo.project_email_notification.replace(
            project_model,
            is_enabled=is_enabled,
            notify_all_members=notify_all_members,
            categories=categories,
            card_move_target_columns=normalized_columns,
            recipient_user_ids=recipient_ids,
            external_recipient_emails=normalized_external_emails,
        )
        previous_external_emails = set(existing_policy.external_recipient_emails if existing_policy else [])
        current_external_emails = set(normalized_external_emails)
        if actor and previous_external_emails != current_external_emails:
            ProjectActivityTask.project_email_notification_policy_updated(
                actor,
                project_model,
                len(current_external_emails - previous_external_emails),
                len(previous_external_emails - current_external_emails),
            )
        response = self.get_api_policy(project_model)
        if response is None:
            return None
        response.update(
            {
                "is_enabled": is_enabled,
                "notify_all_members": notify_all_members,
                "categories": [category.value for category in categories],
                "card_move_target_columns": normalized_columns,
                "recipient_user_uids": [eligible_members[user_id].get_uid() for user_id in recipient_ids],
                "external_recipient_emails": normalized_external_emails,
            }
        )
        return response

    def get_delivery_recipients(
        self,
        activity: ProjectActivity | ProjectWikiActivity,
    ) -> list[ProjectEmailDeliveryRecipient]:
        """Return deduplicated current members and explicit edge email recipients."""

        category = self.category_for_activity(activity.activity_type.value)
        if category is None:
            return []
        policy, recipients = self.repo.project_email_notification.get_with_recipients(activity.project_id)
        if not policy or not policy.is_enabled or category not in policy.categories:
            return []
        if not self._matches_card_move_target(activity, policy):
            return []

        if policy.notify_all_members:
            recipients = [
                member for member, _ in self.repo.project_assigned_user.get_all_by_project(activity.project_id)
            ]
        else:
            recipient_ids = [recipient.id for recipient in recipients]
            current_members = self.repo.project_assigned_user.get_all_by_project(activity.project_id, recipient_ids)
            current_member_ids = {member.id for member, _ in current_members}
            recipients = [recipient for recipient in recipients if recipient.id in current_member_ids]

        actor = cast(User | None, InfraHelper.get_by_id_like(User, activity.user_id)) if activity.user_id else None
        actor_email = actor.email.casefold() if actor and actor.email else None
        dedup_user_ids = self._already_notified_by_direct_subscription(activity)
        resolved: dict[str, ProjectEmailDeliveryRecipient] = {}
        for recipient in recipients:
            if (
                recipient.id == activity.user_id
                or int(recipient.id) in dedup_user_ids
                or recipient.deleted_at is not None
                or recipient.activated_at is None
                or not recipient.email
            ):
                continue
            email = recipient.email.casefold()
            if email != actor_email:
                resolved[email] = ProjectEmailDeliveryRecipient(email=email, language=recipient.preferred_lang)
        for email in policy.external_recipient_emails:
            normalized = email.casefold()
            if normalized != actor_email:
                resolved.setdefault(normalized, ProjectEmailDeliveryRecipient(email=normalized, language="en-US"))
        return list(resolved.values())

    def _already_notified_by_direct_subscription(
        self,
        activity: ProjectActivity | ProjectWikiActivity,
    ) -> set[int]:
        """Avoid duplicate project-email alerts for members already notified via card/column/workflow subscriptions."""
        if not isinstance(activity, ProjectActivity):
            return set()
        act_type = activity.activity_type.value
        if act_type not in {"card_moved", "card_created"}:
            return set()
        card_id = getattr(activity, "card_id", None)
        if not card_id:
            return set()
        from ....core.db import DbSession, SqlBuilder
        from ...models import Card, UserCardNotificationPreference, UserColumnNotificationPreference

        excluded: set[int] = set()
        with DbSession.use(readonly=False) as db:
            card = db.exec(SqlBuilder.select.table(Card).where(Card.id == card_id)).first()
            if card is None:
                return set()
            if act_type == "card_moved":
                card_rows = db.exec(
                    SqlBuilder.select.columns(UserCardNotificationPreference.user_id).where(
                        UserCardNotificationPreference.card_id == card.id,
                        UserCardNotificationPreference.mode == "comments_and_moves",
                    )
                ).all()
                excluded.update(int(uid[0]) if hasattr(uid, "__getitem__") else int(uid) for uid in card_rows)
            if card.project_column_id is not None:
                modes = (
                    ["card_created", "card_created_and_arrived"]
                    if act_type == "card_created"
                    else ["card_created_and_arrived"]
                )
                col_rows = db.exec(
                    SqlBuilder.select.columns(UserColumnNotificationPreference.user_id).where(
                        UserColumnNotificationPreference.project_column_id == card.project_column_id,
                        UserColumnNotificationPreference.mode.in_(modes),
                    )
                ).all()
                excluded.update(int(uid[0]) if hasattr(uid, "__getitem__") else int(uid) for uid in col_rows)
        return excluded

    def send_activity_email(
        self,
        activity: ProjectActivity | ProjectWikiActivity,
        recipient_email: str,
    ) -> bool | None:
        """Send one policy-authorized activity email through the existing SMTP service."""

        message = self.prepare_activity_email(activity, recipient_email)
        if message is None:
            return None
        return self._get_service(EmailService).send_message(message, strict=True)

    def prepare_activity_email(
        self,
        activity: ProjectActivity | ProjectWikiActivity,
        recipient_email: str,
    ) -> EmailMessage | None:
        recipient = self._get_delivery_recipient(activity, recipient_email)
        if recipient is None:
            return None
        project = InfraHelper.get_by_id_like(Project, activity.project_id)
        if not project:
            return None
        notifier = self._get_activity_notifier(activity)
        if not notifier:
            return None

        history = activity.activity_history
        target_name = self._activity_target_name(history, project.title)
        action_name = localize_activity_label(activity.activity_type.value, recipient.language)
        return self._get_service(EmailService).prepare_template_message(
            recipient.language,
            recipient.email,
            "project_activity_updated",
            {
                "sender": escape(notifier.get_fullname() if isinstance(notifier, User) else notifier.name),
                "project_name": escape(project.title),
                "activity_name": escape(action_name),
                "target_name": escape(target_name),
                "url": self._create_redirect_url(project, activity),
            },
            reply_to=self._project_owner_email(project),
        )

    def prepare_activity_digest_item(
        self,
        activity: ProjectActivity | ProjectWikiActivity,
        recipient_email: str,
    ) -> tuple[DigestEmailItem, ProjectEmailDeliveryRecipient, str | None] | None:
        """Build one digest item for a coalesced board activity email batch."""
        recipient = self._get_delivery_recipient(activity, recipient_email)
        if recipient is None:
            return None

        project = cast(Project | None, InfraHelper.get_by_id_like(Project, activity.project_id))
        notifier = self._get_activity_notifier(activity)
        if not project or not notifier:
            return None

        history = activity.activity_history
        target_name = self._activity_target_name(history, project.title)
        action_name = localize_activity_label(activity.activity_type.value, recipient.language)
        item = DigestEmailItem(
            project_name=project.title,
            target_name=target_name,
            action_summary=action_name,
            sender_name=notifier.get_fullname() if isinstance(notifier, User) else notifier.name,
            url=self._create_redirect_url(project, activity),
        )
        return item, recipient, self._project_owner_email(project)

    def _get_delivery_recipient(
        self,
        activity: ProjectActivity | ProjectWikiActivity,
        recipient_email: str,
    ) -> ProjectEmailDeliveryRecipient | None:
        """Revalidate one queued recipient without loading every project member."""

        category = self.category_for_activity(activity.activity_type.value)
        policy, configured_recipients = self.repo.project_email_notification.get_with_recipients(
            activity.project_id, consistent=True
        )
        if (
            category is None
            or not policy
            or not policy.is_enabled
            or category not in policy.categories
            or not self._matches_card_move_target(activity, policy)
        ):
            return None

        email = recipient_email.casefold()
        actor = InfraHelper.get_by_id_like(User, activity.user_id) if activity.user_id else None
        if actor and actor.email and actor.email.casefold() == email:
            return None

        member = next(
            (
                recipient
                for recipient in configured_recipients
                if recipient.email and recipient.email.casefold() == email
            ),
            None,
        )
        if policy.notify_all_members and member is None:
            candidate, _ = self.repo.user.get_by_email(email)
            if candidate and candidate.email and candidate.email.casefold() == email:
                member = candidate

        if member and member.deleted_at is None and member.activated_at is not None:
            assignment = self.repo.project_assigned_user.get_by_user_and_project(
                member, activity.project_id, consistent=True
            )
            if assignment:
                return ProjectEmailDeliveryRecipient(email=email, language=member.preferred_lang)

        if email in {external.casefold() for external in policy.external_recipient_emails}:
            return ProjectEmailDeliveryRecipient(email=email, language="en-US")
        return None

    def record_delivery(
        self,
        activity: ProjectActivity | ProjectWikiActivity,
        recipient_email: str,
        *,
        succeeded: bool,
        error: str | None = None,
    ) -> None:
        """Persist the latest delivery outcome without storing message content."""

        self.repo.project_email_notification.record_delivery(
            activity.project_id,
            recipient_email=recipient_email.casefold(),
            succeeded=succeeded,
            error=error,
        )

    @staticmethod
    def smtp_available() -> bool:
        """Report whether the existing SMTP transport has its required public configuration."""

        return EmailService.smtp_configured()

    @staticmethod
    def _normalize_external_emails(emails: list[str]) -> list[str]:
        """Validate, normalize, and deduplicate explicit edge recipients."""

        normalized: list[str] = []
        for raw_email in emails:
            try:
                email = str(_EMAIL_ADAPTER.validate_python(raw_email.strip())).casefold()
            except (ValidationError, ValueError) as exc:
                raise ValueError("Every external email notification recipient must be valid") from exc
            if email not in normalized:
                normalized.append(email)
        return normalized

    @staticmethod
    def _project_owner_email(project: Project) -> str | None:
        """Resolve Reply-To from the board owner instead of another mutable setting."""

        owner = cast(User | None, InfraHelper.get_by_id_like(User, project.owner_id))
        return owner.email if owner and owner.email else None

    @staticmethod
    def category_for_activity(activity_type: str) -> ProjectEmailNotificationCategory | None:
        """Map one native activity fact to a board policy category."""

        return _ACTIVITY_CATEGORY.get(activity_type)

    @staticmethod
    def _resolve_moved_column_workflow_stage(activity: ProjectActivity) -> str | None:
        column = activity.activity_history.get("column")
        if isinstance(column, dict):
            stage = column.get("workflow_stage")
            if isinstance(stage, str) and stage.strip():
                return stage.strip().lower()
            for key in ("id", "uid"):
                col_ref = column.get(key)
                if col_ref:
                    col_model = cast(ProjectColumn | None, InfraHelper.get_by_id_like(ProjectColumn, col_ref))
                    if col_model and col_model.workflow_stage:
                        return col_model.workflow_stage.strip().lower()
        if activity.card_id:
            card_model = cast(Card | None, InfraHelper.get_by_id_like(Card, activity.card_id))
            if card_model and card_model.project_column_id:
                col_model = cast(
                    ProjectColumn | None, InfraHelper.get_by_id_like(ProjectColumn, card_model.project_column_id)
                )
                if col_model and col_model.workflow_stage:
                    return col_model.workflow_stage.strip().lower()
        return None

    @staticmethod
    def _matches_card_move_target(
        activity: ProjectActivity | ProjectWikiActivity,
        policy: ProjectEmailNotificationPolicy,
    ) -> bool:
        """Match cards entering the workflow review/check stage first, falling back to explicit column names."""

        if not isinstance(activity, ProjectActivity) or activity.activity_type != ProjectActivityType.CardMoved:
            return True
        if not policy.card_move_target_columns:
            return True
        workflow_stage = ProjectEmailNotificationService._resolve_moved_column_workflow_stage(activity)
        if workflow_stage == "review":
            return True
        column = activity.activity_history.get("column")
        return isinstance(column, dict) and column.get("name") in policy.card_move_target_columns

    @staticmethod
    def _activity_target_name(history: dict[str, Any], fallback: str) -> str:
        for key in ("card", "wiki", "checklist", "checkitem", "attachment", "column", "label", "project"):
            value = history.get(key)
            if not isinstance(value, dict):
                continue
            for field in ("title", "name"):
                label = value.get(field)
                if isinstance(label, str) and label.strip():
                    return label.strip()
        return fallback

    @staticmethod
    def _get_activity_notifier(activity: ProjectActivity | ProjectWikiActivity) -> User | Bot | None:
        model = User if activity.user_id else Bot
        identifier = activity.user_id or activity.bot_id
        return cast(User | Bot | None, InfraHelper.get_by_id_like(model, identifier, with_deleted=True))

    @staticmethod
    def _create_redirect_url(project: Project, activity: ProjectActivity | ProjectWikiActivity) -> str:
        base_ui = (Env.PUBLIC_UI_URL or "").strip().rstrip("/")
        if base_ui:
            project_uid = project.get_uid()
            if isinstance(activity, ProjectActivity) and activity.card_id:
                return f"{base_ui}/board/{project_uid}/{activity.card_id.to_short_code()}"
            if isinstance(activity, ProjectWikiActivity):
                return f"{base_ui}/board/{project_uid}/wiki/{activity.project_wiki_id.to_short_code()}"
            return f"{base_ui}/board/{project_uid}"
        chunks = urlparse(Env.UI_REDIRECT_URL)
        query = concat(UI_QUERY_NAMES.BOARD.value, "=", project.get_uid())
        if isinstance(activity, ProjectActivity) and activity.card_id:
            query = concat(
                UI_QUERY_NAMES.BOARD_CARD_CHUNK.value,
                "=",
                project.get_uid(),
                "&",
                UI_QUERY_NAMES.BOARD_CARD.value,
                "=",
                activity.card_id.to_short_code(),
            )
        elif isinstance(activity, ProjectWikiActivity):
            query = concat(
                UI_QUERY_NAMES.BOARD_WIKI_CHUNK.value,
                "=",
                project.get_uid(),
                "&",
                UI_QUERY_NAMES.BOARD_WIKI.value,
                "=",
                activity.project_wiki_id.to_short_code(),
            )
        return chunks._replace(query=concat(chunks.query, "&" if chunks.query else "", query)).geturl()
