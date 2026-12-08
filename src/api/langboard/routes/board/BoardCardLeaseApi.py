"""REST endpoints for AI work slot leases on boards and cards."""

from typing import Literal
from fastapi import Body, Request
from langboard_shared.core.filter import AuthFilter
from langboard_shared.core.routing import ApiException, ApiPermission, AppRouter, JsonResponse
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import Bot, Project, ProjectRole, User
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.CardWorkLeaseService import (
    DEFAULT_LEASE_TTL_SECONDS,
    DEFAULT_MAX_SLOTS,
    BoardSlotCapacityError,
    CardLeaseConflictError,
    CardLeaseError,
    CardLeaseInvalidTokenError,
    claim_card_slot,
    force_release_card_slot,
    heartbeat_card_slot,
    list_board_active_leases,
    release_card_slot,
)
from langboard_shared.domain.services.ExecutionGeneration import execution_generations
from langboard_shared.filter import RoleFilter
from langboard_shared.helpers import InfraHelper
from langboard_shared.security import Auth, RoleFinder
from pydantic import BaseModel, ConfigDict, Field


class ClaimLeaseBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    holder_name: str = Field(min_length=1, max_length=120)
    ttl_seconds: int = Field(default=DEFAULT_LEASE_TTL_SECONDS, ge=30, le=3600)
    max_slots: int = Field(default=DEFAULT_MAX_SLOTS, ge=1, le=20)


class HeartbeatLeaseBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lease_token: str = Field(min_length=16, max_length=128)
    ttl_seconds: int = Field(default=DEFAULT_LEASE_TTL_SECONDS, ge=30, le=3600)


class ReleaseLeaseBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lease_token: str | None = Field(default=None, min_length=16, max_length=128)
    outcome: Literal["completed", "paused", "failed"] = "completed"
    force: bool = False


@AppRouter.schema(permission=ApiPermission.Read)
@AppRouter.api.get("/board/{project_uid}/leases", tags=["Board.Card"])
@RoleFilter.add(ProjectRole, [ProjectRoleAction.Read], RoleFinder.project)
@AuthFilter.add()
def get_board_leases(
    project_uid: str,
    request: Request,
    user_or_bot: User | Bot = Auth.scope("all"),
    service: DomainService = DomainService.scope(),
) -> JsonResponse:
    project = InfraHelper.get_by_id_like(Project, project_uid)
    if project is None:
        raise ApiException.NotFound_404()
    return JsonResponse(content=list_board_active_leases(int(project.id)), headers={"Cache-Control": "no-store"})


@AppRouter.schema(permission=ApiPermission.Create)
@AppRouter.api.post("/board/{project_uid}/card/{card_uid}/lease", tags=["Board.Card"])
@RoleFilter.add(ProjectRole, [ProjectRoleAction.CardUpdate], RoleFinder.project)
@AuthFilter.add()
def post_claim_card_lease(
    project_uid: str,
    card_uid: str,
    request: Request,
    body: ClaimLeaseBody = Body(...),
    user_or_bot: User | Bot = Auth.scope("all"),
    service: DomainService = DomainService.scope(),
) -> JsonResponse:
    resolved = service.card.resolve_readable_card(project_uid, card_uid, user_or_bot, CollaborationChannel.Api)
    if resolved is None:
        raise ApiException.NotFound_404()
    project, card, _ = resolved
    gen = execution_generations([int(card.id)]).get(int(card.id), 0)
    try:
        lease = claim_card_slot(
            project_id=int(project.id),
            card_id=int(card.id),
            holder_name=body.holder_name,
            holder_user_id=int(user_or_bot.id),
            ttl_seconds=body.ttl_seconds,
            max_slots=body.max_slots,
            generation=gen,
        )
    except CardLeaseConflictError as exc:
        return JsonResponse(status_code=409, content={"message": str(exc), "current_lease": exc.current_lease})
    except BoardSlotCapacityError as exc:
        return JsonResponse(
            status_code=409,
            content={"message": str(exc), "max_slots": exc.max_slots, "active_slots": exc.active_slots},
        )
    except CardLeaseError as exc:
        raise ApiException.BadRequest_400(str(exc)) from exc
    return JsonResponse(content=lease, headers={"Cache-Control": "no-store"})


@AppRouter.schema(permission=ApiPermission.Edit)
@AppRouter.api.patch("/board/{project_uid}/card/{card_uid}/lease", tags=["Board.Card"])
@RoleFilter.add(ProjectRole, [ProjectRoleAction.CardUpdate], RoleFinder.project)
@AuthFilter.add()
def patch_heartbeat_card_lease(
    project_uid: str,
    card_uid: str,
    request: Request,
    body: HeartbeatLeaseBody = Body(...),
    user_or_bot: User | Bot = Auth.scope("all"),
    service: DomainService = DomainService.scope(),
) -> JsonResponse:
    resolved = service.card.resolve_readable_card(project_uid, card_uid, user_or_bot, CollaborationChannel.Api)
    if resolved is None:
        raise ApiException.NotFound_404()
    project, card, _ = resolved
    try:
        lease = heartbeat_card_slot(
            project_id=int(project.id),
            card_id=int(card.id),
            lease_token=body.lease_token,
            ttl_seconds=body.ttl_seconds,
        )
    except CardLeaseInvalidTokenError as exc:
        return JsonResponse(status_code=409, content={"message": str(exc)})
    except CardLeaseError as exc:
        raise ApiException.BadRequest_400(str(exc)) from exc
    return JsonResponse(content=lease, headers={"Cache-Control": "no-store"})


@AppRouter.schema(permission=ApiPermission.Delete)
@AppRouter.api.delete("/board/{project_uid}/card/{card_uid}/lease", tags=["Board.Card"])
@RoleFilter.add(ProjectRole, [ProjectRoleAction.CardUpdate], RoleFinder.project)
@AuthFilter.add()
def delete_release_card_lease(
    project_uid: str,
    card_uid: str,
    request: Request,
    body: ReleaseLeaseBody | None = Body(default=None),
    user_or_bot: User | Bot = Auth.scope("all"),
    service: DomainService = DomainService.scope(),
) -> JsonResponse:
    resolved = service.card.resolve_readable_card(project_uid, card_uid, user_or_bot, CollaborationChannel.Api)
    if resolved is None:
        raise ApiException.NotFound_404()
    project, card, _ = resolved
    payload = body or ReleaseLeaseBody(force=True)
    if payload.force or payload.lease_token is None:
        return JsonResponse(
            content=force_release_card_slot(project_id=int(project.id), card_id=int(card.id)),
            headers={"Cache-Control": "no-store"},
        )
    try:
        return JsonResponse(
            content=release_card_slot(
                project_id=int(project.id),
                card_id=int(card.id),
                lease_token=payload.lease_token,
                outcome=payload.outcome,
            ),
            headers={"Cache-Control": "no-store"},
        )
    except CardLeaseInvalidTokenError as exc:
        return JsonResponse(status_code=409, content={"message": str(exc)})
    except CardLeaseError as exc:
        raise ApiException.BadRequest_400(str(exc)) from exc
