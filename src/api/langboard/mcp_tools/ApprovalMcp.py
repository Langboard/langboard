"""Native card approvers and explicit judgments by the authenticated participant."""

from typing import Annotated, Literal
from uuid import UUID
from fastmcp.exceptions import AuthorizationError, ToolError, ValidationError
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import Bot, ProjectRole, User
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.ColumnApprovals import ColumnApprovals
from langboard_shared.domain.services.DecisionFlow import (
    DecisionConflict,
    DecisionDenied,
    DecisionFlow,
    DecisionMissing,
)
from langboard_shared.security import RoleFinder
from pydantic import Field
from ..mcp_integration.RoleFilter import McpRoleFilter
from ..mcp_integration.Tool import McpTool


Uid = Annotated[str, Field(pattern=r"^[0-9A-Za-z]{11}$")]
RoundId = Annotated[
    str,
    Field(
        pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
        json_schema_extra={"format": "uuid"},
    ),
]


def _execute(operation, *args, **kwargs):
    try:
        return operation(*args, channel=CollaborationChannel.Mcp, **kwargs)
    except DecisionDenied as exc:
        raise AuthorizationError("Current card or approval authority required") from exc
    except DecisionMissing as exc:
        raise ToolError("Card or approval round not found") from exc
    except DecisionConflict as exc:
        raise ToolError(str(exc)) from exc
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


@McpTool.add("user")
def card_add_approvers(
    card_id: Uid,
    user_ids: Annotated[list[Uid], Field(min_length=1, max_length=256)],
    user: User,
    service: DomainService,
) -> dict:
    """Add named people as required card approvers. Requires current card edit authority."""
    return _execute(DecisionFlow(service).add_card_approvers, user, card_id, user_ids)


@McpTool.add("user")
@McpRoleFilter.add(ProjectRole, [ProjectRoleAction.Read], RoleFinder.project)
def list_card_approval_rounds(
    project_uid: Uid, card_id: Uid, user: User, service: DomainService, before: Uid | None = None
) -> dict:
    """List approval rounds, response eligibility, rejection history and the next cursor."""
    flow = DecisionFlow(service)
    page = _execute(flow.list, user, project_uid, card_id, before=before)
    return {
        **page,
        "items": [item for item in page["items"] if item["source_kind"] != "poll"],
        "card_approver_ids": _execute(flow.get_card_approvers, user, project_uid, card_id)["user_ids"],
    }


@McpTool.add("user")
def approval_approve(card_id: Uid, round_id: RoundId, user: User, service: DomainService) -> dict:
    """Record your approval in the exact named card approval round."""
    return _execute(DecisionFlow(service).respond_to_round, user, card_id, round_id, "approve")


@McpTool.add("user")
def approval_reject(
    card_id: Uid,
    round_id: RoundId,
    reason: Annotated[str, Field(min_length=1, max_length=4000)],
    user: User,
    service: DomainService,
) -> dict:
    """Record your rejection with a reason in the exact round and the card timeline."""
    return _execute(DecisionFlow(service).respond_to_round, user, card_id, round_id, "reject", reason)


@McpTool.add("bot")
def list_bot_approval_rounds(project_uid: Uid, bot: Bot, service: DomainService) -> dict:
    """List pending approval rounds explicitly assigned to the authenticated board bot."""
    return _execute(lambda *args, channel: ColumnApprovals(service).bot_rounds(*args), bot, project_uid)


@McpTool.add("bot")
def respond_bot_approval(
    project_uid: Uid,
    card_id: Uid,
    round_id: RoundId,
    choice: Literal["approve", "reject", "unavailable"],
    bot: Bot,
    service: DomainService,
    reason: Annotated[str, Field(max_length=4000)] | None = None,
) -> dict:
    """Record this bot's judgment. Use unavailable when evaluation cannot be performed."""
    return _execute(
        lambda *args, channel: ColumnApprovals(service).respond_bot(*args),
        bot,
        project_uid,
        card_id,
        str(UUID(round_id)),
        choice,
        reason,
    )
