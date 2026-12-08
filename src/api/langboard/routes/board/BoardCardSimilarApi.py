"""Visibility-safe pre-create similar card detection endpoint."""

from typing import Annotated
from fastapi import Query, Request
from langboard_shared.core.filter import AuthFilter
from langboard_shared.core.routing import ApiErrorCode, ApiException, ApiPermission, AppRouter, JsonResponse
from langboard_shared.core.schema import OpenApiSchema
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import Bot, ProjectRole, User
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.filter import RoleFilter
from langboard_shared.security import Auth, RoleFinder


@AppRouter.schema(permission=ApiPermission.Read)
@AppRouter.api.get(
    "/board/{project_uid}/cards/similar",
    tags=["Board.Card"],
    description="Find visibility-scoped similar cards on the board before creating a new card.",
    responses=(
        OpenApiSchema()
        .suc(
            {
                "cards": [
                    {
                        "uid": "string",
                        "title": "string",
                        "column_name": "string",
                        "workflow_stage?": "string?",
                        "is_archived": "boolean",
                        "completed": "boolean",
                        "updated_at?": "string?",
                        "match_source": "Enum[title, description, title_and_description]",
                    }
                ]
            }
        )
        .auth()
        .forbidden()
        .err(404, ApiErrorCode.NF2001)
        .get()
    ),
)
@RoleFilter.add(ProjectRole, [ProjectRoleAction.Read], RoleFinder.project)
@AuthFilter.add()
def find_similar_cards(
    project_uid: str,
    request: Request,
    q: Annotated[str, Query(min_length=2, max_length=200)],
    description: Annotated[str | None, Query(max_length=500)] = None,
    limit: Annotated[int, Query(ge=1, le=10)] = 5,
    user_or_bot: User | Bot = Auth.scope("all"),
    service: DomainService = DomainService.scope(),
) -> JsonResponse:
    cards = service.card.find_similar_cards(
        project_uid,
        user_or_bot,
        q,
        description=description,
        limit=limit,
        channel=request.scope.get("collaboration_channel", CollaborationChannel.Api),
    )
    if cards is None:
        raise ApiException.NotFound_404(ApiErrorCode.NF2001)
    return JsonResponse(content={"cards": cards}, headers={"Cache-Control": "no-store"})
