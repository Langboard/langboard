from langboard.mcp_integration.Providers import CUSTOMER_AGENT_TOOLS
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.services.CardVisibilityPolicy import (
    CardVisibility,
    CardVisibilityContext,
    card_visibility_scope,
    default_card_visibility,
    is_customer_only_audience,
    reset_customer_only_audience,
    set_customer_only_audience,
)


def test_customer_only_audience_blocks_internal_private_and_whisper_even_for_internal_members():
    internal_ctx = CardVisibilityContext(
        channel=CollaborationChannel.Mcp,
        active=True,
        project_member=True,
        internal_member=True,
        can_update_card=True,
        actor_user_id=42,
    )
    assert is_customer_only_audience() is False
    assert internal_ctx.can_read_card(CardVisibility.Internal) is True
    assert internal_ctx.can_read_card(CardVisibility.Private, owner_user_id=42) is True

    token = set_customer_only_audience(True)
    try:
        assert is_customer_only_audience() is True
        assert internal_ctx.can_read_card(CardVisibility.Shared) is True
        assert internal_ctx.can_read_card(CardVisibility.Internal) is False
        assert internal_ctx.can_read_card(CardVisibility.Private, owner_user_id=42) is False
        assert internal_ctx.can_use_whisper is False
        assert internal_ctx.can_change_visibility(CardVisibility.Shared, CardVisibility.Internal, confirmed=True) is False
        assert default_card_visibility(42, [42]) == CardVisibility.Shared
        assert default_card_visibility(42, [42, 99]) == CardVisibility.Shared

        sql = str(card_visibility_scope(internal_ctx).compile(compile_kwargs={"literal_binds": True}))
        assert "SHARED" in sql
        assert "INTERNAL" not in sql
        assert "PRIVATE" not in sql
    finally:
        reset_customer_only_audience(token)

    assert is_customer_only_audience() is False
    assert internal_ctx.can_read_card(CardVisibility.Internal) is True


def test_customer_agent_tools_exclude_raw_admin_destructive_and_secret_tools():
    forbidden = {
        "search_raw_tools",
        "call_raw_tool",
        "update_card",
        "create_project",
        "add_project_people",
        "update_wiki",
        "patch_wiki_content",
        "create_project_wiki",
        "get_shared_user_activities",
    }
    assert CUSTOMER_AGENT_TOOLS.isdisjoint(forbidden)
    assert {"get_projects", "list_project_cards", "create_card", "change_card_comment", "read_wiki_content"}.issubset(
        CUSTOMER_AGENT_TOOLS
    )
