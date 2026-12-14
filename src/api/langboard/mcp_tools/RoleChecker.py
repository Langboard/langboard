from collections.abc import Callable
from typing import Any
from langboard_shared.domain.models import Bot, ProjectRole, User
from langboard_shared.domain.services.DomainService import DomainService
from langboard_shared.security import RoleSecurity
from ..mcp_integration.RoleFilter import McpRoleFilter


class McpRoleChecker:
    """Apply one MCP role policy consistently across all execution transports."""

    def __init__(self, service: DomainService) -> None:
        self.service = service

    def check_permission(
        self,
        method: Callable[..., Any],
        user_or_bot: User | Bot,
        arguments: dict[str, Any],
    ) -> bool:
        """Return whether the actor may invoke a role-filtered MCP method."""

        if not McpRoleFilter.exists(method):
            return True

        role_model, required_actions, role_finder, allowed_all_admin = McpRoleFilter.get_filtered(method)

        if role_model is ProjectRole and any(action != "read" for action in required_actions):
            project_uid = arguments.get("project_uid")
            if isinstance(project_uid, str) and project_uid:
                if self.service is not None:
                    project = self.service.project.get_primary_by_id_like(project_uid)
                    if project is not None and not project.is_writable:
                        return False

        if isinstance(user_or_bot, Bot):
            if role_model is not ProjectRole:
                return True
            return self._has_project_scope(user_or_bot, arguments)

        if allowed_all_admin and user_or_bot.is_admin:
            return True

        return RoleSecurity(role_model).is_authorized(
            user_or_bot.id,
            arguments,
            required_actions,
            role_finder,
        )

    def _has_project_scope(self, bot: Bot, arguments: dict[str, Any]) -> bool:
        project_uid = arguments.get("project_uid")
        if not isinstance(project_uid, str) or not project_uid:
            return False
        return self.service.bot.has_project_access(bot, project_uid)
