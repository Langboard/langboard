from json import dumps, loads
from typing import Any
from uuid import uuid4
from sqlalchemy import cast, func, literal_column
from sqlalchemy.dialects.postgresql import JSONB
from ....core.broker import Broker
from ....core.broker.TaskParameters import TaskParameters
from ....core.db import DbSession, SqlBuilder
from ....core.db.DbEngine import DbEngine
from ....core.domain import BaseDomainService
from ....core.routing import SocketTopic
from ....core.security.CollaborationChannel import CollaborationChannel
from ....core.storage import FileModel
from ....core.types.ParamTypes import TAttachmentParam, TCardParam, TProjectParam
from ....helpers import InfraHelper
from ....publishers import CardAttachmentPublisher
from ....security import RoleFinder, RoleSecurity
from ....tasks.activities import CardAttachmentActivityTask
from ....tasks.bots import CardAttachmentBotTask
from ...models import Bot, Card, CardAttachment, CardMetadata, Project, ProjectColumn, ProjectRole, User
from ...models.ProjectRole import ProjectRoleAction
from ..CardAppMutation import guard_card_app_mutation
from ..CardChangeTransaction import card_change_transaction, dispatch_after_commit
from .DoclingMetadataService import DoclingMetadataService
from .InternalBotService import InternalBotService


DOCLING_INDEX_CARD_ATTACHMENT_TASK = "langboard_shared.tasks.docling.DoclingMetadataTask.index_card_attachment"


class CardAttachmentService(BaseDomainService):
    @staticmethod
    def name() -> str:
        """DO NOT EDIT THIS METHOD"""
        return "card_attachment"

    def _mark_card_changed_for_unread(self, card, target_type: str, target_id=None) -> None:
        """Stamp the unread cursor for this card change (lazy import avoids cycles)."""
        from .CardService import CardService

        card_service = self._get_service(CardService)
        card_service.mark_card_changed(card, target_type, target_id)

    def get_by_id_like(self, attachment: TAttachmentParam | None, *, consistent: bool = False) -> CardAttachment | None:
        if consistent:
            if attachment is None:
                return None
            with DbSession.use(readonly=False) as db:
                return db.exec(SqlBuilder.select.table(CardAttachment).where(CardAttachment.id == InfraHelper.convert_id(attachment))).first()
        attachment = InfraHelper.get_by_id_like(CardAttachment, attachment)
        return attachment

    def get_authorized_file(
        self,
        user: User | None,
        project_uid: str,
        card_uid: str,
        attachment_uid: str,
        *,
        channel: CollaborationChannel = CollaborationChannel.Api,
    ) -> FileModel | None:
        """Resolve current native attachment identity without widening card visibility.

        The channel comes from the authenticated server transport. HTTP callers
        must pass that channel explicitly; a User object alone is not HumanUI.
        Repeated calls deliberately re-read authority and the file descriptor.
        """
        from .CardService import CardService

        if not isinstance(user, User) or not isinstance(user.id, int) or isinstance(user.id, bool) or user.id <= 0:
            raise PermissionError("Authentication required")
        if not isinstance(channel, CollaborationChannel):
            return None
        with DbSession.use(readonly=False) as db:
            current_user = db.exec(
                SqlBuilder.select.table(User).where(User.id == user.id)
                .execution_options(populate_existing=True)
            ).first()
        if current_user is None or current_user.deleted_at is not None or not current_user.activated_at:
            raise PermissionError("Authentication required")
        resolved = self._get_service(CardService).resolve_readable_card(
            project_uid, card_uid, current_user, channel, metadata_only=True,
        )
        if resolved is None:
            return None
        project, card, _ = resolved
        if card.is_linked_resource:
            return None
        roles = RoleSecurity(ProjectRole)
        if not roles.allows_admin_override(current_user) and not roles.is_authorized(
            current_user.id, {"project_uid": project.get_uid()}, [ProjectRoleAction.Read.value], RoleFinder.project,
        ):
            raise PermissionError("Project read permission required")
        with DbSession.use(readonly=False) as db:
            attachment = db.exec(
                SqlBuilder.select.table(CardAttachment, with_deleted=True).where(
                    CardAttachment.id == InfraHelper.convert_id(attachment_uid), CardAttachment.card_id == card.id,
                ).execution_options(populate_existing=True)
            ).first()
        if attachment is None:
            return None
        if attachment.deleted_at is None:
            return attachment.file if attachment.replaced_by_id is None else None
        if attachment.replaced_by_id is None:
            return None
        # Retain the existing one-hop, same-card/creator replacement provenance.
        current = self.resolve_file_owner(
            attachment.file.storage_type, attachment.file.storage_name, attachment.file.filename,
        )
        return current.file if current is not None and current.card_id == card.id else None

    def resolve_file_owner(self, storage_type: str, storage_name: str, filename: str) -> CardAttachment | None:
        """Find exact committed provenance, rejecting orphaned or ambiguous objects."""
        dialect = DbEngine.get_main_engine().dialect.name
        column = CardAttachment.column("file")
        if dialect == "postgresql":
            # Match the existing identity indexes in PostgreSQL generic plans.
            decoded = cast(cast(column, JSONB).op("#>>")(literal_column("ARRAY[]::text[]")), JSONB)
            def value(key):
                return decoded.op("->>")(literal_column(f"'{key}'"))
        elif dialect == "sqlite":
            def value(key):
                return func.json_extract(func.json_extract(column, literal_column("'$'")), literal_column(f"'$.{key}'"))
        elif dialect in {"mysql", "mariadb"}:
            def value(key):
                return func.json_unquote(func.json_extract(func.json_unquote(column), f"$.{key}"))
        else:
            raise ValueError("Unsupported database dialect for file provenance")
        identity = (
            value("storage_type") == storage_type,
            value("storage_name") == storage_name,
            value("filename") == filename,
        )
        with DbSession.use(readonly=False) as db:
            matches = db.exec(SqlBuilder.select.table(CardAttachment).where(*identity).limit(2)).all()
            if matches:
                return matches[0] if len(matches) == 1 and matches[0].replaced_by_id is None else None
            aliases = db.exec(SqlBuilder.select.table(CardAttachment, with_deleted=True).where(
                *identity, CardAttachment.deleted_at.is_not(None), CardAttachment.replaced_by_id.is_not(None),
            ).limit(2)).all()
            if len(aliases) != 1:
                return None
            owner = aliases[0]
            if owner.replaced_by_id == owner.id:
                return None
            target = db.exec(SqlBuilder.select.table(CardAttachment).where(
                CardAttachment.id == owner.replaced_by_id,
                CardAttachment.card_id == owner.card_id,
                CardAttachment.user_id == owner.user_id,
                CardAttachment.replaced_by_id.is_(None),
            )).first()
            if target is None:
                return None
            # One hop only, and never bypass ambiguity at the active object's key.
            owners = db.exec(SqlBuilder.select.table(CardAttachment).where(
                value("storage_type") == target.file.storage_type,
                value("storage_name") == target.file.storage_name,
                value("filename") == target.file.filename,
            ).limit(2)).all()
            return target if len(owners) == 1 and owners[0].id == target.id else None

    def get_api_list_by_card(self, card: TCardParam | None, limit: int | None = None) -> list[dict[str, Any]]:
        """Return attachment metadata, optionally enforcing a repository row limit."""

        card = InfraHelper.get_by_id_like(Card, card)
        if not card:
            return []
        card_attachments = self.repo.card_attachment.get_list_by_card(card, limit=limit)
        return [
            {**card_attachment.api_response(), "user": user.api_response()}
            for card_attachment, user in card_attachments
        ]

    @guard_card_app_mutation
    @card_change_transaction
    def create(
        self,
        user: User,
        project: TProjectParam | None,
        card: TCardParam | None,
        attachment: FileModel,
        *,
        dispatch_effects: bool = True,
        content_sha256: str | None = None,
    ) -> CardAttachment | None:
        params = InfraHelper.get_records_with_foreign_by_params((Project, project), (Card, card))
        if not params:
            return None
        project, card = params
        if card.is_linked_resource:
            return None

        card_attachment = CardAttachment(
            user_id=user.id,
            card_id=card.id,
            filename=attachment.original_filename,
            file=attachment,
            content_sha256=content_sha256,
            order=self.repo.card_attachment.get_next_order(card),
        )

        self.repo.card_attachment.insert(card_attachment)
        self._mark_card_changed_for_unread(card, "attachment", card_attachment.id)
        if dispatch_effects:
            self.dispatch_created(user, project, card, card_attachment)

        return card_attachment

    @guard_card_app_mutation
    def upload(self, user, project, card, upload, *, channel=None, **decision):
        from ..CardAttachmentUploadOperations import upload_attachment

        return upload_attachment(self, user, project, card, upload, channel=channel, **decision)

    def dispatch_created(
        self,
        user: User,
        project: Project,
        card: Card,
        card_attachment: CardAttachment,
        *,
        include_bot: bool = True,
        include_document_processing: bool = True,
        include_activity: bool = True,
    ) -> None:
        """Dispatch effects after a persisted attachment is available."""
        docling_metadata = self._get_service(DoclingMetadataService)
        internal_bot = self._get_service(InternalBotService)
        binding = (
            internal_bot.get_document_vision_binding()
            if include_document_processing and docling_metadata.detect_document_type(card_attachment.filename)
            else None
        )
        vision_config = None
        if binding and internal_bot.is_document_processing_enabled():
            vision_config = self._snapshot_vision_config(binding)
        if vision_config and docling_metadata.queue_document(
            CardMetadata,
            card,
            card_attachment.get_uid(),
            card_attachment.filename,
            vision_config=vision_config,
            embedding_config=self._snapshot_embedding_config(),
            requested_by_uid=user.get_uid() if isinstance(user, User) else None,
        ):
            docling_metadata.publish_update(CardMetadata, card, SocketTopic.BoardCard)
            self._queue_docling_index_task(card_attachment)

        dispatch_after_commit(CardAttachmentPublisher.uploaded, user, card, card_attachment)
        if include_activity:
            dispatch_after_commit(
                CardAttachmentActivityTask.card_attachment_uploaded, user, project, card, card_attachment,
            )
        if include_bot:
            dispatch_after_commit(CardAttachmentBotTask.card_attachment_uploaded, user, project, card, card_attachment)

    @staticmethod
    def _snapshot_vision_config(binding) -> dict:
        """Share the credential-free upload and explicit-processing snapshot."""
        config = loads(binding.value)
        return {
            "binding_uid": binding.get_uid(),
            **{
                key: config[key]
                for key in ("base_url", "model_name", "model", "reasoning_effort", "top_p", "keyword_languages")
                if key in config
            },
        }

    def _snapshot_embedding_config(self) -> dict | None:
        from ....tasks.docling.DocumentEmbedding import snapshot_embedding_config

        binding = self._get_service(InternalBotService).get_document_embedding_binding()
        if not binding:
            return None
        try:
            return snapshot_embedding_config(binding.value, binding.get_uid())
        except (ValueError, TypeError):
            # Invalid optional embedding configuration must not break attachment storage/transcription.
            return None

    @guard_card_app_mutation
    def request_document_processing(
        self, project: TProjectParam, card: TCardParam, attachment: TAttachmentParam, *, user: User | Bot, reprocess: bool = False
    ) -> str | None:
        """Explicit per-attachment processing; never scan existing files on settings changes."""
        params = InfraHelper.get_records_with_foreign_by_params(
            (Project, project), (Card, card), (CardAttachment, attachment)
        )
        if not params:
            return None
        project, card, attachment = params
        if (
            card.project_id != project.id
            or attachment.card_id != card.id
            or attachment.deleted_at is not None
            or card.is_linked_resource
        ):
            return None
        binding = self._get_service(InternalBotService).get_document_vision_binding()
        if not binding:
            raise ValueError("Configure a document vision provider before processing attachments")
        vision_config = self._snapshot_vision_config(binding)
        docling = self._get_service(DoclingMetadataService)
        if not docling.detect_document_type(attachment.filename):
            raise ValueError("Attachment format does not support document processing")
        if docling.queue_document(
            CardMetadata,
            card,
            attachment.get_uid(),
            attachment.filename,
            vision_config=vision_config,
            embedding_config=self._snapshot_embedding_config(),
            force=reprocess,
            requested_by_uid=user.get_uid() if isinstance(user, User) else None,
        ):
            docling.publish_update(CardMetadata, card, SocketTopic.BoardCard)
            self._queue_docling_index_task(attachment)
        document = docling.get_document_by_attachment_uid(CardMetadata, card, attachment.get_uid())
        return document.get("status", "pending") if document else None

    @guard_card_app_mutation
    def request_document_embedding(
        self, project: TProjectParam, card: TCardParam, attachment: TAttachmentParam, *, user: User | Bot
    ) -> str | None:
        """Explicitly embed one existing transcription without rerunning VLM or scanning files."""
        from ....tasks.docling.DocumentEmbedding import snapshot_embedding_config

        params = InfraHelper.get_records_with_foreign_by_params(
            (Project, project), (Card, card), (CardAttachment, attachment)
        )
        if not params:
            return None
        project, card, attachment = params
        if (
            card.project_id != project.id
            or attachment.card_id != card.id
            or attachment.deleted_at is not None
            or card.is_linked_resource
        ):
            return None
        binding = self._get_service(InternalBotService).get_document_embedding_binding()
        if not binding:
            raise ValueError("Configure an embedding provider before indexing attachments")
        snapshot = snapshot_embedding_config(binding.value, binding.get_uid(), explicit=True)
        metadata = self._get_service(DoclingMetadataService)
        document = metadata.get_document_by_attachment_uid(CardMetadata, card, attachment.get_uid())
        if not document or document.get("status") != "indexed" or not document.get("content_hash"):
            raise ValueError("Process this attachment before requesting embeddings")
        old = document.get("embedding") or {}
        request_uid = uuid4().hex
        queued = {**old, "status": "pending", "request_uid": request_uid}
        if old.get("pointer") and "config" not in queued and document.get("embedding_config"):
            queued["config"] = document["embedding_config"]
        queued.pop("error", None)
        args, kwargs = TaskParameters(
            dumps(
                {
                    "attachment_uid": attachment.get_uid(),
                    "generation": document["generation"],
                    "request_uid": request_uid,
                }
            )
        ).pack()

        def enqueue():
            try:
                Broker.celery.send_task(
                    "langboard_shared.tasks.docling.DocumentEmbeddingTask.index_transcribed_attachment",
                    args=args,
                    kwargs=kwargs,
                    time_limit=600,
                    soft_time_limit=570,
                )
            except Exception:
                metadata.publish_document_embedding(
                    card,
                    attachment.get_uid(),
                    document["generation"],
                    document["content_hash"],
                    {**queued, "status": "failed", "error": "Embedding queue unavailable; request indexing again"},
                    expected_embedding=queued,
                )
            metadata.publish_update(CardMetadata, card, SocketTopic.BoardCard)

        with DbSession.atomic() as db:
            if not metadata.publish_document_embedding(
                card,
                attachment.get_uid(),
                document["generation"],
                document["content_hash"],
                queued,
                expected_embedding=old,
                embedding_config=snapshot,
            ):
                raise ValueError("Attachment changed; read its current state before retrying")
            db.after_commit(enqueue)
        return "pending"

    @guard_card_app_mutation
    def request_document_keyword_index(
        self, project: TProjectParam, card: TCardParam, attachment: TAttachmentParam, *, user: User | Bot
    ) -> str | None:
        """Queue the current complete transcription at the current keyword destination."""
        from ....tasks.docling.DocumentKeywordTask import activate_index, prepare_index
        from ..KeywordSearchSettings import index_configuration

        with DbSession.atomic() as db:
            current_project = db.exec(
                SqlBuilder.select.table(Project)
                .where(Project.id == InfraHelper.convert_id(project), Project.deleted_at.is_(None))
                .with_for_update()
            ).first()
            current_card = db.exec(
                SqlBuilder.select.table(Card)
                .where(Card.id == InfraHelper.convert_id(card), Card.deleted_at.is_(None))
                .with_for_update()
            ).first()
            if (
                current_project is None
                or current_card is None
                or current_card.project_id != current_project.id
                or current_card.is_linked_resource
            ):
                return None
            from .CardService import CardService

            if (
                isinstance(user, User)
                and self._get_service(CardService).resolve_readable_card(current_project, current_card, user) is None
            ):
                return None
            column = db.exec(
                SqlBuilder.select.table(ProjectColumn)
                .where(
                    ProjectColumn.id == current_card.project_column_id,
                    ProjectColumn.project_id == current_project.id,
                    ProjectColumn.deleted_at.is_(None),
                )
                .with_for_update()
            ).first()
            source = db.exec(
                SqlBuilder.select.table(CardAttachment)
                .where(
                    CardAttachment.id == InfraHelper.convert_id(attachment),
                    CardAttachment.card_id == current_card.id,
                    CardAttachment.deleted_at.is_(None),
                )
                .with_for_update()
            ).first()
            if column is None or source is None:
                return None
            index_configuration()
            metadata = self._get_service(DoclingMetadataService)
            document = metadata.get_document_by_attachment_uid(CardMetadata, current_card, source.get_uid())
            if (
                not document
                or document.get("status") != "indexed"
                or not document.get("generation")
                or not document.get("content_hash")
                or not source.document_text
                or not source.document_text.strip()
                or len(source.document_text) > 131072
            ):
                raise ValueError("Complete this attachment transcription before keyword indexing")
            generation = document["generation"]
            job_uid = prepare_index(db, current_card, source.get_uid(), generation)
            activate_index(db, current_card, source.get_uid(), generation, job_uid)
        return "pending"

    @guard_card_app_mutation
    def change_order(
        self,
        project: TProjectParam | None,
        card: TCardParam | None,
        card_attachment: TAttachmentParam | None,
        order: int,
        *,
        user: User | Bot,
    ) -> bool | None:
        params = InfraHelper.get_records_with_foreign_by_params(
            (Project, project), (Card, card), (CardAttachment, card_attachment)
        )
        if not params:
            return None
        project, card, card_attachment = params

        old_order = card_attachment.order
        card_attachment.order = order
        self.repo.card_attachment.update_column_order(card_attachment, card, old_order, order)

        CardAttachmentPublisher.order_changed(card, card_attachment)

        return True

    @guard_card_app_mutation
    @card_change_transaction
    def change_name(
        self,
        user: User,
        project: TProjectParam | None,
        card: TCardParam | None,
        card_attachment: TAttachmentParam | None,
        name: str,
    ) -> bool | None:
        params = InfraHelper.get_records_with_foreign_by_params(
            (Project, project), (Card, card), (CardAttachment, card_attachment)
        )
        if not params:
            return None
        project, card, card_attachment = params

        old_name = card_attachment.filename
        card_attachment.filename = name

        self.repo.card_attachment.update(card_attachment)

        dispatch_after_commit(CardAttachmentPublisher.name_changed, card, card_attachment)
        self._mark_card_changed_for_unread(card, "attachment", card_attachment.id)
        dispatch_after_commit(
            CardAttachmentActivityTask.card_attachment_name_changed, user, project, card, old_name, card_attachment,
        )
        dispatch_after_commit(CardAttachmentBotTask.card_attachment_name_changed, user, project, card, card_attachment)

        return True

    @guard_card_app_mutation
    @card_change_transaction
    def delete(
        self,
        user: User,
        project: TProjectParam | None,
        card: TCardParam | None,
        card_attachment: TAttachmentParam | None,
    ) -> bool | None:
        params = InfraHelper.get_records_with_foreign_by_params(
            (Project, project), (Card, card), (CardAttachment, card_attachment)
        )
        if not params:
            return None
        project, card, card_attachment = params

        docling_metadata = self._get_service(DoclingMetadataService)
        with DbSession.atomic():
            docling_metadata.delete_document_by_attachment_uid(CardMetadata, card, card_attachment.get_uid())
            self.repo.card_attachment.delete(card_attachment)
            self.repo.card_attachment.reoder_after_delete(card, card_attachment.order)
        docling_metadata.publish_update(CardMetadata, card, SocketTopic.BoardCard)

        dispatch_after_commit(CardAttachmentPublisher.deleted, card, card_attachment)
        self._mark_card_changed_for_unread(card, "attachment")
        dispatch_after_commit(CardAttachmentActivityTask.card_attachment_deleted, user, project, card, card_attachment)
        dispatch_after_commit(CardAttachmentBotTask.card_attachment_deleted, user, project, card, card_attachment)

        return True

    def get_delete_impact(self, card: Card, card_attachment: CardAttachment) -> dict[str, Any]:
        """Inspect card description and comments referencing this attachment before deletion."""
        from ...models import CardComment, CardContentBlock

        attachment_uid = card_attachment.get_uid()
        stored_filename = card_attachment.file.filename if card_attachment.file else ""
        expected_url = card_attachment.file.path if card_attachment.file else ""

        def _count_refs(text: str | None) -> int:
            if not text:
                return 0
            count = 0
            if expected_url and expected_url in text:
                count += text.count(expected_url)
            elif stored_filename and stored_filename in text:
                count += text.count(stored_filename)
            return count

        description_references = 0
        with DbSession.use(readonly=True) as db:
            blocks = db.exec(
                SqlBuilder.select.table(CardContentBlock).where(
                    (CardContentBlock.card_id == card.id) & (CardContentBlock.block_type == "rich_text")
                )
            ).all()
            if blocks:
                for block in blocks:
                    payload = block.payload if isinstance(block.payload, dict) else {}
                    description_references += _count_refs(payload.get("text"))
            elif card.description and card.description.content:
                description_references += _count_refs(card.description.content)

            comments = db.exec(
                SqlBuilder.select.table(CardComment).where(
                    (CardComment.card_id == card.id) & CardComment.column("deleted_at").is_(None)
                )
            ).all()

            user_ids = {c.user_id for c in comments if c.user_id is not None}
            bot_ids = {c.bot_id for c in comments if c.bot_id is not None}
            users_by_id: dict[Any, User] = {}
            bots_by_id: dict[Any, Bot] = {}
            if user_ids:
                for u in db.exec(SqlBuilder.select.table(User).where(User.id.in_(user_ids))).all():
                    users_by_id[u.id] = u
            if bot_ids:
                for b in db.exec(SqlBuilder.select.table(Bot).where(Bot.id.in_(bot_ids))).all():
                    bots_by_id[b.id] = b

        comment_references: list[dict[str, Any]] = []
        image_anchor_count = 0
        for comment in comments:
            body_text = comment.content.content if comment.content else ""
            has_body_ref = _count_refs(body_text) > 0
            anchor = comment.anchor if isinstance(comment.anchor, dict) else None
            has_anchor_ref = (
                anchor is not None
                and anchor.get("type") == "ImageRegionSelector"
                and isinstance(anchor.get("source"), dict)
                and anchor["source"].get("type") == "card_attachment"
                and anchor["source"].get("attachment_uid") == attachment_uid
            )
            if not has_body_ref and not has_anchor_ref:
                continue
            if has_anchor_ref:
                image_anchor_count += 1
            author_name = "Unknown"
            if comment.user_id and comment.user_id in users_by_id:
                u = users_by_id[comment.user_id]
                author_name = f"{u.firstname or ''} {u.lastname or ''}".strip() or u.username or "User"
            elif comment.bot_id and comment.bot_id in bots_by_id:
                author_name = bots_by_id[comment.bot_id].name or "Bot"
            preview = " ".join((body_text or "").split())[:120]
            via = "both" if (has_body_ref and has_anchor_ref) else ("image_anchor" if has_anchor_ref else "body")
            comment_references.append(
                {
                    "comment_uid": comment.get_uid(),
                    "author_name": author_name,
                    "preview": preview,
                    "via": via,
                }
            )

        total_references = description_references + len(comment_references)
        return {
            "attachment_uid": attachment_uid,
            "attachment_name": card_attachment.name,
            "referenced": total_references > 0,
            "total_references": total_references,
            "description_references": description_references,
            "comment_references": comment_references,
            "image_anchor_count": image_anchor_count,
        }

    def list_deleted_by_card(self, card: TCardParam, limit: int = 50) -> list[dict[str, Any]]:
        """List soft-deleted attachments on a card that can be restored."""
        card_record = InfraHelper.get_by_id_like(Card, card)
        if not card_record:
            return []
        with DbSession.use(readonly=True) as db:
            rows = db.exec(
                SqlBuilder.select.table(CardAttachment, with_deleted=True)
                .where(
                    (CardAttachment.card_id == card_record.id)
                    & CardAttachment.column("deleted_at").is_not(None)
                    & CardAttachment.column("replaced_by_id").is_(None)
                )
                .order_by(CardAttachment.column("deleted_at").desc())
                .limit(limit)
            ).all()
        items: list[dict[str, Any]] = []
        for row in rows:
            item = row.api_response()
            item["deleted_at"] = row.deleted_at.isoformat() if row.deleted_at else None
            items.append(item)
        return items

    @guard_card_app_mutation
    @card_change_transaction
    def restore(
        self,
        user: User,
        project: TProjectParam | None,
        card: TCardParam | None,
        attachment_uid: str,
    ) -> CardAttachment | None:
        """Restore a soft-deleted card attachment preserving its original UID, URL, and comment links."""
        params = InfraHelper.get_records_with_foreign_by_params((Project, project), (Card, card))
        if not params:
            return None
        project, card = params

        attachment_id = InfraHelper.convert_id(attachment_uid)
        with DbSession.use(readonly=False) as db:
            card_attachment = db.exec(
                SqlBuilder.select.table(CardAttachment, with_deleted=True).where(
                    (CardAttachment.id == attachment_id)
                    & (CardAttachment.card_id == card.id)
                    & CardAttachment.column("deleted_at").is_not(None)
                    & CardAttachment.column("replaced_by_id").is_(None)
                )
            ).first()
            if not card_attachment:
                return None

        with DbSession.atomic():
            card_attachment.deleted_at = None
            card_attachment.order = self.repo.card_attachment.get_next_order(card)
            self.repo.card_attachment.update(card_attachment)

        dispatch_after_commit(CardAttachmentPublisher.uploaded, user, card, card_attachment)
        self._mark_card_changed_for_unread(card, "attachment", card_attachment.id)
        return card_attachment

    def _queue_docling_index_task(self, card_attachment: CardAttachment) -> None:
        document = self._get_service(DoclingMetadataService).get_document_by_attachment_uid(
            CardMetadata, InfraHelper.get_by_id_like(Card, card_attachment.card_id), card_attachment.get_uid()
        )
        args, kwargs = TaskParameters(
            dumps(
                {
                    "attachment_uid": card_attachment.get_uid(),
                    "generation": document.get("generation") if document else None,
                }
            )
        ).pack()
        # Native transaction hook prevents queue delivery before the attachment commit.
        with DbSession.atomic() as db:
            db.after_commit(
                lambda: Broker.celery.send_task(DOCLING_INDEX_CARD_ATTACHMENT_TASK, args=args, kwargs=kwargs)
            )
