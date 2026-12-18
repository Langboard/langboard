"""Bounded current card content; read permission never grants execution authority."""

from ...core.db import DbSession, EditorContentModel, SqlBuilder
from ...core.security.CollaborationChannel import CollaborationChannel
from ...core.types import SnowflakeID
from ..models import (
    AppConnection,
    AppDefinition,
    BoardAppBinding,
    Card,
    Project,
    ProjectColumn,
    ProjectRole,
    User,
)
from .AppCardDescription import description_revision
from .AppCardScope import open_submission, require_app_card_scope
from .AppConnectionAuthentication import authenticate_connection_credential
from .AppExecutionGrant import AppExecutionCredentialDenied
from .AppGovernance import (
    AppGovernanceDenied,
    _current,
    lock_policy_mutation,
    require_connection_access,
    require_current_project_policy,
)
from .DomainService import DomainService
from .ExecutionGeneration import execution_generations


def list_app_board_cards(token, project_id, *, status="open", limit=20):
    """List bounded visible cards and columns on one bound board under cards.read consent."""
    if status not in ("open", "all"):
        raise ValueError("status must be 'open' or 'all'")
    if type(limit) is not int or not 1 <= limit <= 50:
        raise ValueError("limit must be between 1 and 50")
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        try:
            principal = authenticate_connection_credential(token)
        except AppGovernanceDenied as exc:
            raise AppExecutionCredentialDenied() from exc

        project = _current(db, Project, project_id)
        connection = _current(db, AppConnection, principal.connection_id)
        actor = _current(db, User, principal.owner_id)
        if any(row is None for row in (project, connection, actor)):
            raise AppGovernanceDenied()

        definition = db.exec(
            SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == principal.app_key).with_for_update()
        ).first()
        binding = db.exec(
            SqlBuilder.select.table(BoardAppBinding)
            .where(BoardAppBinding.project_id == project.id, BoardAppBinding.app_key == principal.app_key)
            .with_for_update()
        ).first()
        if (
            definition is None
            or not definition.is_enabled
            or binding is None
            or binding.state != "enabled"
            or not {"cards.read", "resources.read"}.issubset(definition.declaration.get("capabilities", []))
            or not {"cards.read", "resources.read"}.issubset(binding.granted_capabilities)
        ):
            raise AppGovernanceDenied()

        if open_submission(definition, binding, "cards.read"):
            require_current_project_policy(db, project)
            allowed_visibilities = ("SHARED",)
        else:
            require_connection_access(db, actor, project, connection, unattended=True)
            role = db.exec(
                SqlBuilder.select.table(ProjectRole).where(
                    ProjectRole.project_id == project.id, ProjectRole.user_id == actor.id
                )
            ).first()
            if project.owner_id != actor.id and (role is None or not role.is_granted("read")):
                raise AppGovernanceDenied()
            try:
                can_internal = bool(DomainService().card._resolve_internal_access(actor))
            except Exception:
                can_internal = False
            allowed_visibilities = ("SHARED", "INTERNAL") if can_internal else ("SHARED",)

        columns = db.exec(
            SqlBuilder.select.table(ProjectColumn)
            .where(ProjectColumn.project_id == project.id, ProjectColumn.deleted_at.is_(None))
            .order_by(ProjectColumn.order.asc(), ProjectColumn.id.asc())
        ).all()

        card_query = SqlBuilder.select.table(Card).where(
            Card.project_id == project.id,
            Card.deleted_at.is_(None),
            Card.visibility.in_(allowed_visibilities),
        )
        if status == "open":
            card_query = card_query.where(Card.archived_at.is_(None))
        cards = db.exec(card_query.order_by(Card.order.asc(), Card.id.desc()).limit(limit)).all()

        return {
            "schema_version": 1,
            "board_uid": project.get_uid(),
            "board_title": project.title,
            "status": status,
            "columns": [
                {"uid": col.get_uid(), "name": col.name, "order": col.order}
                for col in columns
            ],
            "cards": [
                {
                    "uid": row.get_uid(),
                    "card_uid": row.get_uid(),
                    "title": row.title,
                    "column_uid": row.project_column_id.to_short_code(),
                    "priority": row.priority,
                    "visibility": row.visibility,
                    "deadline_at": row.deadline_at.isoformat() if row.deadline_at else None,
                    "archived": row.archived_at is not None,
                    "card_revision": row.last_change_seq,
                }
                for row in cards
            ],
            "source": {
                "app_key": principal.app_key,
                "connection_uid": SnowflakeID(principal.connection_id).to_short_code(),
            },
            "binding_revision": binding.edit_revision(),
        }


def create_app_card_comment(token, project_id, card_id, *, body):
    """Post a comment on one app-scoped card under explicit cards.create consent."""
    cleaned = body.strip() if isinstance(body, str) else ""
    if not cleaned or len(cleaned) > 8000:
        raise ValueError("Comment body must be 1-8000 characters")
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        try:
            principal = authenticate_connection_credential(token)
        except AppGovernanceDenied as exc:
            raise AppExecutionCredentialDenied() from exc
        card, _owner, _selection, binding, _resources = require_app_card_scope(
            db, principal, project_id, card_id, capability="cards.create", role_action="write"
        )
        actor = _current(db, User, principal.owner_id)
        if actor is None:
            raise AppGovernanceDenied()
        created = DomainService().card_comment.create(
            actor,
            card.project_id.to_short_code(),
            card.get_uid(),
            EditorContentModel(content=cleaned),
            None,
            channel=CollaborationChannel.Api,
        )
        if not created:
            raise AppGovernanceDenied()
        return {
            "schema_version": 1,
            "board_uid": card.project_id.to_short_code(),
            "card_uid": card.get_uid(),
            "comment": {
                "uid": created.get_uid(),
                "content": cleaned,
            },
            "source": {
                "app_key": principal.app_key,
                "connection_uid": SnowflakeID(principal.connection_id).to_short_code(),
            },
            "binding_revision": binding.edit_revision(),
        }


def read_app_card(token, project_id, card_id, *, offset=0, limit=16000):
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 16000:
        raise ValueError("Invalid card content window")
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        try:
            principal = authenticate_connection_credential(token)
        except AppGovernanceDenied as exc:
            raise AppExecutionCredentialDenied() from exc
        card, owner, selection, binding, resources = require_app_card_scope(
            db, principal, project_id, card_id, capability="cards.read", role_action="read"
        )
        content = card.description.content
        end = offset + limit
        return {
            "schema_version": 1,
            "board_uid": card.project_id.to_short_code(),
            "card_uid": card.get_uid(),
            "title": card.title,
            "card_revision": card.last_change_seq,
            "execution_generation": execution_generations([card_id]).get(int(card_id), 0),
            "description": {"content": content[offset:end], "format": "markdown",
                            "total_chars": len(content), "next_offset": end if end < len(content) else None,
                            "revision": description_revision(content)},
            "source": {"app_key": principal.app_key, "connection_uid": SnowflakeID(principal.connection_id).to_short_code()},
            "ownership_revision": owner.revision,
            "selection_revision": selection.revision,
            "binding_revision": binding.edit_revision(),
            "resources": [{"resource_uid": row.get_uid(), "resource_type": row.resource_type,
                           "external_resource_id": row.external_resource_id,
                           "access_revision": row.access_revision} for row in sorted(resources, key=lambda row: row.get_uid())],
        }
