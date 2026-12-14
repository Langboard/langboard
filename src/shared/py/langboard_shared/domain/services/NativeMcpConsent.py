"""Primary database authority for incoming, user-owned native MCP grants."""

from sqlalchemy import and_, or_, select, update
from ...core.db import DbSession, SqlBuilder
from ..models import NativeMcpBoardConsent, NativeMcpConnection, Project, ProjectAssignedUser, ProjectRole, User
from ..models.ProjectRole import ProjectRoleAction
from .AppGovernance import AppGovernanceConflict, AppGovernanceDenied, lock_policy_mutation


SCOPES = ("read", "write")


def _current_user(db, actor, *, for_update=False):
    statement = SqlBuilder.select.table(User).where(User.id == actor.id).execution_options(populate_existing=True)
    if for_update:
        statement = statement.with_for_update()
    user = db.exec(statement).first()
    if user is None or user.deleted_at or not user.activated_at:
        raise AppGovernanceDenied()
    return user


def positively_internal(actor):
    from .DomainService import DomainService

    with DbSession.use(readonly=False) as db:
        user = _current_user(db, actor)
    service = DomainService()
    try:
        return service.scim_provisioning.classify_members([user.id]).get(user.get_uid()) == "internal"
    finally:
        service.close()


def connect_native_client(actor, client_id):
    """Only called after full token verification and active linked-user resolution."""
    if not isinstance(client_id, str) or not client_id.strip():
        raise AppGovernanceDenied()
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        user = _current_user(db, actor, for_update=True)
        connection = db.exec(
            SqlBuilder.select.table(NativeMcpConnection).where(
                NativeMcpConnection.user_id == user.id, NativeMcpConnection.client_id == client_id
            )
        ).first()
        if connection is None:
            connection = NativeMcpConnection(user_id=user.id, client_id=client_id)
            db.insert(connection)
        return connection


def list_native_connections(actor):
    with DbSession.use(readonly=False) as db:
        user = _current_user(db, actor)
        return [
            {"uid": row.get_uid(), "client_id": row.client_id}
            for row in db.exec(
                SqlBuilder.select.table(NativeMcpConnection)
                .where(NativeMcpConnection.user_id == user.id)
                .order_by(NativeMcpConnection.id)
            ).all()
        ]


def available_board_scopes(db, actor, project_id):
    user = _current_user(db, actor)
    project = db.exec(
        SqlBuilder.select.table(Project)
        .where(Project.id == project_id, Project.deleted_at.is_(None))
        .execution_options(populate_existing=True)
    ).first()
    if project is None:
        return []
    member = db.exec(
        SqlBuilder.select.table(ProjectAssignedUser)
        .where(ProjectAssignedUser.project_id == project.id, ProjectAssignedUser.user_id == user.id)
        .execution_options(populate_existing=True)
    ).first()
    # An instance administrator must still be a current board member.
    if not member and project.owner_id != user.id:
        return []
    if project.owner_id == user.id or user.is_admin:
        return list(SCOPES)
    role = db.exec(
        SqlBuilder.select.table(ProjectRole)
        .where(ProjectRole.project_id == project.id, ProjectRole.user_id == user.id)
        .execution_options(populate_existing=True)
    ).first()
    if role is None or not role.is_granted(ProjectRoleAction.Read):
        return []
    return (
        ["read", "write"]
        if any(
            role.is_granted(action)
            for action in (
                ProjectRoleAction.Update,
                ProjectRoleAction.CardWrite,
                ProjectRoleAction.CardUpdate,
                ProjectRoleAction.CardDelete,
            )
        )
        else ["read"]
    )


def _context(db, actor, connection_id, project_id):
    _current_user(db, actor, for_update=True)
    connection = db.exec(
        SqlBuilder.select.table(NativeMcpConnection)
        .where(NativeMcpConnection.id == connection_id, NativeMcpConnection.user_id == actor.id)
        .with_for_update()
    ).first()
    if connection is None:
        raise AppGovernanceDenied()
    row = db.exec(
        SqlBuilder.select.table(NativeMcpBoardConsent)
        .where(NativeMcpBoardConsent.connection_id == connection.id, NativeMcpBoardConsent.project_id == project_id)
        .with_for_update()
    ).first()
    available = available_board_scopes(db, actor, project_id)
    # Owners may inspect and revoke their existing grant even after board access
    # is removed. New grants still require current board authority below.
    if not available and row is None:
        raise AppGovernanceDenied()
    return connection, row, available


def _receipt(connection, project_id, row, available):
    """Report the owner's saved grant separately from current board authority."""
    from ...core.types import SnowflakeID

    state = "pending"
    if row is not None:
        if row.scopes:
            state = "approved" if available else "unavailable"
        else:
            state = "rejected" if row.revision == 1 else "revoked"

    return {
        "connection_uid": connection.get_uid(),
        "project_uid": SnowflakeID(project_id).to_short_code(),
        "revision": row.revision if row else None,
        "scopes": list(row.scopes) if row else [],
        "available_scopes": available,
        "state": state,
        # Native board consent is intentionally board-scoped. Card, resource,
        # and destination scopes are omitted until a caller supplies them.
        "scope_context": {"board_uid": SnowflakeID(project_id).to_short_code()},
    }


def read_native_board_consent(actor, connection_id, project_id):
    with DbSession.atomic() as db:
        connection, row, available = _context(db, actor, connection_id, project_id)
        return _receipt(connection, project_id, row, available)


def save_native_board_consent(actor, connection_id, project_id, scopes, expected_revision):
    if (
        not isinstance(scopes, list)
        or any(scope not in SCOPES for scope in scopes)
        or len(set(scopes)) != len(scopes)
        or (expected_revision is not None and (type(expected_revision) is not int or expected_revision < 1))
    ):
        raise ValueError("Unique read/write scopes and current revision required")
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        connection, row, available = _context(db, actor, connection_id, project_id)
        if (row.revision if row else None) != expected_revision:
            raise AppGovernanceConflict()
        if not set(scopes).issubset(available):
            raise AppGovernanceDenied()
        if row is None:
            row = NativeMcpBoardConsent(connection_id=connection.id, project_id=project_id, scopes=scopes)
            db.insert(row)
        else:
            count = db.exec(
                update(NativeMcpBoardConsent)
                .where(NativeMcpBoardConsent.id == row.id, NativeMcpBoardConsent.revision == expected_revision)
                .values(scopes=list(scopes), revision=expected_revision + 1)
            )
            if count != 1:
                raise AppGovernanceConflict()
            row.scopes = list(scopes)
            row.revision = expected_revision + 1
        return _receipt(connection, project_id, row, available)


def effective_board_ids(actor, connection_id, scope):
    """Membership and roles are reread from the primary on every invocation."""
    from .CardVisibilityPolicy import is_customer_only_audience

    with DbSession.use(readonly=False) as db:
        user = _current_user(db, actor)
        connection = db.exec(
            SqlBuilder.select.table(NativeMcpConnection).where(
                NativeMcpConnection.id == connection_id, NativeMcpConnection.user_id == user.id
            )
        ).first()
        if connection is None:
            raise AppGovernanceDenied()
        if scope not in SCOPES:
            return frozenset()

        board = Project.__table__.c
        consent = NativeMcpBoardConsent.__table__.c
        member = ProjectAssignedUser.__table__.c
        role = ProjectRole.__table__.c
        customer_only = is_customer_only_audience()

        if not customer_only:
            stmt = (
                select(board.id, board.owner_id, member.id.label("member_id"), role.actions, consent.scopes)
                .select_from(NativeMcpBoardConsent.__table__)
                .join(Project.__table__, board.id == consent.project_id)
                .outerjoin(
                    ProjectAssignedUser.__table__,
                    and_(member.project_id == board.id, member.user_id == user.id),
                )
                .outerjoin(
                    ProjectRole.__table__,
                    and_(role.project_id == board.id, role.user_id == user.id),
                )
                .where(consent.connection_id == connection.id, board.deleted_at.is_(None))
            )
        else:
            # On /mcp/customer, the user already completed Langboard Customer OAuth consent and
            # all data is strictly restricted to SHARED cards and non-secret wikis. Default to
            # currently assigned boards unless a board was explicitly revoked/customized.
            stmt = (
                select(board.id, board.owner_id, member.id.label("member_id"), role.actions, consent.scopes)
                .select_from(Project.__table__)
                .outerjoin(
                    ProjectAssignedUser.__table__,
                    and_(member.project_id == board.id, member.user_id == user.id),
                )
                .outerjoin(
                    ProjectRole.__table__,
                    and_(role.project_id == board.id, role.user_id == user.id),
                )
                .outerjoin(
                    NativeMcpBoardConsent.__table__,
                    and_(consent.connection_id == connection.id, consent.project_id == board.id),
                )
                .where(
                    board.deleted_at.is_(None),
                    or_(member.id.is_not(None), board.owner_id == user.id),
                )
            )

        rows = db.exec(stmt.execution_options(populate_existing=True)).all()
        allowed: set[int] = set()
        for board_id, owner_id, member_id, role_actions, consent_scopes in rows:
            if not member_id and owner_id != user.id:
                continue
            effective_scopes = SCOPES if (consent_scopes is None and customer_only) else (consent_scopes or ())
            if scope not in effective_scopes:
                continue
            actions = set(role_actions or [])
            owner = user.is_admin or owner_id == user.id
            can_read = owner or "*" in actions or ProjectRoleAction.Read.value in actions
            if not can_read:
                continue
            if scope == "write":
                can_write = (
                    owner
                    or "*" in actions
                    or bool(
                        actions.intersection(
                            {
                                ProjectRoleAction.Update.value,
                                ProjectRoleAction.CardWrite.value,
                                ProjectRoleAction.CardUpdate.value,
                                ProjectRoleAction.CardDelete.value,
                            }
                        )
                    )
                )
                if not can_write:
                    continue
            allowed.add(int(board_id))
        return frozenset(allowed)
