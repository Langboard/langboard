from typing import Literal, TypedDict, cast, overload
from ....core.db import BaseDbModel, DbSession, EditorContentModel, SqlBuilder
from ....core.domain import BaseDomainService
from ....core.security.CollaborationChannel import CollaborationChannel
from ....core.types.ParamTypes import TCardParam, TColumnParam, TProjectParam, TWikiParam
from ....helpers import InfraHelper
from ...models import Card, Project, ProjectColumn, ProjectWiki, User, UserNotificationUnsubscription
from ...models.UserCardNotificationPreference import CardActivityMode, UserCardNotificationPreference
from ...models.UserColumnNotificationPreference import ColumnActivityMode, UserColumnNotificationPreference
from ...models.UserNotification import NotificationType
from ...models.UserNotificationUnsubscription import NotificationChannel, NotificationScope


class CardActivityPreference(TypedDict):
    mode: CardActivityMode
    reasons: list[str]


class ColumnActivityPreference(TypedDict):
    mode: ColumnActivityMode


class UserNotificationSettingService(BaseDomainService):
    @staticmethod
    def name() -> str:
        """DO NOT EDIT THIS METHOD"""
        return "user_notification_setting"

    def card_activity_mode(
        self,
        user: User,
        project: TProjectParam,
        card: TCardParam,
        mode: CardActivityMode | None = None,
        *,
        channel: CollaborationChannel = CollaborationChannel.Api,
    ) -> CardActivityMode:
        return self.card_activity_preference(user, project, card, mode, channel=channel)["mode"]

    def card_activity_preference(
        self,
        user: User,
        project: TProjectParam,
        card: TCardParam,
        mode: CardActivityMode | None = None,
        *,
        channel: CollaborationChannel = CollaborationChannel.Api,
    ) -> CardActivityPreference:
        from .CardService import CardService

        if mode is not None and mode not in ("ignore", "comments", "comments_and_moves"):
            raise ValueError("Invalid card activity mode")
        with DbSession.atomic() as db:
            # Serialize preference writes without conflicting with card ownership FK checks.
            current = db.exec(
                SqlBuilder.select.table(User).where(User.id == user.id).with_for_update(key_share=True)
            ).first()
            if current is None or current.deleted_at or not current.activated_at:
                raise PermissionError("Card unavailable")
            resolved = self._get_service(CardService).resolve_readable_card(project, card, current, channel)
            if resolved is None:
                raise PermissionError("Card unavailable")
            _, target, _ = resolved
            preference = db.exec(
                SqlBuilder.select.table(UserCardNotificationPreference).where(
                    UserCardNotificationPreference.user_id == current.id,
                    UserCardNotificationPreference.card_id == target.id,
                )
            ).first()
            if mode is None:
                return {
                    "mode": cast(CardActivityMode, preference.mode if preference else "ignore"),
                    "reasons": list(preference.reasons) if preference else [],
                }
            if preference is None:
                preference = UserCardNotificationPreference(user_id=current.id, card_id=target.id, mode=mode, reasons=["direct"])
                db.insert(preference)
            elif preference.mode != mode or "direct" not in preference.reasons:
                preference.mode = mode
                if "direct" not in preference.reasons:
                    preference.reasons = [*preference.reasons, "direct"]
                db.update(preference)
            return {"mode": mode, "reasons": list(preference.reasons)}

    def column_activity_preference(
        self,
        user: User,
        project: TProjectParam,
        column: TColumnParam,
        mode: ColumnActivityMode | None = None,
    ) -> ColumnActivityPreference:
        if mode is not None and mode not in ("off", "card_created", "card_created_and_arrived"):
            raise ValueError("Invalid column activity mode")
        with DbSession.atomic() as db:
            current = db.exec(
                SqlBuilder.select.table(User).where(User.id == user.id).with_for_update(key_share=True)
            ).first()
            if current is None or current.deleted_at or not current.activated_at:
                raise PermissionError("Column unavailable")
            params = InfraHelper.get_records_with_foreign_by_params((Project, project), (ProjectColumn, column))
            if not params:
                raise PermissionError("Column unavailable")
            _, target_column = params
            preference = db.exec(
                SqlBuilder.select.table(UserColumnNotificationPreference).where(
                    UserColumnNotificationPreference.user_id == current.id,
                    UserColumnNotificationPreference.project_column_id == target_column.id,
                )
            ).first()
            if mode is None:
                return {"mode": cast(ColumnActivityMode, preference.mode if preference else "off")}
            if preference is None:
                preference = UserColumnNotificationPreference(
                    user_id=current.id,
                    project_column_id=target_column.id,
                    mode=mode,
                )
                db.insert(preference)
            elif preference.mode != mode:
                preference.mode = mode
                db.update(preference)
            return {"mode": mode}

    def project_column_activity_preferences(
        self,
        user: User,
        project: TProjectParam,
    ) -> dict[str, ColumnActivityMode]:
        project_record = InfraHelper.get_by_id_like(Project, project)
        if project_record is None:
            return {}
        with DbSession.use(readonly=False) as db:
            rows = db.exec(
                SqlBuilder.select.columns(ProjectColumn.id, UserColumnNotificationPreference.mode)
                .join(
                    UserColumnNotificationPreference,
                    UserColumnNotificationPreference.project_column_id == ProjectColumn.id,
                )
                .where(
                    ProjectColumn.project_id == project_record.id,
                    ProjectColumn.deleted_at.is_(None),
                    UserColumnNotificationPreference.user_id == user.id,
                    UserColumnNotificationPreference.mode != "off",
                )
            ).all()
        from ....core.types import SnowflakeID

        result: dict[str, ColumnActivityMode] = {}
        for col_id, col_mode in rows:
            if col_mode in ("card_created", "card_created_and_arrived"):
                result[SnowflakeID(col_id).to_short_code()] = cast(ColumnActivityMode, col_mode)
        return result

    def record_card_participation(
        self,
        user: User,
        project: TProjectParam,
        card: TCardParam,
        reason: Literal["creator", "assignee", "commenter", "mentioned"],
        *,
        channel: CollaborationChannel = CollaborationChannel.Api,
    ) -> None:
        self._record_card_participations(project, card, [(user, reason)], channel=channel, strict=True)

    def record_card_participations(
        self,
        project: TProjectParam,
        card: TCardParam,
        participants: list[tuple[User, Literal["creator", "assignee", "commenter", "mentioned"]]],
        *,
        channel: CollaborationChannel = CollaborationChannel.Api,
        content: EditorContentModel | None = None,
    ) -> None:
        self._record_card_participations(project, card, participants, channel=channel, strict=False, content=content)

    def _record_card_participations(
        self,
        project: TProjectParam,
        card: TCardParam,
        participants: list[tuple[User, Literal["creator", "assignee", "commenter", "mentioned"]]],
        *,
        channel: CollaborationChannel,
        strict: bool,
        content: EditorContentModel | None = None,
    ) -> None:
        from .CardService import CardService

        reasons_by_user: dict[int, list[str]] = {}
        for user, reason in participants:
            if reason not in ("creator", "assignee", "commenter", "mentioned"):
                raise ValueError("Invalid card participation reason")
            reasons = reasons_by_user.setdefault(user.id, [])
            if reason not in reasons:
                reasons.append(reason)
        if content is not None:
            from ....core.utils.EditorContentParser import find_mentioned

            mentioned_uids, _ = find_mentioned(content)
            for uid in mentioned_uids:
                try:
                    user_id = InfraHelper.convert_id(uid)
                except (ValueError, TypeError):
                    continue
                reasons = reasons_by_user.setdefault(user_id, [])
                if "mentioned" not in reasons:
                    reasons.append("mentioned")
        if not reasons_by_user:
            return
        with DbSession.atomic() as db:
            # Card inserts already hold KEY SHARE on the owner. NO KEY UPDATE
            # serializes preference writers without requiring an FK lock upgrade.
            users = db.exec(
                SqlBuilder.select.table(User)
                .where(User.id.in_(list(reasons_by_user)))
                .order_by(User.id.asc())
                .with_for_update(key_share=True)
            ).all()
            if strict and len(users) != len(reasons_by_user):
                raise PermissionError("Card unavailable")
            for current in users:
                if current.deleted_at or not current.activated_at:
                    if strict:
                        raise PermissionError("Card unavailable")
                    continue
                resolved = self._get_service(CardService).resolve_readable_card(project, card, current, channel)
                if resolved is None:
                    if strict:
                        raise PermissionError("Card unavailable")
                    continue
                _, target, _ = resolved
                preference = db.exec(
                    SqlBuilder.select.table(UserCardNotificationPreference).where(
                        UserCardNotificationPreference.user_id == current.id,
                        UserCardNotificationPreference.card_id == target.id,
                    )
                ).first()
                reasons = reasons_by_user[current.id]
                if preference is None:
                    db.insert(UserCardNotificationPreference(
                        user_id=current.id, card_id=target.id, mode="comments_and_moves", reasons=reasons
                    ))
                else:
                    added = [reason for reason in reasons if reason not in preference.reasons]
                    if added:
                        preference.reasons = [*preference.reasons, *added]
                        db.update(preference)

    def get_api_map_by_user(self, user: User):
        notification_unsubs = self.repo.user_notification_setting.get_unsubscriptions_query_builder(user).all()
        unsubs: dict[str, dict[str, dict[str, bool | list[str]]]] = {}
        for unsub in notification_unsubs:
            if unsub.scope_type.value not in unsubs:
                unsubs[unsub.scope_type.value] = {}
            unsubs_scope = unsubs[unsub.scope_type.value]
            if unsub.notification_type.value not in unsubs_scope:
                unsubs_scope[unsub.notification_type.value] = {}
            unsubs_type = unsubs_scope[unsub.notification_type.value]

            if unsub.scope_type == NotificationScope.All:
                unsubs_type[unsub.channel.value] = True
                continue

            if not unsub.specific_id:
                continue

            if unsub.channel.value not in unsubs_type:
                unsubs_type[unsub.channel.value] = []
            cast(list, unsubs_type[unsub.channel.value]).append(unsub.specific_id.to_short_code())
        return unsubs

    @overload
    def subscribe(
        self,
        user: User,
        channel: NotificationChannel,
        notification_types: NotificationType | list[NotificationType],
        scope: Literal[NotificationScope.All],
    ) -> list[NotificationType]: ...
    @overload
    def subscribe(
        self,
        user: User,
        channel: NotificationChannel,
        notification_types: NotificationType | list[NotificationType],
        scope: Literal[NotificationScope.Specific],
        model: BaseDbModel,
    ) -> list[NotificationType]: ...
    def subscribe(
        self,
        user: User,
        channel: NotificationChannel,
        notification_types: NotificationType | list[NotificationType],
        scope: NotificationScope,
        model: BaseDbModel | None = None,
    ):
        if not isinstance(notification_types, list):
            notification_types = [notification_types]

        for notification_type in [*notification_types]:
            if notification_type in UserNotificationUnsubscription.UNAVAILABLE_TYPES:
                notification_types.remove(notification_type)

        query = self.repo.user_notification_setting.get_unsubscriptions_query_builder(user)
        query = query.where_channel(channel).where_notification_type(notification_types)
        if scope == NotificationScope.Specific:
            if not model:
                return False
            query = query.where_scope(scope, model)
        else:
            query = query.where_scope(scope)

        unsubscriptions = query.all()

        for unsubscription in unsubscriptions:
            self.repo.user_notification_setting.delete(unsubscription)

        return notification_types

    @overload
    def unsubscribe(
        self,
        user: User,
        channel: NotificationChannel,
        notification_types: NotificationType | list[NotificationType],
        scope: Literal[NotificationScope.All],
    ) -> list[NotificationType]: ...
    @overload
    def unsubscribe(
        self,
        user: User,
        channel: NotificationChannel,
        notification_types: NotificationType | list[NotificationType],
        scope: Literal[NotificationScope.Specific],
        model: BaseDbModel,
    ) -> list[NotificationType]: ...
    def unsubscribe(
        self,
        user: User,
        channel: NotificationChannel,
        notification_types: NotificationType | list[NotificationType],
        scope: NotificationScope,
        model: BaseDbModel | None = None,
    ):
        if not isinstance(notification_types, list):
            notification_types = [notification_types]

        for notification_type in [*notification_types]:
            if notification_type in UserNotificationUnsubscription.UNAVAILABLE_TYPES:
                notification_types.remove(notification_type)

        query = self.repo.user_notification_setting.get_unsubscriptions_query_builder(user)
        query = query.where_channel(channel).where_notification_type(notification_types)
        if scope == NotificationScope.Specific:
            if not model:
                return False
            query = query.where_scope(scope, model)
        else:
            query = query.where_scope(scope)

        unsubscriptions = query.all()
        already_unsubscribed_types = [unsubscription.notification_type for unsubscription in unsubscriptions]

        for notification_type in notification_types:
            if notification_type in already_unsubscribed_types:
                continue

            unsubscription = UserNotificationUnsubscription(
                user_id=user.id,
                channel=channel,
                notification_type=notification_type,
                scope_type=scope,
                specific_table=model.__tablename__ if model else None,
                specific_id=model.id if model else None,
            )

            self.repo.user_notification_setting.insert(unsubscription)

        return notification_types

    def has_unsubscription(
        self,
        user: User,
        notification_type: NotificationType,
        scope_models: list[tuple[str, int]] | None,
        channel: NotificationChannel,
    ) -> bool:
        query = (
            self.repo.user_notification_setting.get_unsubscriptions_query_builder(user)
            .where_channel(channel)
            .where_notification_type(notification_type)
        )
        unsubscription = query.where_scope(NotificationScope.All).first()
        if unsubscription:
            return True

        if not scope_models:
            return False

        for table_name, record_id in scope_models:
            unsubscription = query.where_scope(NotificationScope.Specific, (table_name, record_id)).first()
            if unsubscription:
                return True

        return False

    def toggle_all(self, user: User, channel: NotificationChannel, is_unsubscribed: bool) -> list[NotificationType]:
        params = {
            "user": user,
            "channel": channel,
            "notification_types": [notification_type for notification_type in NotificationType],
            "scope": NotificationScope.All,
        }

        if is_unsubscribed:
            return self.unsubscribe(**params)
        return self.subscribe(**params)

    def toggle_type(
        self,
        user: User,
        channel: NotificationChannel,
        notification_type: NotificationType,
        is_unsubscribed: bool,
    ) -> list[NotificationType]:
        params = {
            "user": user,
            "channel": channel,
            "notification_types": notification_type,
            "scope": NotificationScope.All,
        }

        if is_unsubscribed:
            return self.unsubscribe(**params)
        return self.subscribe(**params)

    @overload
    def toggle_project(
        self, user: User, channel: NotificationChannel, is_unsubscribed: bool
    ) -> list[NotificationType]: ...
    @overload
    def toggle_project(
        self,
        user: User,
        channel: NotificationChannel,
        is_unsubscribed: bool,
        project: TProjectParam,
    ) -> list[NotificationType]: ...
    def toggle_project(
        self,
        user: User,
        channel: NotificationChannel,
        is_unsubscribed: bool,
        project: TProjectParam | None = None,
    ) -> list[NotificationType]:
        params = {
            "user": user,
            "channel": channel,
            "notification_types": [
                NotificationType.AssignedToCard,
                NotificationType.MentionedInCard,
                NotificationType.MentionedInComment,
                NotificationType.MentionedInWiki,
                NotificationType.NotifiedFromChecklist,
                NotificationType.ReactedToComment,
                NotificationType.CardCommentAdded,
                NotificationType.CardMoved,
            ],
        }

        if project:
            project = InfraHelper.get_by_id_like(Project, project)
            if not project:
                return []
            params["scope"] = NotificationScope.Specific
            params["model"] = project
        else:
            params["scope"] = NotificationScope.All

        if is_unsubscribed:
            return self.unsubscribe(**params)
        return self.subscribe(**params)

    @overload
    def toggle_column(
        self, user: User, channel: NotificationChannel, is_unsubscribed: bool
    ) -> list[NotificationType]: ...
    @overload
    def toggle_column(
        self,
        user: User,
        channel: NotificationChannel,
        is_unsubscribed: bool,
        project: TProjectParam,
        column: TColumnParam,
    ) -> list[NotificationType]: ...
    def toggle_column(
        self,
        user: User,
        channel: NotificationChannel,
        is_unsubscribed: bool,
        project: TProjectParam | None = None,
        column: TColumnParam | None = None,
    ) -> list[NotificationType]:
        params = {
            "user": user,
            "channel": channel,
            "notification_types": [
                NotificationType.AssignedToCard,
                NotificationType.MentionedInCard,
                NotificationType.MentionedInComment,
                NotificationType.NotifiedFromChecklist,
                NotificationType.ReactedToComment,
                NotificationType.CardCommentAdded,
                NotificationType.CardMoved,
            ],
        }

        if project and column:
            records = InfraHelper.get_records_with_foreign_by_params((Project, project), (ProjectColumn, column))
            if not records:
                return []
            project, column = records
            params["scope"] = NotificationScope.Specific
            params["model"] = column
        else:
            params["scope"] = NotificationScope.All

        if is_unsubscribed:
            return self.unsubscribe(**params)
        return self.subscribe(**params)

    @overload
    def toggle_card(
        self, user: User, channel: NotificationChannel, is_unsubscribed: bool
    ) -> list[NotificationType]: ...
    @overload
    def toggle_card(
        self,
        user: User,
        channel: NotificationChannel,
        is_unsubscribed: bool,
        project: TProjectParam,
        card: TCardParam,
    ) -> list[NotificationType]: ...
    def toggle_card(
        self,
        user: User,
        channel: NotificationChannel,
        is_unsubscribed: bool,
        project: TProjectParam | None = None,
        card: TCardParam | None = None,
    ) -> list[NotificationType]:
        params = {
            "user": user,
            "channel": channel,
            "notification_types": [
                NotificationType.AssignedToCard,
                NotificationType.MentionedInCard,
                NotificationType.MentionedInComment,
                NotificationType.NotifiedFromChecklist,
                NotificationType.ReactedToComment,
                NotificationType.CardCommentAdded,
                NotificationType.CardMoved,
            ],
        }

        if project and card:
            records = InfraHelper.get_records_with_foreign_by_params((Project, project), (Card, card))
            if not records:
                return []
            project, card = records
            params["scope"] = NotificationScope.Specific
            params["model"] = card
        else:
            params["scope"] = NotificationScope.All

        if is_unsubscribed:
            return self.unsubscribe(**params)
        return self.subscribe(**params)

    @overload
    def toggle_wiki(
        self, user: User, channel: NotificationChannel, is_unsubscribed: bool
    ) -> list[NotificationType]: ...
    @overload
    def toggle_wiki(
        self,
        user: User,
        channel: NotificationChannel,
        is_unsubscribed: bool,
        project: TProjectParam,
        wiki: TWikiParam,
    ) -> list[NotificationType]: ...
    def toggle_wiki(
        self,
        user: User,
        channel: NotificationChannel,
        is_unsubscribed: bool,
        project: TProjectParam | None = None,
        wiki: TWikiParam | None = None,
    ) -> list[NotificationType]:
        params = {
            "user": user,
            "channel": channel,
            "notification_types": [NotificationType.MentionedInWiki],
        }

        if project and wiki:
            records = InfraHelper.get_records_with_foreign_by_params((Project, project), (ProjectWiki, wiki))
            if not records:
                return []
            project, wiki = records
            params["scope"] = NotificationScope.Specific
            params["model"] = wiki
        else:
            params["scope"] = NotificationScope.All

        if is_unsubscribed:
            return self.unsubscribe(**params)
        return self.subscribe(**params)
