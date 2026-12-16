"""OAuth work slots. Keep the native bearer token entirely inside the API."""

import hmac
from typing import Annotated, Literal
from uuid import uuid4
from fastmcp.exceptions import AuthorizationError
from langboard_shared.core.db import DbSession
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import Bot, ProjectRole, User
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import CardWorkLeaseService as leases
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.ExecutionGeneration import execution_generations
from langboard_shared.Env import Env
from langboard_shared.security import RoleFinder
from pydantic import Field
from sqlalchemy import func, select
from ..middlewares.McpAuthMiddleware import mcp_auth_context
from .RoleFilter import McpRoleFilter


WorkRef = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
TTL = Annotated[int, Field(ge=leases.MIN_LEASE_TTL_SECONDS, le=leases.MAX_LEASE_TTL_SECONDS)]


def _apply(project_uid, card_uid, actor, service, reference, operation, **parameters):
    auth = mcp_auth_context.get() or {}
    connection = auth.get("native_connection_id")
    if auth.get("transport") != "oauth" or connection is None or len(Env.MCP_OAUTH_SIGNING_KEY) < 32:
        raise AuthorizationError("A current native OAuth connection is required")
    resolved = service.card.resolve_readable_card(project_uid, card_uid, actor, CollaborationChannel.Mcp)
    if resolved is None:
        raise AuthorizationError("Card unavailable")
    project, card, _ = resolved
    pid, cid = int(project.id), int(card.id)
    with DbSession.atomic(sensitive=True) as db:
        # Serialize the generation read with the existing readiness writer.
        if DbEngine.get_main_engine().dialect.name == "postgresql":
            db.exec(select(func.pg_advisory_xact_lock(func.hashtextextended(f"langboard_execution:{cid}", 0))))
        generation = execution_generations([cid]).get(cid)
        if generation is None:
            raise AuthorizationError("Card unavailable")
        # A fresh reference fences separate attempts even on a shared OAuth connection.
        owner = f"{type(actor).__name__}:{int(actor.id)}:{int(connection)}"
        scope = f"langboard:slot:v1:{owner}:{pid}:{cid}:{generation}:{reference}"
        token = hmac.digest(Env.MCP_OAUTH_SIGNING_KEY.encode(), scope.encode(), "sha256").hex()
        if operation is leases.claim_card_slot:
            parameters.update(managed_token=token, holder_user_id=int(actor.id))
        else:
            parameters.update(lease_token=token)
        result = operation(project_id=pid, card_id=cid, generation=generation, **parameters)
        db.after_commit(lambda: service.card.publish_work_states(project, [card.id]))
    return {**result, "work_ref": str(reference)}


@McpRoleFilter.add(ProjectRole, [ProjectRoleAction.CardUpdate], RoleFinder.project)
def claim_card_slot(
    project_uid: str,
    card_uid: str,
    holder_name: Annotated[str, Field(min_length=1, max_length=120)],
    ttl_seconds: TTL = leases.DEFAULT_LEASE_TTL_SECONDS,
    max_slots: Literal[3] = leases.DEFAULT_MAX_SLOTS,
    user_or_bot: User | Bot = None,
    service: DomainService = None,
) -> dict:
    """Claim once before actual work. Keep work_ref for this run. Stop on conflict or capacity."""
    return _apply(
        project_uid,
        card_uid,
        user_or_bot,
        service,
        uuid4().hex,
        leases.claim_card_slot,
        holder_name=holder_name,
        ttl_seconds=ttl_seconds,
        max_slots=max_slots,
    )


@McpRoleFilter.add(ProjectRole, [ProjectRoleAction.CardUpdate], RoleFinder.project)
def heartbeat_card_slot(
    project_uid: str,
    card_uid: str,
    work_ref: WorkRef,
    ttl_seconds: TTL = leases.DEFAULT_LEASE_TTL_SECONDS,
    user_or_bot: User | Bot = None,
    service: DomainService = None,
) -> dict:
    """Renew this run before expiry. Stop if renewal fails."""
    return _apply(
        project_uid, card_uid, user_or_bot, service, work_ref, leases.heartbeat_card_slot, ttl_seconds=ttl_seconds
    )


@McpRoleFilter.add(ProjectRole, [ProjectRoleAction.CardUpdate], RoleFinder.project)
def release_card_slot(
    project_uid: str,
    card_uid: str,
    work_ref: WorkRef,
    outcome: Literal["completed", "paused", "failed"],
    user_or_bot: User | Bot = None,
    service: DomainService = None,
) -> dict:
    """Free only this run's slot. Card completion, approval and review stay separate."""
    return _apply(project_uid, card_uid, user_or_bot, service, work_ref, leases.release_card_slot, outcome=outcome)


OAUTH_LEASE_TOOLS = {fn.__name__: fn for fn in (claim_card_slot, heartbeat_card_slot, release_card_slot)}
