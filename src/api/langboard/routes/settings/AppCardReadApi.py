"""App-authenticated current content under explicit cards.read / cards.create consent."""

from typing import Annotated
from fastapi import Header, Path, Query, status
from langboard_shared.core.routing import ApiException, AppRouter, JsonResponse
from langboard_shared.core.types import SnowflakeID
from langboard_shared.domain.services.AppCardRead import (
    create_app_card_comment,
    list_app_board_cards,
    read_app_card,
)
from langboard_shared.domain.services.AppExecutionGrant import AppExecutionCredentialDenied
from langboard_shared.domain.services.AppGovernance import AppGovernanceDenied
from pydantic import BaseModel, ConfigDict, Field


class AppCardCommentBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str = Field(min_length=1, max_length=8000)


@AppRouter.api.get("/apps/v1/boards/{project_uid}/cards", tags=["App.Cards"])
def list_board_cards(
    project_uid: Annotated[str, Path(pattern=r"^[A-Za-z0-9]{11}$")],
    status_filter: str = Query(default="open", alias="status", pattern=r"^(open|all)$"),
    limit: int = Query(default=20, ge=1, le=50),
    authorization: str = Header(default="", max_length=256),
):
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise ApiException.Unauthorized_401()
    try:
        result = list_app_board_cards(
            token, SnowflakeID.from_short_code(project_uid), status=status_filter, limit=limit
        )
    except AppExecutionCredentialDenied as exc:
        raise ApiException.Unauthorized_401() from exc
    except AppGovernanceDenied as exc:
        raise ApiException.Forbidden_403() from exc
    except ValueError as exc:
        raise ApiException.BadRequest_400() from exc
    return JsonResponse(content=result, headers={"Cache-Control": "no-store"})


@AppRouter.api.post(
    "/apps/v1/boards/{project_uid}/cards/{card_uid}/comments",
    tags=["App.Cards"],
    status_code=status.HTTP_201_CREATED,
)
def add_owned_card_comment(
    project_uid: Annotated[str, Path(pattern=r"^[A-Za-z0-9]{11}$")],
    card_uid: Annotated[str, Path(pattern=r"^[A-Za-z0-9]{11}$")],
    payload: AppCardCommentBody,
    authorization: str = Header(default="", max_length=256),
):
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise ApiException.Unauthorized_401()
    try:
        result = create_app_card_comment(
            token, SnowflakeID.from_short_code(project_uid), SnowflakeID.from_short_code(card_uid), body=payload.body
        )
    except AppExecutionCredentialDenied as exc:
        raise ApiException.Unauthorized_401() from exc
    except AppGovernanceDenied as exc:
        raise ApiException.Forbidden_403() from exc
    except ValueError as exc:
        raise ApiException.BadRequest_400() from exc
    return JsonResponse(content=result, status_code=status.HTTP_201_CREATED, headers={"Cache-Control": "no-store"})


@AppRouter.api.get("/apps/v1/boards/{project_uid}/cards/{card_uid}", tags=["App.Cards"])
def read_owned_card(
    project_uid: Annotated[str, Path(pattern=r"^[A-Za-z0-9]{11}$")],
    card_uid: Annotated[str, Path(pattern=r"^[A-Za-z0-9]{11}$")],
    offset: int = Query(default=0, ge=0), limit: int = Query(default=16000, ge=1, le=16000),
    authorization: str = Header(default="", max_length=256),
):
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise ApiException.Unauthorized_401()
    try:
        result = read_app_card(token, SnowflakeID.from_short_code(project_uid), SnowflakeID.from_short_code(card_uid),
                               offset=offset, limit=limit)
    except AppExecutionCredentialDenied as exc:
        raise ApiException.Unauthorized_401() from exc
    except AppGovernanceDenied as exc:
        raise ApiException.Forbidden_403() from exc
    except ValueError as exc:
        raise ApiException.BadRequest_400() from exc
    return JsonResponse(content=result, headers={"Cache-Control": "no-store"})
