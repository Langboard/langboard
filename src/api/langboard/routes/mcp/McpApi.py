from json import JSONDecodeError
from json import loads as json_loads
from typing import Any
from uuid import UUID, uuid4
from fastapi import Request
from fastmcp.exceptions import AuthorizationError, ValidationError
from langboard_shared.core.filter import AuthFilter
from langboard_shared.core.logger import Logger
from langboard_shared.core.routing import ApiErrorCode, ApiException, ApiPermission, AppRouter, JsonResponse
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import McpRole, User
from langboard_shared.domain.models.McpRole import McpRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.factory.ProjectService import (
    ProjectMemberCandidatesUnavailable,
    ProjectMemberNotEligible,
)
from langboard_shared.filter import RoleFilter
from langboard_shared.security import RoleFinder
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool
from ...card_workspace.application.work_plan import WorkPlanRejected
from ...card_workspace.domain import CardUnavailableError
from ...mcp_integration import McpServer, McpTool
from ...mcp_integration.Receipts import (
    is_active_work_timer_conflict,
    is_card_input_rejected,
    is_card_query_cursor_rejected,
    is_revision_conflict,
    is_verification_rejected,
    is_visibility_input_rejected,
)
from ...middlewares.McpAuthMiddleware import _resolve_mcp_tool_group_uid, mcp_auth_context


@AppRouter.schema(permission=ApiPermission.Read)
@AppRouter.api.get("/mcp/tools", tags=["MCP"], description="List all available MCP tools", response_model=None)
@RoleFilter.add(McpRole, [McpRoleAction.Read], RoleFinder.mcp)
@AuthFilter.add("user")
def get_mcp_tools():
    tools = McpTool.get_tools()
    return JsonResponse(
        content={
            "tools": [
                {"name": name, "description": data["description"], "input_schema": data["input_schema"]}
                for name, data in tools.items()
            ]
        }
    )


@AppRouter.schema(permission=ApiPermission.Delete)
@AppRouter.api.post("/mcp/tools/{tool_name}", tags=["MCP"], description="Execute an MCP tool", response_model=None)
@RoleFilter.add(McpRole, [McpRoleAction.Read], RoleFinder.mcp)
@AuthFilter.add("user")
async def execute_mcp_tool(tool_name: str, request: Request):
    tool = McpTool.get_tool(tool_name)
    if not tool:
        raise ApiException.NotFound_404(ApiErrorCode.NF1004)

    user_or_bot = request.scope.get("auth")
    if not user_or_bot:
        raise ApiException.Unauthorized_401(ApiErrorCode.AU1001)
    if not isinstance(user_or_bot, User):
        raise ApiException.Forbidden_403(ApiErrorCode.PE1001)

    # Extract and validate MCP tool group UID from header only
    mcp_tool_group_uid = _resolve_mcp_tool_group_uid(request.headers, request.scope, user_or_bot)

    if not mcp_tool_group_uid:
        raise ApiException.BadRequest_400(ApiErrorCode.VA0000)

    # Get MCP tool group and validate access
    service = DomainService()
    try:
        tool_group = await run_in_threadpool(service.mcp_tool_group.get_by_id_like, mcp_tool_group_uid)
        if not tool_group:
            raise ApiException.NotFound_404(ApiErrorCode.NF3006)

        if tool_group.activated_at is None:
            raise ApiException.Forbidden_403(ApiErrorCode.PE1001)

        if tool_name not in tool_group.tools:
            raise ApiException.Forbidden_403(ApiErrorCode.PE1001)

        if tool.get("accessible_type", "all") not in ("all", "user"):
            raise ApiException.Forbidden_403(ApiErrorCode.PE1001)

        # Check if it's a personal tool group and validate ownership
        if tool_group.user_id is not None:
            api_key = request.scope.get("api_key")
            if request.scope.get("oidc_claims"):
                if tool_group.user_id != user_or_bot.id:
                    raise ApiException.Forbidden_403(ApiErrorCode.PE1001)
            elif not api_key:
                raise ApiException.Forbidden_403(ApiErrorCode.PE1001)

            # Validate that the API key belongs to the same user as the tool group
            if api_key and api_key.user_id != tool_group.user_id:
                raise ApiException.Forbidden_403(ApiErrorCode.PE1001)

        try:
            arguments = await request.json()
        except ValueError as exc:
            raise ApiException.BadRequest_400(ApiErrorCode.VA0000) from exc
        if not isinstance(arguments, dict):
            raise ApiException.BadRequest_400(ApiErrorCode.VA0000)

        context_token = mcp_auth_context.set(
            {
                "user_or_bot": user_or_bot,
                "api_key": request.scope.get("api_key"),
                "tool_group": tool_group,
                "oidc_claims": request.scope.get("oidc_claims"),
                "collaboration_channel": CollaborationChannel.Mcp,
            }
        )
        try:
            if set(tool.get("modern_only", ())) & arguments.keys():
                server = McpServer.get_modern_command_server()
            else:
                server = (
                    McpServer.agent_mcp
                    if tool_name in {"list_project_cards", "get_card_bundle", "get_project_identity"}
                    else McpServer.mcp
                )
            if server is None:
                raise RuntimeError("Modern MCP provider is unavailable")
            result = await server.call_tool(tool_name, arguments)
        except ValidationError as exc:
            if tool_name == "add_project_people" and isinstance(
                exc.__cause__, (ProjectMemberCandidatesUnavailable, ProjectMemberNotEligible)
            ):
                unavailable = isinstance(exc.__cause__, ProjectMemberCandidatesUnavailable)
                return JsonResponse(
                    status_code=503 if unavailable else 400,
                    content={
                        "code": "PROJECT_MEMBER_CANDIDATES_UNAVAILABLE"
                        if unavailable
                        else "PROJECT_MEMBER_NOT_ELIGIBLE",
                        "message": (
                            "Direct member discovery is unavailable. "
                            "Ask an administrator to check the organization directory."
                            if unavailable
                            else "Select eligible existing SSO people from search_project_people before adding members."
                        ),
                        "outcome": "not_applied",
                        "retryable": False,
                        "next_action": "contact_administrator" if unavailable else "search_project_people",
                    },
                )
            if tool_name == "preview_card_work_plan":
                rejection = exc.__cause__
                if isinstance(rejection, WorkPlanRejected):
                    code, message = rejection.code, rejection.message
                    request_id, next_action = rejection.request_id, rejection.next_action
                else:
                    code, message = "WORK_PLAN_INVALID", "Invalid work plan input. Review the plan and preview again."
                    next_action = "revise_plan"
                    try:
                        request_id = UUID(request.headers.get("X-Request-ID", "")).hex
                    except ValueError:
                        request_id = uuid4().hex
                return JsonResponse(
                    status_code=503 if isinstance(rejection, WorkPlanRejected) and rejection.retryable else 400,
                    content={
                        "code": code,
                        "message": message,
                        "request_id": request_id,
                        "outcome": "not_applied",
                        "retryable": isinstance(rejection, WorkPlanRejected) and rejection.retryable,
                        "next_action": next_action,
                    },
                    headers={"X-Request-ID": request_id},
                )
            if isinstance(exc.__cause__, CardUnavailableError):
                return JsonResponse(
                    status_code=400,
                    content={
                        "code": "CARD_UNAVAILABLE",
                        "message": "Card not found in this project.",
                        "retryable": False,
                    },
                )
            raise ApiException.BadRequest_400(ApiErrorCode.VA0000) from exc
        except AuthorizationError as exc:
            raise ApiException.Forbidden_403(ApiErrorCode.PE1001) from exc
        except Exception as exc:
            if tool_name == "change_card_checkitem_work" and is_active_work_timer_conflict(exc):
                return JsonResponse(
                    status_code=409,
                    content={
                        **ApiErrorCode.EX2002.to_dict(),
                        "outcome": "not_applied",
                        "retryable": False,
                        "next_action": "read_and_review",
                    },
                )
            if tool_name in {"list_project_cards", "search_project_cards"} and is_card_query_cursor_rejected(exc):
                return JsonResponse(
                    status_code=400,
                    content={
                        "code": "CARD_QUERY_CURSOR_INVALID",
                        "message": "Card cursor is invalid for this query; restart without cursor.",
                        "outcome": "not_applied",
                        "retryable": False,
                        "next_action": "restart_without_cursor",
                    },
                )
            visibility_rejected = tool_name in {
                "change_card_visibility",
                "update_card",
            } and is_visibility_input_rejected(exc)
            card_rejected = tool_name in {"change_card_details", "update_card"} and is_card_input_rejected(exc)
            if visibility_rejected or card_rejected or (
                tool_name == "record_card_verification_evidence" and is_verification_rejected(exc)
            ):
                try:
                    request_id = UUID(request.headers.get("X-Request-ID", "")).hex
                except ValueError:
                    request_id = uuid4().hex
                return JsonResponse(
                    status_code=400,
                    content={
                        "code": "VISIBILITY_INPUT_REJECTED"
                        if visibility_rejected
                        else "CARD_INPUT_REJECTED"
                        if card_rejected
                        else "VERIFICATION_INPUT_REJECTED",
                        "message": "Visibility input rejected; read the card and review the confirmation."
                        if visibility_rejected
                        else "Card input rejected; read the card and review the details."
                        if card_rejected
                        else "Verification input rejected; read the card and review the submission.",
                        "request_id": request_id,
                        "outcome": "not_applied",
                        "retryable": False,
                        "next_action": "read_and_review",
                    },
                    headers={"X-Request-ID": request_id},
                )
            if is_revision_conflict(exc):
                return JsonResponse(
                    status_code=409,
                    content={
                        "code": "REVISION_CONFLICT",
                        "message": "Resource changed after review; read and review a new request.",
                        "outcome": "not_applied",
                        "revision_conflict": True,
                        "retryable": False,
                        "next_action": "read_and_review",
                    },
                )
            # A tool can fail after saving. Keep the outcome unknown and correlate
            # diagnostics without logging arguments, credentials or exception text.
            try:
                request_id = UUID(request.headers.get("X-Request-ID", "")).hex
            except ValueError:
                request_id = uuid4().hex
            cause = exc
            for _ in range(8):
                if cause.__cause__ is None:
                    break
                cause = cause.__cause__
            Logger.main.error(
                "MCP tool failure request_id=%s tool=%s error_type=%s cause_type=%s",
                request_id,
                tool_name,
                type(exc).__name__,
                type(cause).__name__,
                extra={"request_id": request_id, "tool": tool_name, "cause_type": type(cause).__name__},
            )
            return JsonResponse(
                status_code=500,
                content={
                    **ApiErrorCode.OP0000.to_dict(),
                    "status": False,
                    "request_id": request_id,
                    "outcome": "unknown",
                },
                headers={"X-Request-ID": request_id},
            )
        finally:
            mcp_auth_context.reset(context_token)
        return JsonResponse(content={"result": serialize_mcp_result(result)})
    finally:
        service.close()


def _compact_mcp_payload(value: Any) -> Any:
    """Drop absent optional values without changing collection semantics.

    Empty lists are intentional query results and stay in the payload. Null
    fields and empty objects carry no additional MCP meaning and only enlarge
    the model context.
    """

    if isinstance(value, BaseModel):
        return _compact_mcp_payload(
            value.model_dump(mode="json", exclude_none=True, exclude_unset=True)
        )
    if isinstance(value, dict):
        compacted: dict[Any, Any] = {}
        for key, item in value.items():
            compacted_item = _compact_mcp_payload(item)
            if (compacted_item is None and key != "organization_uid") or compacted_item == {}:
                continue
            compacted[key] = compacted_item
        return compacted
    if isinstance(value, (list, tuple)):
        return [_compact_mcp_payload(item) for item in value]
    return value


def serialize_mcp_result(value: Any) -> Any:
    """Recursively convert typed MCP results to compact JSON-native values."""

    content = getattr(value, "content", None)
    if isinstance(content, list) and any(getattr(block, "type", None) == "image" for block in content):
        # Preserve native multimodal content instead of returning only its manifest.
        return {
            "content": [block.model_dump(mode="json", by_alias=True) for block in content],
            "structuredContent": _compact_mcp_payload(
                serialize_mcp_result(getattr(value, "structured_content", None))
            ),
        }
    structured_content = getattr(value, "structured_content", None)
    if structured_content is not None:
        return _compact_mcp_payload(serialize_mcp_result(structured_content))
    if isinstance(content, list) and len(content) == 1 and hasattr(content[0], "text"):
        try:
            return _compact_mcp_payload(json_loads(content[0].text))
        except (JSONDecodeError, TypeError):
            return content[0].text
    if isinstance(value, BaseModel):
        return _compact_mcp_payload(value)
    if isinstance(value, dict):
        return _compact_mcp_payload(value)
    if isinstance(value, (list, tuple)):
        return _compact_mcp_payload(value)
    return value
