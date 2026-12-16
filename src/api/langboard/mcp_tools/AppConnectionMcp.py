"""App connections for the signed-in account; no board approval takes part."""

from langboard_shared.domain.models import User
from langboard_shared.domain.services.AppConnectionManagement import open_app_session
from langboard_shared.domain.services.AppGovernance import AppGovernanceDenied
from langboard_shared.domain.services.NativeMcpBoundary import native_mcp_boundary
from ..mcp_integration import McpTool


@McpTool.add(
    "user",
    description=(
        "Connect the signed-in account to an installed app and list the boards where that app accepts "
        "cards from this account. Returns a short-lived app credential for the app's own client, which "
        "sends it only to the /apps/v1 endpoints. No board approval is needed: a board is listed when "
        "its managers allow submissions from every account, or when this account already may change its cards."
    ),
)
def connect_app(user: User, app_key: str) -> dict:
    """Return the account's app connection, one credential and its submission boards."""

    # The service reviews each board itself and names boards this account has
    # not approved for the native client, so the board-consent SQL scope
    # cannot apply to it.
    token = native_mcp_boundary.set(None)
    try:
        return open_app_session(user, app_key)
    except AppGovernanceDenied as exc:
        raise ValueError("App is not available for this account") from exc
    finally:
        native_mcp_boundary.reset(token)
