"""Read-only LangboardQL MCP tool for token-efficient, batched graph queries."""

from typing import Annotated, Any
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import User
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.LangboardQL import execute_langboardql
from pydantic import Field
from ..mcp_integration import McpTool


@McpTool.add(
    "user",
    description=(
        "Execute a read-only LangboardQL query to fetch exact boards, cards, recent comments, workState, "
        "and 1-2 hop relationship fields in one batched call. Prefer this over multiple list/bundle calls "
        "to minimize round trips and token usage. Roots: boards(query, first), board(boardUid), "
        "card(boardUid, cardUid), cards(boardUid, filter, orderBy, first, after), "
        "myWork(filter, orderBy, first, after). orderBy: PRIORITY | UPDATED_DESC | CREATED_DESC | DEADLINE_ASC. "
        "Limits: read-only, max depth 5, max first 25, max relationships depth 2, max 32KB response. "
        "See skill://langboard/references/langboardql.md for copy-paste query patterns."
    ),
)
def query_langboard(
    user: User,
    service: DomainService,
    query: Annotated[
        str,
        Field(
            description=(
                "Read-only GraphQL query selecting only needed fields. Example: "
                "'{ cards(boardUid: \"...\", filter: { blockerState: BLOCKED }, first: 10) "
                "{ nodes { uid title priority workState { workflowStage blockerState } "
                "relationships(types: [\"blocks\"], direction: INCOMING, depth: 1) { card { uid title } } } } }'"
            )
        ),
    ],
    variables: Annotated[
        dict[str, Any] | None,
        Field(description="Optional GraphQL variable bindings (e.g. {\"boardUid\": \"...\"})."),
    ] = None,
) -> dict[str, Any]:
    """Run a bounded read-only LangboardQL query under the caller's native MCP permissions."""
    return execute_langboardql(
        query,
        user=user,
        service=service,
        variables=variables,
        channel=CollaborationChannel.Mcp,
    )
