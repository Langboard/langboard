"""Mutation outcomes for modern transports, independent of legacy payloads."""

from typing import Literal
from uuid import UUID, uuid4
from fastmcp.exceptions import AuthorizationError
from fastmcp.exceptions import ValidationError as FastMcpValidationError
from fastmcp.server.middleware import Middleware
from fastmcp.tools import ToolResult
from langboard_shared.core.exceptions.WikiContentConflict import WikiContentConflict
from langboard_shared.domain.contracts.content_blocks import ContentBlockConflictError
from langboard_shared.domain.services.CardVerification import VerificationConflict, VerificationInputRejected
from langboard_shared.domain.services.CardVisibilityPolicy import CardVisibilityConflict, CardVisibilityInputRejected
from langboard_shared.domain.services.CardWorkLeaseService import (
    BoardSlotCapacityError,
    CardLeaseConflictError,
    CardLeaseError,
    CardLeaseInvalidTokenError,
)
from pydantic import BaseModel, ConfigDict
from pydantic import ValidationError as PydanticValidationError
from ..card_workspace.domain import (
    ActiveWorkTimerConflict,
    CardInputRejected,
    CardQueryCursorRejected,
    DescriptionPatchConflict,
    WorkPlanConflict,
)
from .Annotations import READ_ONLY_TOOLS


class MutationReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: str
    card_uid: str | None = None
    project_uid: str | None = None
    tool: str
    outcome: Literal["applied", "not_applied", "unknown"]
    revision_conflict: bool = False
    retryable: bool = False
    next_action: Literal["none", "read_resource", "read_and_review"]


def _find_cause(error: Exception, types: tuple[type[Exception], ...]) -> Exception | None:
    seen = set()
    current: Exception | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, types):
            return current
        current = current.__cause__
    return None


def _caused_by(error: Exception, types: tuple[type[Exception], ...]) -> bool:
    return _find_cause(error, types) is not None


def is_card_query_cursor_rejected(error: Exception) -> bool:
    return _caused_by(error, (CardQueryCursorRejected,))


def is_active_work_timer_conflict(error: Exception) -> bool:
    return _caused_by(error, (ActiveWorkTimerConflict,))


def is_revision_conflict(error: Exception) -> bool:
    """Only known pre-save conflict types prove that this attempt did not write."""
    return _caused_by(
        error,
        (
            DescriptionPatchConflict,
            WorkPlanConflict,
            WikiContentConflict,
            ContentBlockConflictError,
            VerificationConflict,
            CardVisibilityConflict,
        ),
    )


def is_verification_rejected(error: Exception) -> bool:
    return _caused_by(error, (VerificationInputRejected,))


def is_card_input_rejected(error: Exception) -> bool:
    return _caused_by(error, (CardInputRejected,))


def is_visibility_input_rejected(error: Exception) -> bool:
    return _caused_by(error, (CardVisibilityInputRejected,))


class MutationReceiptMiddleware(Middleware):
    """Attach typed metadata without changing command data or authorization."""

    async def on_call_tool(self, context, call_next):
        name = context.message.name
        if name == "call_raw_tool":
            name = (context.message.arguments or {}).get("name", name)
        if name in READ_ONLY_TOOLS:
            return await call_next(context)
        request_id = uuid4().hex
        if name == "create_card":
            arguments = context.message.arguments or {}
            if context.message.name == "call_raw_tool":
                arguments = arguments.get("arguments") or {}
            if isinstance(arguments, dict) and isinstance(arguments.get("request_uuid"), str):
                try:
                    request_id = UUID(arguments["request_uuid"]).hex
                except ValueError:
                    pass  # Invalid input is classified by the tool, never echoed as a receipt ID.
        try:
            result = await call_next(context)
        except AuthorizationError:
            raise
        except Exception as error:
            conflict = is_revision_conflict(error)
            timer_conflict = name == "change_card_checkitem_work" and is_active_work_timer_conflict(error)
            visibility_rejected = is_visibility_input_rejected(error)
            card_rejected_cause = _find_cause(error, (CardInputRejected,))
            card_rejected = card_rejected_cause is not None
            validation_cause = _find_cause(error, (FastMcpValidationError, PydanticValidationError))
            input_invalid = validation_cause is not None
            lease_error = _find_cause(error, (CardLeaseError,))
            rejected = (
                lease_error is not None
                or is_verification_rejected(error)
                or visibility_rejected
                or card_rejected
                or timer_conflict
                or input_invalid
            )
            receipt = MutationReceipt(
                request_id=request_id,
                tool=name,
                outcome="not_applied" if conflict or rejected else "unknown",
                revision_conflict=conflict,
                next_action="read_and_review" if conflict or rejected else "read_resource",
            )
            card_rejected_detail = str(card_rejected_cause).strip() if card_rejected_cause else ""
            validation_detail = str(validation_cause).strip().splitlines()[0][:300] if validation_cause else ""
            return ToolResult(
                content="Card already leased. Stop work and read the card."
                if isinstance(lease_error, CardLeaseConflictError)
                else "Board slot capacity reached. Wait for an available slot."
                if isinstance(lease_error, BoardSlotCapacityError)
                else "Lease expired, mismatched or superseded. Stop and read the card."
                if isinstance(lease_error, CardLeaseInvalidTokenError)
                else "Invalid work slot parameters."
                if lease_error
                else "Revision conflict; read and review a new request."
                if conflict
                else "Another work timer is running. Review the active timer before starting another."
                if timer_conflict
                else "Visibility input rejected; read the card and review the confirmation."
                if visibility_rejected
                else (
                    f"Card input rejected: {card_rejected_detail}"
                    if card_rejected_detail
                    else "Card input rejected; read the card and review the details."
                )
                if card_rejected
                else (
                    f"Invalid tool arguments: {validation_detail}"
                    if validation_detail
                    else "Invalid tool arguments; review the tool schema and retry."
                )
                if input_invalid
                else "Verification input rejected; read the card and review the submission."
                if rejected
                else "Mutation outcome unknown; read the resource before retrying.",
                is_error=True,
                meta={"mutation_receipt": receipt.model_dump(exclude_none=True)},
            )
        if result.meta and "mutation_receipt" in result.meta:
            return result
        data = result.structured_content
        # Explicit disclosure and duplicate previews await a human decision.
        # Successful idempotent replays remain applied despite changed=False.
        human_action_required = isinstance(data, dict) and (
            (name in {"upload_card_attachment", "update_card"} and data.get("confirmation_required") is True)
            or (
                data.get("changed") is False
                and (
                    (
                        name in {"change_card_visibility", "update_card"}
                        and data.get("status") == "human_action_required"
                    )
                    or (
                        name == "cross_board_card"
                        and data.get("operation") in {"clone", "move"}
                        and data.get("status") == "confirmation_required"
                    )
                )
            )
        )
        receipt = MutationReceipt(
            request_id=request_id,
            tool=name,
            outcome="unknown" if result.is_error else "not_applied" if human_action_required else "applied",
            next_action="read_resource" if result.is_error else "read_and_review" if human_action_required else "none",
        )
        if name == "create_card" and not result.is_error and isinstance(data, dict):
            if isinstance(data.get("uid"), str) and isinstance(data.get("project_uid"), str):
                receipt.card_uid = data["uid"]
                receipt.project_uid = data["project_uid"]
        return ToolResult(
            content=result.content,
            structured_content=result.structured_content,
            is_error=result.is_error,
            meta={**(result.meta or {}), "mutation_receipt": receipt.model_dump(exclude_none=True)},
        )
