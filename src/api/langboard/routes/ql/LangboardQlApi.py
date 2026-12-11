"""Read-only LangboardQL HTTP endpoint."""

from typing import Any
from fastapi import Request, status
from langboard_shared.core.filter import AuthFilter
from langboard_shared.core.routing import ApiErrorCode, ApiException, AppRouter, JsonResponse
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import User
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.LangboardQL import (
    LangboardQLError,
    LangboardQLPermissionError,
    execute_langboardql,
)
from langboard_shared.security import Auth
from pydantic import BaseModel, Field


class LangboardQlRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=8192)
    variables: dict[str, Any] | None = None


@AppRouter.api.post("/ql", tags=["LangboardQL"])
@AuthFilter.add("user")
def post_langboardql(
    request: Request,
    form: LangboardQlRequest,
    user: User = Auth.scope("user"),
    service: DomainService = DomainService.scope(),
) -> JsonResponse:
    """Execute a read-only, bounded LangboardQL query with native permission scoping."""
    channel = request.scope.get("collaboration_channel", CollaborationChannel.Api)
    try:
        result = execute_langboardql(
            form.query,
            user=user,
            service=service,
            variables=form.variables,
            channel=channel,
        )
    except LangboardQLPermissionError as exc:
        raise ApiException(
            status_code=status.HTTP_403_FORBIDDEN,
            code=ApiErrorCode.FORBIDDEN,
            detail=str(exc),
        ) from exc
    except LangboardQLError as exc:
        raise ApiException(
            status_code=status.HTTP_400_BAD_REQUEST,
            code=ApiErrorCode.BAD_REQUEST,
            detail=f"[{exc.code}] {exc}",
        ) from exc
    return JsonResponse(content=result)
