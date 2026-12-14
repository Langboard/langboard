"""Board settings for column approval policies and card-round cancellation."""

from uuid import UUID
from fastapi import Request
from langboard_shared.core.filter import AuthFilter
from langboard_shared.core.routing import AppRouter
from langboard_shared.domain.models import User
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.ColumnApprovalRules import ColumnApprovalRule
from langboard_shared.domain.services.ColumnApprovals import ColumnApprovals
from langboard_shared.security import Auth
from pydantic import BaseModel, ConfigDict, Field
from .BoardDecisionApi import _channel, _result


class ColumnApprovalForm(BaseModel):
    model_config = ConfigDict(extra="forbid")

    policy: ColumnApprovalRule | None
    expected_revision: str = Field(pattern=r"^[0-9a-f]{64}$")


@AppRouter.api.get("/board/{project_uid}/column-approvals", tags=["Board.Decision"])
@AuthFilter.add("user")
def get_column_approvals(
    project_uid: str, request: Request, actor: User = Auth.scope("user"), service: DomainService = DomainService.scope()
):
    return _result(lambda: ColumnApprovals(service).read(actor, project_uid, _channel(request)))


@AppRouter.api.put("/board/{project_uid}/column/{column_uid}/approval", tags=["Board.Decision"])
@AuthFilter.add("user")
def save_column_approval(
    project_uid: str,
    column_uid: str,
    form: ColumnApprovalForm,
    request: Request,
    actor: User = Auth.scope("user"),
    service: DomainService = DomainService.scope(),
):
    return _result(
        lambda: ColumnApprovals(service).save(
            actor, project_uid, column_uid, form.policy, form.expected_revision, _channel(request)
        ),
        explain_validation=True,
    )


@AppRouter.api.delete("/board/{project_uid}/card/{card_uid}/column-approval/{round_id}", tags=["Board.Decision"])
@AuthFilter.add("user")
def cancel_column_approval(
    project_uid: str,
    card_uid: str,
    round_id: UUID,
    request: Request,
    actor: User = Auth.scope("user"),
    service: DomainService = DomainService.scope(),
):
    return _result(
        lambda: ColumnApprovals(service).cancel(actor, project_uid, card_uid, str(round_id), _channel(request))
    )
