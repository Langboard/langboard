from collections.abc import Callable
from functools import wraps
from inspect import signature
from typing import Any, TypeGuard
from urllib.parse import urlsplit
from fastmcp import FastMCP
from fastmcp.exceptions import AuthorizationError
from fastmcp.server.auth import require_scopes
from fastmcp.server.dependencies import resolve_dependencies
from fastmcp.server.middleware import AuthMiddleware, Middleware
from fastmcp.server.transforms.search import RegexSearchTransform
from fastmcp.utilities.async_utils import call_sync_fn_in_threadpool
from langboard_shared.core.utils.decorators import class_instance
from langboard_shared.domain.models import Bot, User
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.CardVisibilityPolicy import (
    reset_customer_only_audience,
    set_customer_only_audience,
)
from langboard_shared.Env import Env
from mcp.types import Icon
from starlette.responses import JSONResponse
from ..mcp_tools.RoleChecker import McpRoleChecker
from ..middlewares import McpAuthMiddleware
from ..middlewares.McpAuthMiddleware import mcp_auth_context
from .AgentPolicy import AGENT_POLICY
from .Annotations import ToolAnnotationTransform
from .Dependencies import with_native_dependencies
from .ExecutionHistory import execution_scope, safe_scope
from .OAuth import (
    NativeOAuthMiddleware,
    create_customer_oauth_provider,
    create_oauth_provider,
    get_required_oauth_scopes,
)
from .Providers import (
    create_agent_core_provider,
    create_compatibility_provider,
    create_customer_agent_provider,
    create_native_agent_provider,
    create_native_domain_provider,
    create_native_skill_provider,
    create_raw_primitive_provider,
)
from .Receipts import MutationReceiptMiddleware
from .ResponseBudget import ReadResponseBudgetMiddleware
from .Telemetry import ToolTelemetryMiddleware
from .Tool import McpTool
from .ToolGroupMiddleware import ToolGroupMiddleware


RAW_DISCOVERY_TOOLS = frozenset({"search_raw_tools", "call_raw_tool"})

CUSTOMER_AGENT_POLICY = (
    "Langboard Customer MCP workspace.\n"
    "1. Only customer-shared (SHARED) cards and readable project wikis are accessible here.\n"
    "2. Internal, private, and whisper cards/comments are strictly hidden by server policy.\n"
    "3. Cards created through this endpoint are automatically created with SHARED visibility.\n"
    "4. Follow server workflow_stage and column metadata from get_project_identity before creating cards.\n"
    "5. Prefer clean Markdown or A2UI blocks when drafting structured cards and comments."
)


class CustomerAudienceMiddleware(Middleware):
    """Hard-enforce customer-only (SHARED) visibility for every request on /mcp/customer."""

    async def on_request(self, context, call_next):
        token = set_customer_only_audience(True)
        try:
            return await call_next(context)
        finally:
            reset_customer_only_audience(token)


def _create_fastmcp(discovery_tools: frozenset[str] = frozenset(), *, profile: str | None = None) -> FastMCP:
    return FastMCP(
        Env.PROJECT_NAME,
        instructions=AGENT_POLICY,
        strict_input_validation=True,
        mask_error_details=True,
        middleware=[ToolTelemetryMiddleware(profile), ToolGroupMiddleware(discovery_tools)],
    )


@class_instance()
class McpServer:
    def __init__(self):
        self.mcp = _create_fastmcp()
        self.agent_mcp = None
        self._modern_command_mcp: FastMCP | None = None
        self._streamable_http_app = None
        self.oauth_discovery_routes = []
        self.customer_oauth_discovery_routes = []

    def get_modern_command_server(self) -> FastMCP:
        """Reuse native validation and middleware for versioned JSON command fields."""
        if self._modern_command_mcp is None:
            app = _create_fastmcp()
            app.add_middleware(ReadResponseBudgetMiddleware())
            app.add_provider(create_native_domain_provider(self._wrap_tool, modern_annotations=True))
            self._modern_command_mcp = app
        return self._modern_command_mcp

    def get_http_app(self, profile: str = "compatibility") -> tuple[Any, FastMCP]:
        """Build the MCP transport or fail application startup."""

        allowed_hosts, allowed_origins = _get_transport_security_allowlists()
        app = _create_fastmcp(RAW_DISCOVERY_TOOLS if profile == "raw" else frozenset(), profile=profile)
        if profile in {"agent", "raw"}:
            app.add_middleware(MutationReceiptMiddleware())
            app.add_middleware(ReadResponseBudgetMiddleware())

        providers = {
            "compatibility": create_compatibility_provider,
            "agent": create_agent_core_provider,
            "raw": create_raw_primitive_provider,
        }
        if profile not in providers:
            raise ValueError(f"Unknown MCP profile: {profile}")
        app.add_provider(providers[profile](self._wrap_tool))
        app.add_provider(create_native_skill_provider())
        if profile == "raw":
            app.add_transform(
                RegexSearchTransform(max_results=5, search_tool_name="search_raw_tools", call_tool_name="call_raw_tool")
            )
            app.add_transform(ToolAnnotationTransform())

        http_app = app.http_app(
            path="/stream",
            stateless_http=True,
            allowed_hosts=allowed_hosts,
            allowed_origins=allowed_origins,
        )
        http_app.add_middleware(McpAuthMiddleware)

        if profile == "agent":
            self.agent_mcp = app
        if profile == "compatibility":
            self.mcp = app
        return http_app, app

    def get_oauth_http_app(self):
        """Expose an opt-in OAuth transport beside the unchanged legacy transport."""
        if not Env.MCP_OAUTH_ENABLED:
            self.oauth_discovery_routes = []
            return None

        auth = create_oauth_provider()
        if auth is None:
            self.oauth_discovery_routes = []
            return None
        required_scopes = getattr(auth, "required_scopes", None) or get_required_oauth_scopes()
        app = FastMCP(
            Env.PROJECT_NAME,
            instructions=AGENT_POLICY,
            icons=[Icon(src=f"{Env.PUBLIC_UI_URL}/images/favicon.ico")],
            website_url=Env.PUBLIC_UI_URL,
            auth=auth,
            strict_input_validation=True,
            mask_error_details=True,
            middleware=[
                AuthMiddleware(auth=require_scopes(*required_scopes)),
                NativeOAuthMiddleware(),
                ToolTelemetryMiddleware("oauth"),
                MutationReceiptMiddleware(),
                ReadResponseBudgetMiddleware(),
            ],
        )
        app.add_provider(create_native_agent_provider(self._wrap_tool))
        app.add_provider(create_native_skill_provider())

        @app.custom_route("/readyz", methods=["GET"])
        async def oauth_readiness(request):
            result = await auth.storage_readiness()
            return JSONResponse(
                result,
                status_code=200 if result["status"] == "ready" else 503,
                headers={"Cache-Control": "no-store"},
            )

        hosts, origins = _get_transport_security_allowlists()
        self.oauth_discovery_routes = auth.get_well_known_routes(mcp_path="/stream")
        return app.http_app(path="/stream", stateless_http=True, allowed_hosts=hosts, allowed_origins=origins)

    def get_customer_oauth_http_app(self):
        """Expose the public Langboard Customer OAuth MCP endpoint (/mcp/customer)."""
        if not Env.MCP_OAUTH_ENABLED:
            self.customer_oauth_discovery_routes = []
            return None

        auth = create_customer_oauth_provider()
        if auth is None:
            self.customer_oauth_discovery_routes = []
            return None
        required_scopes = getattr(auth, "required_scopes", None) or get_required_oauth_scopes()
        app = FastMCP(
            f"{Env.PROJECT_NAME} Customer",
            instructions=CUSTOMER_AGENT_POLICY,
            icons=[Icon(src=f"{Env.PUBLIC_UI_URL}/images/langboard-customer-icon.png")],
            website_url=Env.PUBLIC_UI_URL,
            auth=auth,
            strict_input_validation=True,
            mask_error_details=True,
            middleware=[
                AuthMiddleware(auth=require_scopes(*required_scopes)),
                NativeOAuthMiddleware(check_employee_policy=False),
                CustomerAudienceMiddleware(),
                ToolTelemetryMiddleware("customer_oauth"),
                MutationReceiptMiddleware(),
                ReadResponseBudgetMiddleware(),
            ],
        )
        app.add_provider(create_customer_agent_provider(self._wrap_tool))

        @app.custom_route("/readyz", methods=["GET"])
        async def customer_oauth_readiness(request):
            result = await auth.storage_readiness()
            return JSONResponse(
                result,
                status_code=200 if result["status"] == "ready" else 503,
                headers={"Cache-Control": "no-store"},
            )

        hosts, origins = _get_transport_security_allowlists()
        self.customer_oauth_discovery_routes = auth.get_well_known_routes(mcp_path="/stream")
        return app.http_app(path="/stream", stateless_http=True, allowed_hosts=hosts, allowed_origins=origins)

    def _wrap_tool(self, tool_name: str, handler: Callable[..., Any]):
        sig = signature(handler)
        native_handler = with_native_dependencies(handler)
        tool_data = McpTool.get_tool(tool_name)
        exclude = tool_data.get("exclude", []) if tool_data else []

        # Filter out excluded parameters from the signature
        filtered_params = [param for name, param in sig.parameters.items() if name not in exclude]
        filtered_sig = sig.replace(parameters=filtered_params)

        async def invoke(**kwargs):
            auth_data = mcp_auth_context.get()
            auth_value: User | Bot | None = auth_data.get("user_or_bot") if auth_data else None

            if not self._validate_auth(auth_value, tool_name):
                raise AuthorizationError("Authentication required")

            scope = execution_scope.get()
            if scope is not None:
                resolved = await call_sync_fn_in_threadpool(safe_scope, auth_value, handler, kwargs)
                if resolved:
                    scope.update(resolved)

            if not await call_sync_fn_in_threadpool(self._validate_role, auth_value, handler, **kwargs):
                raise AuthorizationError("Insufficient permissions")

            if set(kwargs).intersection(exclude):
                raise ValueError("Injected arguments are not allowed")
            async with resolve_dependencies(native_handler, kwargs) as arguments:
                return await native_handler(**arguments)

        @wraps(handler)
        async def wrapper(**kwargs):
            from .NativeConsent import native_call_boundary

            async with native_call_boundary(tool_name, kwargs):
                return await invoke(**kwargs)

        # Use the filtered signature so FastMCP only sees the non-excluded parameters
        setattr(wrapper, "__signature__", filtered_sig)

        return wrapper

    def _validate_auth(self, user_or_bot: User | Bot | None, tool_name: str) -> TypeGuard[User | Bot]:
        if not isinstance(user_or_bot, (User, Bot)):
            return False

        tool_data = McpTool.get_tool(tool_name)
        if not tool_data:
            return False

        accessible_type = tool_data.get("accessible_type", "all")
        if accessible_type == "all":
            return True
        elif accessible_type == "user" and isinstance(user_or_bot, User):
            return True
        elif accessible_type == "bot" and isinstance(user_or_bot, Bot):
            return True

        return False

    def _validate_role(
        self,
        user_or_bot: User | Bot | None,
        handler: Callable[..., Any],
        **kwargs: Any,
    ) -> bool:
        if not isinstance(user_or_bot, (User, Bot)):
            return False
        service = DomainService()
        try:
            return McpRoleChecker(service).check_permission(handler, user_or_bot, kwargs)
        finally:
            service.close()


def _get_transport_security_allowlists() -> tuple[list[str], list[str]]:
    allowed_hosts = Env.MCP_ALLOWED_HOSTS or _get_default_allowed_hosts()
    allowed_origins = Env.MCP_ALLOWED_ORIGINS or _get_default_allowed_origins()
    _reject_global_wildcards(allowed_hosts, "MCP_ALLOWED_HOSTS")
    _reject_global_wildcards(allowed_origins, "MCP_ALLOWED_ORIGINS")
    return allowed_hosts, allowed_origins


def _get_default_allowed_hosts() -> list[str]:
    hosts = {
        _url_host(Env.API_URL),
        _url_hostname(Env.API_URL),
        _url_host(Env.MCP_OAUTH_BASE_URL),
        _url_hostname(Env.MCP_OAUTH_BASE_URL),
        Env.API_HOST,
        f"{Env.API_HOST}:{Env.API_PORT}",
    }
    if Env.ENVIRONMENT == "development":
        hosts.update({"localhost", "localhost:*", "127.0.0.1", "127.0.0.1:*", "[::1]", "[::1]:*", "testserver"})
    return sorted(host for host in hosts if host)


def _get_default_allowed_origins() -> list[str]:
    origins = {
        _url_origin(Env.API_URL),
        _url_origin(Env.PUBLIC_UI_URL),
        _url_origin(Env.MCP_OAUTH_BASE_URL),
    }
    if Env.ENVIRONMENT == "development":
        origins.update({"http://localhost:*", "http://127.0.0.1:*", "http://[::1]:*"})
    return sorted(origin for origin in origins if origin)


def _url_host(url: str) -> str:
    return urlsplit(url).netloc


def _url_hostname(url: str) -> str:
    return urlsplit(url).hostname or ""


def _url_origin(url: str) -> str:
    parsed = urlsplit(url)
    return f"{parsed.scheme}://{parsed.netloc}" if parsed.scheme and parsed.netloc else ""


def _reject_global_wildcards(values: list[str], setting_name: str) -> None:
    unsafe_values = {"*", "http://*", "https://*"}
    if any(value in unsafe_values for value in values):
        raise ValueError(f"{setting_name} cannot contain a global wildcard")
