"""Explicit inbound service identities and board resource consent for approved apps."""

import re
from datetime import timedelta
from hashlib import sha256
from secrets import token_urlsafe
from sqlalchemy import or_, update
from ...core.db import DbSession, SqlBuilder
from ...core.types import SafeDateTime, SnowflakeID
from ...publishers import AppSettingPublisher
from ..models import (
    AppConnection,
    AppConnectionCredential,
    AppDefinition,
    AppMcpConsent,
    AppResourceBinding,
    BoardAppBinding,
    Project,
    ProjectColumn,
    WorkflowStageDefinition,
)
from ..models.ProjectRole import ProjectRoleAction
from .AppConnectionAuthentication import _identity_hash, _manage, is_native_inbound_connection
from .AppGovernance import (
    AppGovernanceDenied,
    _actor,
    _authorize,
    _current,
    current_policy,
    lock_policy_mutation,
    require_connection_access,
    require_current_project_policy,
)
from .AppManifest import APP_MANIFESTS
from .AppRegistry import AppRegistryConflict


APP_SESSION_BOARD_LIMIT = 100


def _definition(db, key, revision, *, revocation=False):
    # Built-in provider identities must continue through their verified adapters.
    if key in APP_MANIFESTS:
        raise AppGovernanceDenied()
    row = db.exec(SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == key).with_for_update()).first()
    if row is None or (not revocation and not row.is_enabled):
        raise AppGovernanceDenied()
    if row.edit_revision() != revision:
        raise AppRegistryConflict()
    return row


def create_inbound_connection(actor, key, app_revision, organization_id=None):
    """Register a host credential principal, not an authenticated upstream account.

    No destination, credential reference, upstream identity or grants are accepted.
    Personal credentials remain owned by the caller even for instance admins.
    """
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        actor = _actor(db, actor)
        if organization_id is not None:
            _authorize(db, actor, organization_id)
        if current_policy(db, organization_id)["effective_mode"] == "disabled":
            raise AppGovernanceDenied()
        _definition(db, key, app_revision)
        connection = AppConnection(
            app_key=key,
            owner_id=actor.id,
            organization_id=organization_id,
            ownership="organization" if organization_id is not None else "personal",
            state="connected",
        )
        db.insert(connection)
        # Receipts must use the same persisted timestamp representation as later
        # listing, credential issuance and concurrency checks.
        connection = _current(db, AppConnection, connection.id)
        db.after_commit(AppSettingPublisher.apps_changed)
        return {
            "connection_uid": connection.get_uid(),
            "ownership": connection.ownership,
            "state": connection.state,
            "revision": _identity_hash(db, connection),
        }


def disconnect_inbound_connection(actor, connection_id, expected_revision):
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        connection = _current(db, AppConnection, connection_id)
        if connection is None or not is_native_inbound_connection(connection):
            raise AppGovernanceDenied()
        _manage(db, actor, connection)
        if _identity_hash(db, connection) != expected_revision:
            raise AppRegistryConflict()
        connection.state = "disconnected"
        db.update(connection)
        db.exec(
            update(AppConnectionCredential)
            .where(
                AppConnectionCredential.connection_id == connection.id,
                AppConnectionCredential.revoked_at.is_(None),
            )
            .values(revoked_at=SafeDateTime.now())
        )
        consent = db.exec(
            SqlBuilder.select.table(AppMcpConsent)
            .where(
                AppMcpConsent.connection_id == connection.id,
            )
            .with_for_update()
        ).first()
        if consent is not None and consent.scope_tools:
            consent.scope_tools = {}
            consent.revision += 1
            db.update(consent)
        # Refresh the ORM identity map after db.update's in-memory UTC timestamp.
        connection = db.exec(
            SqlBuilder.select.table(AppConnection)
            .where(AppConnection.id == connection.id)
            .execution_options(populate_existing=True)
        ).first()
        db.after_commit(AppSettingPublisher.apps_changed)
        return {
            "connection_uid": connection.get_uid(),
            "state": connection.state,
            "revision": _identity_hash(db, connection),
        }


def list_inbound_connections(actor, key, *, organization_id=None, after_id=None, limit=25):
    """Recover management receipts in one explicit ownership scope, even after disable."""
    if type(limit) is not int or not 1 <= limit <= 50:
        raise ValueError("Connection page limit must be 1 to 50")
    if key in APP_MANIFESTS:
        raise AppGovernanceDenied()
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        actor = _actor(db, actor)
        statement = SqlBuilder.select.table(AppConnection).where(AppConnection.app_key == key)
        if organization_id is None:
            statement = statement.where(AppConnection.ownership == "personal", AppConnection.owner_id == actor.id)
        else:
            _authorize(db, actor, organization_id)
            statement = statement.where(
                AppConnection.ownership == "organization", AppConnection.organization_id == organization_id
            )
        statement = statement.where(
            AppConnection.credential_reference.is_(None),
            AppConnection.instance_url == "",
            AppConnection.external_account_id == "",
        )
        if after_id is not None:
            statement = statement.where(AppConnection.id > after_id)
        rows = db.exec(statement.order_by(AppConnection.id).limit(limit + 1)).all()
        page = rows[:limit]
        definition = db.exec(SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == key)).first()
        return {
            "items": [
                {
                    "connection_uid": row.get_uid(),
                    "ownership": row.ownership,
                    "state": row.state,
                    "revision": _identity_hash(db, row, definition=definition),
                }
                for row in page
            ],
            "next_cursor": page[-1].get_uid() if len(rows) > limit else None,
        }


def list_inbound_resources(service, actor, project_uid, key, connection_id, *, after_id=None, limit=25):
    """Read management receipts without granting upstream access or hiding revocation state."""
    if type(limit) is not int or not 1 <= limit <= 50 or key in APP_MANIFESTS:
        raise ValueError("Invalid resource page")
    with DbSession.atomic() as db:
        board = service._authorized_app_board(actor, project_uid, ProjectRoleAction.Update, revocation=True)
        if board is None:
            raise AppGovernanceDenied()
        definition = db.exec(SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == key)).first()
        connection = _current(db, AppConnection, connection_id)
        if definition is None or connection is None or connection.app_key != key:
            raise AppGovernanceDenied()
        _manage(db, actor, connection)
        binding = db.exec(
            SqlBuilder.select.table(BoardAppBinding).where(
                BoardAppBinding.project_id == board.id,
                BoardAppBinding.app_key == key,
            )
        ).first()
        if binding is None:
            raise AppGovernanceDenied()
        statement = SqlBuilder.select.table(AppResourceBinding).where(
            AppResourceBinding.board_binding_id == binding.id,
            AppResourceBinding.connection_id == connection.id,
        )
        if after_id is not None:
            statement = statement.where(AppResourceBinding.id > after_id)
        rows = db.exec(statement.order_by(AppResourceBinding.id).limit(limit + 1)).all()
        page = rows[:limit]
        return {
            "app_revision": definition.edit_revision(),
            "binding_uid": binding.get_uid(),
            "binding_revision": binding.edit_revision(),
            "resource_types": definition.declaration.get("resource_types", []),
            "items": [
                {
                    "resource_uid": row.get_uid(),
                    "resource_type": row.resource_type,
                    "external_resource_id": row.external_resource_id,
                    "selected": row.is_selected,
                    "access_state": row.access_state,
                    "access_revision": row.access_revision,
                }
                for row in page
            ],
            "next_cursor": page[-1].get_uid() if len(rows) > limit else None,
        }


def select_inbound_resource(
    service,
    actor,
    project_uid,
    key,
    app_revision,
    binding_uid,
    expected_revision,
    connection_id,
    resource_type,
    external_id,
    selected=True,
    expected_access_revision=None,
):
    """The board manager and connection manager explicitly approve one identity.

    Serialize on the board/binding. Replays retain a resource UID and do not
    increment its access generation. Removing selection revokes cached authority.
    """
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        board = service._authorized_app_board(
            actor, project_uid, ProjectRoleAction.Update, lock=True, revocation=not selected
        )
        if board is None:
            raise AppGovernanceDenied()
        definition = _definition(db, key, app_revision, revocation=not selected)
        if selected and resource_type not in definition.declaration.get("resource_types", []):
            raise ValueError("Resource type is not declared")
        binding = db.exec(
            SqlBuilder.select.table(BoardAppBinding)
            .where(
                BoardAppBinding.project_id == board.id,
                BoardAppBinding.app_key == key,
            )
            .with_for_update()
        ).first()
        if binding is None or binding.get_uid() != binding_uid:
            raise AppGovernanceDenied()
        if binding.edit_revision() != expected_revision:
            raise AppRegistryConflict()
        connection = _current(db, AppConnection, connection_id)
        if connection is None or connection.app_key != key:
            raise AppGovernanceDenied()
        _manage(db, actor, connection)
        # Provider resources require their verified adapter; inbound consent cannot grant them.
        # Existing selections remain withdrawable after a connection changes.
        if selected and not is_native_inbound_connection(connection):
            raise AppGovernanceDenied()
        if selected:
            require_connection_access(db, actor, board, connection)
        resource = db.exec(
            SqlBuilder.select.table(AppResourceBinding)
            .where(
                AppResourceBinding.board_binding_id == binding.id,
                AppResourceBinding.connection_id == connection.id,
                AppResourceBinding.resource_type == resource_type,
                AppResourceBinding.external_resource_id == external_id,
            )
            .with_for_update()
        ).first()
        identity = _identity_hash(db, connection, definition=definition) if selected else ""
        if resource is None:
            if expected_access_revision is not None:
                raise AppRegistryConflict()
            if not selected:
                raise ValueError("Resource is not selected")
            resource = AppResourceBinding(
                board_binding_id=binding.id,
                connection_id=connection.id,
                resource_type=resource_type,
                external_resource_id=external_id,
                access_state="granted",
                is_selected=True,
                access_revision=1,
                identity_hash=identity,
            )
            db.insert(resource)
        else:
            if resource.access_revision != expected_access_revision:
                raise AppRegistryConflict()
            if (
                resource.is_selected != selected
                or resource.access_state != ("granted" if selected else "revoked")
                or resource.identity_hash != identity
            ):
                resource.is_selected = selected
                resource.access_state = "granted" if selected else "revoked"
                resource.identity_hash = identity
                resource.access_revision += 1
                db.update(resource)
        db.after_commit(AppSettingPublisher.apps_changed)
        return {
            "resource_uid": resource.get_uid(),
            "selected": resource.is_selected,
            "access_state": resource.access_state,
            "access_revision": resource.access_revision,
            "binding_revision": binding.edit_revision(),
        }


def _granted_resources(db, binding, connection, definition):
    """Selected resources of one connection on one board that card creation accepts."""
    statement = SqlBuilder.select.table(AppResourceBinding).where(
        AppResourceBinding.board_binding_id == binding.id,
        AppResourceBinding.connection_id == connection.id,
        AppResourceBinding.is_selected == True,  # noqa: E712
        AppResourceBinding.access_state == "granted",
        or_(
            AppResourceBinding.identity_hash == "",
            AppResourceBinding.identity_hash == _identity_hash(db, connection, definition=definition),
        ),
        AppResourceBinding.resource_type.in_(definition.declaration.get("resource_types", [])),
    )
    return db.exec(statement.order_by(AppResourceBinding.id)).all()


def _takes_cards(db, binding, project):
    """Card creation lands in the column the binding maps to the backlog stage.

    A board without such a column of its own refuses every card, open or not.
    """
    column = db.exec(
        SqlBuilder.select.table(ProjectColumn).where(
            ProjectColumn.id == SnowflakeID.from_short_code(binding.workflow_mapping.get("backlog", ""))
        )
    ).first()
    return (
        column is not None
        and column.project_id == project.id
        and not column.deleted_at
        and not column.is_archive
        and column.workflow_stage == "backlog"
    )


def _submission_boards(db, actor, definition, connection):
    """Name every board where this account's connection may create the app's cards.

    A board opened to every active account is named without board rights. Any
    other board needs the rights that unattended card creation checks, and a
    resource the board managers already selected for this connection. Each
    entry names the capabilities the board grants the app, so a client can
    tell which of its requests the board would accept. A board that has not
    mapped the backlog stage to one of its columns is left out: card creation
    lands there, so such a board refuses every card.
    """
    from .DomainService import DomainService

    stage = db.exec(
        SqlBuilder.select.table(WorkflowStageDefinition).where(WorkflowStageDefinition.key == "backlog")
    ).first()
    if stage is None or not stage.is_builtin or not stage.is_active:
        return []
    rows = db.exec(
        SqlBuilder.select.tables(BoardAppBinding, Project)
        .join(Project, Project.id == BoardAppBinding.project_id)
        .where(
            BoardAppBinding.app_key == definition.key,
            BoardAppBinding.state == "enabled",
            Project.deleted_at.is_(None),
        )
        .order_by(Project.id)
        .limit(APP_SESSION_BOARD_LIMIT)
    ).all()
    service = DomainService()
    boards = []
    try:
        for binding, project in rows:
            granted = sorted(set(binding.granted_capabilities) & set(definition.declaration.get("capabilities", [])))
            # Creating a card needs these two grants everywhere, so a board
            # without them cannot take this connection's cards at all.
            if not {"cards.create", "resources.read"}.issubset(granted):
                continue
            if not _takes_cards(db, binding, project):
                continue
            opened = binding.submission_scope == "users"
            try:
                require_current_project_policy(db, project)
                if not opened:
                    require_connection_access(db, actor, project, connection, unattended=True, for_update=False)
                    if (
                        service.workflow_stage._authorized_app_board(actor, project.id, ProjectRoleAction.CardUpdate)
                        is None
                    ):
                        continue
            except AppGovernanceDenied:
                continue
            resources = _granted_resources(db, binding, connection, definition)
            if not opened and not resources:
                continue
            boards.append(
                {
                    "uid": project.get_uid(),
                    "title": project.title,
                    "submission_scope": binding.submission_scope,
                    "capabilities": granted,
                    "card_types": sorted(definition.declaration.get("card_lifecycle", {})),
                    "resource_types": list(definition.declaration.get("resource_types", [])),
                    "resources": [
                        {
                            "uid": resource.get_uid(),
                            "type": resource.resource_type,
                            "external_id": resource.external_resource_id,
                        }
                        for resource in resources
                    ],
                }
            )
    finally:
        service.close()
    return boards


def open_app_session(actor, app_key, *, expires_in_seconds=3600):
    """Join the signed-in account to an installed app for one client session.

    The account's connected personal connection is reused; a connection that was
    disconnected or revoked is left behind and a new one takes its place. The
    credential is returned once and is never stored in its clear form.
    """
    if not isinstance(app_key, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,31}", app_key):
        raise ValueError("Invalid app key")
    if type(expires_in_seconds) is not int or not 60 <= expires_in_seconds <= 86400:
        raise ValueError("Credential lifetime must be 60 to 86400 seconds")
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        actor = _actor(db, actor)
        if current_policy(db, None)["effective_mode"] == "disabled":
            raise AppGovernanceDenied()
        # Built-in provider identities must continue through their verified adapters.
        if app_key in APP_MANIFESTS:
            raise AppGovernanceDenied()
        definition = db.exec(
            SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == app_key).with_for_update()
        ).first()
        if definition is None or not definition.is_enabled:
            raise AppGovernanceDenied()
        connection = db.exec(
            SqlBuilder.select.table(AppConnection)
            .where(
                AppConnection.app_key == app_key,
                AppConnection.ownership == "personal",
                AppConnection.owner_id == actor.id,
                AppConnection.state == "connected",
                AppConnection.credential_reference.is_(None),
                AppConnection.instance_url == "",
                AppConnection.external_account_id == "",
            )
            .with_for_update()
        ).first()
        if connection is None:
            connection = AppConnection(
                app_key=app_key, owner_id=actor.id, organization_id=None, ownership="personal", state="connected"
            )
            db.insert(connection)
            # Receipts must use the same persisted timestamp representation as
            # later listing, credential issuance and concurrency checks.
            connection = _current(db, AppConnection, connection.id)
            db.after_commit(AppSettingPublisher.apps_changed)
        token = "lbac_" + token_urlsafe(32)
        credential = AppConnectionCredential(
            connection_id=connection.id,
            issued_by=actor.id,
            token_hash=sha256(token.encode()).hexdigest(),
            identity_hash=_identity_hash(db, connection, definition=definition),
            expires_at=SafeDateTime.now() + timedelta(seconds=expires_in_seconds),
        )
        db.insert(credential)
        boards = _submission_boards(db, actor, definition, connection)
        return {
            "app": {
                "key": definition.key,
                "name": definition.declaration.get("name") or definition.key,
                "version": definition.declaration.get("version"),
            },
            "connection": {"uid": connection.get_uid(), "state": connection.state},
            "credential": {"token": token, "expires_at": credential.expires_at.isoformat()},
            "boards": boards,
        }
