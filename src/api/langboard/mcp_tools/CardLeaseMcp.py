"""MCP tools for atomic AI work slot leases (claim, heartbeat, release)."""

from typing import Literal
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import Bot, ProjectRole, User
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.CardWorkLeaseService import (
    DEFAULT_LEASE_TTL_SECONDS,
    DEFAULT_MAX_SLOTS,
)
from langboard_shared.domain.services.CardWorkLeaseService import (
    claim_card_slot as claim_slot_service,
)
from langboard_shared.domain.services.CardWorkLeaseService import (
    heartbeat_card_slot as heartbeat_slot_service,
)
from langboard_shared.domain.services.CardWorkLeaseService import (
    release_card_slot as release_slot_service,
)
from langboard_shared.domain.services.ExecutionGeneration import execution_generations
from langboard_shared.security import RoleFinder
from ..mcp_integration import McpRoleFilter, McpTool


@McpTool.add(
    "all",
    description="Atomically claim an AI work slot lease on a card; returns lease_token, non-overlapping slot_index and glyph_id.",
)
@McpRoleFilter.add(ProjectRole, [ProjectRoleAction.CardUpdate], RoleFinder.project)
def claim_card_slot(
    project_uid: str,
    card_uid: str,
    holder_name: str,
    ttl_seconds: int = DEFAULT_LEASE_TTL_SECONDS,
    max_slots: int = DEFAULT_MAX_SLOTS,
    user_or_bot: User | Bot = None,
    service: DomainService = None,
) -> dict:
    resolved = service.card.resolve_readable_card(project_uid, card_uid, user_or_bot, CollaborationChannel.Mcp)
    if resolved is None:
        raise ValueError("Card not found in project")
    project, card, _ = resolved
    gen = execution_generations([int(card.id)]).get(int(card.id), 0)
    return claim_slot_service(
        project_id=int(project.id),
        card_id=int(card.id),
        holder_name=holder_name,
        holder_user_id=int(user_or_bot.id),
        ttl_seconds=ttl_seconds,
        max_slots=max_slots,
        generation=gen,
    )


@McpTool.add("all", description="Extend an active AI work slot lease on a card using its lease_token.")
@McpRoleFilter.add(ProjectRole, [ProjectRoleAction.CardUpdate], RoleFinder.project)
def heartbeat_card_slot(
    project_uid: str,
    card_uid: str,
    lease_token: str,
    ttl_seconds: int = DEFAULT_LEASE_TTL_SECONDS,
    user_or_bot: User | Bot = None,
    service: DomainService = None,
) -> dict:
    resolved = service.card.resolve_readable_card(project_uid, card_uid, user_or_bot, CollaborationChannel.Mcp)
    if resolved is None:
        raise ValueError("Card not found in project")
    project, card, _ = resolved
    return heartbeat_slot_service(
        project_id=int(project.id),
        card_id=int(card.id),
        lease_token=lease_token,
        ttl_seconds=ttl_seconds,
    )


@McpTool.add("all", description="Release an active AI work slot lease on a card when work completes or pauses.")
@McpRoleFilter.add(ProjectRole, [ProjectRoleAction.CardUpdate], RoleFinder.project)
def release_card_slot(
    project_uid: str,
    card_uid: str,
    lease_token: str,
    outcome: Literal["completed", "paused", "failed"] = "completed",
    user_or_bot: User | Bot = None,
    service: DomainService = None,
) -> dict:
    resolved = service.card.resolve_readable_card(project_uid, card_uid, user_or_bot, CollaborationChannel.Mcp)
    if resolved is None:
        raise ValueError("Card not found in project")
    project, card, _ = resolved
    return release_slot_service(
        project_id=int(project.id),
        card_id=int(card.id),
        lease_token=lease_token,
        outcome=outcome,
    )
