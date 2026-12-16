"""The app connection that created a card replaces its body."""

from fastapi import Header
from langboard_shared.core.routing import ApiException, AppRouter, JsonResponse
from langboard_shared.core.types import SnowflakeID
from langboard_shared.domain.services.AppCardDescription import (
    AppCardDescriptionConflict,
    replace_app_card_description,
)
from langboard_shared.domain.services.AppExecutionGrant import AppExecutionCredentialDenied
from langboard_shared.domain.services.AppGovernance import AppGovernanceDenied
from pydantic import BaseModel, ConfigDict, Field


class AppCardDescriptionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    description: str = Field(strict=True, max_length=100000)
    # The revision just read; omitted replaces the body unconditionally.
    expected_revision: str | None = Field(default=None, strict=True, pattern=r"^[0-9a-f]{64}$")


@AppRouter.api.put("/apps/v1/boards/{project_uid}/cards/{card_uid}/description", tags=["App.Cards"])
def replace_owned_card_description(
    project_uid: str,
    card_uid: str,
    body: AppCardDescriptionBody,
    authorization: str = Header(default="", max_length=256),
) -> JsonResponse:
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise ApiException.Unauthorized_401()
    try:
        result = replace_app_card_description(
            token,
            SnowflakeID.from_short_code(project_uid),
            SnowflakeID.from_short_code(card_uid),
            body.description,
            expected_revision=body.expected_revision,
        )
    except AppExecutionCredentialDenied as exc:
        raise ApiException.Unauthorized_401() from exc
    except AppGovernanceDenied as exc:
        raise ApiException.Forbidden_403() from exc
    except AppCardDescriptionConflict as exc:
        raise ApiException.Conflict_409() from exc
    except ValueError as exc:
        raise ApiException.BadRequest_400() from exc
    return JsonResponse(content=result, headers={"Cache-Control": "no-store"})
