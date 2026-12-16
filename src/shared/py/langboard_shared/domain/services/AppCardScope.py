"""Current app ownership, consent and selected-resource boundary for native cards."""

from sqlalchemy import or_
from ...core.db import SqlBuilder
from ...core.types import SnowflakeID
from ..models import (
    AppConnection,
    AppDefinition,
    AppResourceBinding,
    BoardAppBinding,
    Card,
    CardAppOwnership,
    CardAppResourceSelection,
    Project,
    ProjectRole,
    User,
)
from .AppConnectionAuthentication import _identity_hash
from .AppGovernance import (
    AppGovernanceDenied,
    _current,
    require_connection_access,
    require_current_project_policy,
)
from .DomainService import DomainService


def open_submission(definition, binding, capability):
    """True when every active account may submit this app's cards to the board.

    The board's own grant takes the place of board rights for the cards a
    connection submits there: the submitter is neither a board member nor an
    employee, and the card body may stay internal to the instance.
    """
    required = {capability, "resources.read"}
    return (
        definition is not None
        and binding is not None
        and definition.is_enabled
        and binding.state == "enabled"
        and binding.submission_scope == "users"
        and required.issubset(definition.declaration.get("capabilities", []))
        and required.issubset(binding.granted_capabilities)
    )


def require_app_card_scope(
    db, principal, project_id, card_id, *, capability, role_action, allow_archived=False, unattended=True
):
    project = _current(db, Project, project_id)
    card = _current(db, Card, card_id)
    connection = _current(db, AppConnection, principal.connection_id)
    actor = _current(db, User, principal.owner_id)
    if (
        any(row is None for row in (project, card, connection, actor))
        or card.project_id != project.id
        or card.deleted_at
        or (card.archived_at and not allow_archived)
        or card.source_type
    ):
        raise AppGovernanceDenied()
    owner = db.exec(
        SqlBuilder.select.table(CardAppOwnership).where(CardAppOwnership.card_id == card.id).with_for_update()
    ).first()
    selection = db.exec(
        SqlBuilder.select.table(CardAppResourceSelection)
        .where(CardAppResourceSelection.card_id == card.id, CardAppResourceSelection.app_key == principal.app_key)
        .with_for_update()
    ).first()
    definition = db.exec(
        SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == principal.app_key).with_for_update()
    ).first()
    binding = db.exec(
        SqlBuilder.select.table(BoardAppBinding)
        .where(BoardAppBinding.project_id == project.id, BoardAppBinding.app_key == principal.app_key)
        .with_for_update()
    ).first()
    if open_submission(definition, binding, capability):
        require_current_project_policy(db, project)
    else:
        require_connection_access(db, actor, project, connection, unattended=unattended)
        role = db.exec(
            SqlBuilder.select.table(ProjectRole).where(
                ProjectRole.project_id == project.id, ProjectRole.user_id == actor.id
            )
        ).first()
        if project.owner_id != actor.id and (role is None or not role.is_granted(role_action)):
            raise AppGovernanceDenied()
        if card.visibility == "INTERNAL" and not DomainService().card._resolve_internal_access(actor):
            raise AppGovernanceDenied()
    # An open board still never lends a person's private card to the app.
    if card.visibility not in ("SHARED", "INTERNAL"):
        raise AppGovernanceDenied()
    if (
        owner is None
        or owner.app_key != principal.app_key
        or selection is None
        or selection.connection_id != connection.id
        or not selection.resource_uids
        or definition is None
        or not definition.is_enabled
        or binding is None
        or binding.state != "enabled"
        or not {capability, "resources.read"}.issubset(definition.declaration.get("capabilities", []))
        or not {capability, "resources.read"}.issubset(binding.granted_capabilities)
    ):
        raise AppGovernanceDenied()

    resources = db.exec(
        SqlBuilder.select.table(AppResourceBinding)
        .where(
            AppResourceBinding.id.in_([SnowflakeID.from_short_code(uid) for uid in selection.resource_uids]),
            AppResourceBinding.connection_id == connection.id,
            AppResourceBinding.board_binding_id == binding.id,
            AppResourceBinding.is_selected == True,  # noqa: E712
            AppResourceBinding.access_state == "granted",
            or_(
                AppResourceBinding.identity_hash == "",
                AppResourceBinding.identity_hash == _identity_hash(db, connection, definition=definition),
            ),
            AppResourceBinding.resource_type.in_(definition.declaration.get("resource_types", [])),
        )
        .with_for_update()
    ).all()
    if {r.get_uid() for r in resources} != set(selection.resource_uids):
        raise AppGovernanceDenied()
    return card, owner, selection, binding, resources
