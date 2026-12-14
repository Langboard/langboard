"""Standard hints for modern profiles; authorization remains independent."""

from fastmcp.server.transforms import Transform
from mcp_types import ToolAnnotations


class ToolAnnotationTransform(Transform):
    """Attach hints to synthetic tools without altering their call handlers."""

    async def list_tools(self, tools):
        return [tool.model_copy(update={"annotations": tool_annotations(tool.name)}) for tool in tools]

    async def get_tool(self, name, call_next, *, version=None):
        tool = await call_next(name, version=version)
        return tool.model_copy(update={"annotations": tool_annotations(tool.name)}) if tool is not None else None


# Reviewed query entry points. Do not infer read-only behavior from a name prefix.
READ_ONLY_TOOLS = frozenset(
    {
        "list_card_reminders",
        "get_project",
        "get_project_workflow_stages",
        "search_card_compaction_metadata",
        "read_project_document",
        "search_project_document",
        "get_secret_reference_metadata",
        "list_secret_references",
        "get_secret_input_status",
        "list_secret_reference_history",
        "diagnose_connection",
        "get_projects",
        "get_starred_projects",
        "get_project_identity",
        "get_connection_context",
        "get_card_app_resources",
        "get_card_signals",
        "list_card_signal_resources",
        "list_card_signal_candidates",
        "list_card_app_requests",
        "list_card_app_executions",
        "get_card_app_mcp_tools",
        "list_project_cards",
        "search_project_cards",
        "query_langboard",
        "get_card_bundle",
        "list_card_approval_rounds",
        "list_bot_approval_rounds",
        "get_card_timeline",
        "get_card_creation_receipt",
        "get_card_execution_receipts",
        "get_card_delta",
        "preview_card_work_plan",
        "list_my_work",
        "list_project_members",
        "get_project_assigned_users",
        "get_project_columns",
        "get_project_labels",
        "get_project_label_catalog",
        "get_project_checklists",
        "get_global_relationships",
        "read_card_attachment",
        "read_card_document",
        "search_card_document",
        "read_card_images",
        "get_card_linked_wikis",
        "get_public_card_metadata",
        "get_public_card_metadata_by_key",
        "get_card_metadata",
        "get_card_metadata_by_key",
        "get_wiki_metadata",
        "get_wiki_metadata_by_key",
        "list_project_wikis",
        "read_wiki_content",
        "read_wiki",
        "list_wiki_revisions",
        "read_wiki_revision",
        "get_unread_notifications",
        "get_employee_status",
        "list_employees",
        "get_shared_user_activities",
        "search_project_people",
        "get_project_activities",
        "get_card_activities",
        "get_wiki_activities",
        "get_project_column_activities",
        "get_current_user_activities",
        "get_my_work_cards",
        "is_project_available",
        "is_project_assignee",
        "get_project_bot_scopes",
        "get_card_bot_scopes",
        "get_column_bot_scopes",
        "get_project_column_bot_scopes",
        "get_bot_schedules_by_project",
        "get_bot_schedules_by_card",
        "get_bot_schedules_by_column",
        "get_column_bot_schedules",
        "get_bot_hook",
        "search_raw_tools",
    }
)


def tool_annotations(name: str) -> ToolAnnotations:
    """Keep unreviewed operations and the generic Raw proxy conservative."""
    read_only = name in READ_ONLY_TOOLS
    return ToolAnnotations(
        read_only_hint=read_only,
        destructive_hint=not read_only,
        # Work plans require the original request ID, reviewed revision and unchanged plan on replay.
        idempotent_hint=read_only or name == "apply_card_work_plan",
        open_world_hint=True,
    )
