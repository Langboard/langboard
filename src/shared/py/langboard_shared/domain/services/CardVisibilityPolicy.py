"""Card and whisper decisions from server-verified, project-scoped facts.

Callers must resolve membership and audience consistently before constructing
this context. A User reached through MCP or an API key is not a human UI actor.
"""

from collections.abc import Collection
from contextvars import ContextVar
from dataclasses import dataclass
from enum import Enum
from sqlalchemy import and_, false, or_, select
from ...core.security.CollaborationChannel import CollaborationChannel as CollaborationChannel


_customer_only_audience: ContextVar[bool] = ContextVar("langboard_customer_only_audience", default=False)


def is_customer_only_audience() -> bool:
    return _customer_only_audience.get()


def set_customer_only_audience(enabled: bool):
    return _customer_only_audience.set(enabled)


def reset_customer_only_audience(token) -> None:
    _customer_only_audience.reset(token)


class PrivateCardAssignmentDenied(PermissionError):
    """Private solo ownership rejects assignees before any persistence or effects."""


class CardVisibilityInputRejected(ValueError):
    """Visibility confirmation input was rejected before invoking persistence."""


class CardVisibilityConflict(ValueError):
    """Reviewed visibility/version no longer matches, before persistence."""


class CardVisibilityDenied(PermissionError):
    """Current visibility policy rejects the transition before persistence."""


class CardVisibility(str, Enum):
    Internal = "INTERNAL"
    Shared = "SHARED"
    Private = "PRIVATE"


@dataclass(frozen=True)
class CardVisibilityContext:
    channel: CollaborationChannel
    active: bool
    project_member: bool
    internal_member: bool | None
    can_update_card: bool = False
    actor_user_id: int | None = None
    employee_member: bool | None = None

    @property
    def can_read_internal(self) -> bool:
        if _customer_only_audience.get():
            return False
        return self.active is True and self.project_member is True and self.internal_member is True

    def is_private_owner(self, owner_user_id: int | None) -> bool:
        if _customer_only_audience.get():
            return False
        return (
            self.channel in (CollaborationChannel.HumanUI, CollaborationChannel.Mcp)
            and self.owns_private_card(owner_user_id)
        )

    def owns_private_card(self, owner_user_id: int | None) -> bool:
        """Current private ownership without implying a general channel grant."""
        return (
            self.active is True
            and self.project_member is True
            and _valid_user_id(self.actor_user_id)
            and _valid_user_id(owner_user_id)
            and self.actor_user_id == owner_user_id
        )

    def can_read_card(self, visibility: CardVisibility, *, owner_user_id: int | None = None) -> bool:
        if self.active is not True or self.project_member is not True:
            return False
        if visibility == CardVisibility.Private:
            return self.is_private_owner(owner_user_id)
        if visibility == CardVisibility.Internal:
            return self.can_read_internal
        return visibility == CardVisibility.Shared

    @property
    def can_use_whisper(self) -> bool:
        if _customer_only_audience.get():
            return False
        return self.channel == CollaborationChannel.HumanUI and self.can_read_internal and self.employee_member is not False

    def can_use_card_whisper(self, visibility: CardVisibility) -> bool:
        return visibility in (CardVisibility.Internal, CardVisibility.Shared) and self.can_use_whisper

    def can_link_cards(
        self,
        source: CardVisibility,
        target: CardVisibility,
        *,
        source_owner_user_id: int | None = None,
        target_owner_user_id: int | None = None,
    ) -> bool:
        if not self.can_read_card(source, owner_user_id=source_owner_user_id) or not self.can_read_card(
            target, owner_user_id=target_owner_user_id
        ):
            return False
        return private_relationship_scopes_match(
            source, target, source_owner_user_id=source_owner_user_id, target_owner_user_id=target_owner_user_id
        )

    def can_change_visibility(
        self,
        current: CardVisibility,
        target: CardVisibility,
        *,
        confirmed: bool = False,
        owner_user_id: int | None = None,
    ) -> bool:
        if not self.can_read_internal or self.can_update_card is not True:
            return False
        choices = (CardVisibility.Internal, CardVisibility.Shared, CardVisibility.Private)
        if current not in choices or target not in choices:
            return False
        if CardVisibility.Private in (current, target):
            # The mutation owner also fences the reviewed version and audits the transition.
            return self.is_private_owner(owner_user_id) and confirmed is True
        if current == target:
            return True
        if target == CardVisibility.Shared:
            return self.channel in (CollaborationChannel.HumanUI, CollaborationChannel.Mcp) and confirmed is True
        return target == CardVisibility.Internal


DEFAULT_CARD_VISIBILITY = CardVisibility.Internal


def _valid_user_id(value: int | None) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def private_relationship_scopes_match(
    source: CardVisibility,
    target: CardVisibility,
    *,
    source_owner_user_id: int | None = None,
    target_owner_user_id: int | None = None,
) -> bool:
    """Pair invariant only; this does not grant access to either endpoint."""
    if CardVisibility.Private not in (source, target):
        return True
    return (
        source == target == CardVisibility.Private
        and _valid_user_id(source_owner_user_id)
        and _valid_user_id(target_owner_user_id)
        and source_owner_user_id == target_owner_user_id
    )


def default_card_visibility(actor_user_id: int | None, participant_user_ids: Collection[int] | None) -> CardVisibility:
    """Use only the current server-resolved participant snapshot at creation.

    Unknown membership never creates an ownerless personal vault. Existing
    cards must not be passed through this default when participants change.
    """
    if _customer_only_audience.get():
        return CardVisibility.Shared
    if (
        _valid_user_id(actor_user_id)
        and participant_user_ids is not None
        and all(_valid_user_id(user_id) for user_id in participant_user_ids)
        and set(participant_user_ids) == {actor_user_id}
    ):
        return CardVisibility.Private
    return DEFAULT_CARD_VISIBILITY


def card_visibility_scope(context: CardVisibilityContext, *, columns=None):
    """Apply the policy before pagination, counts, or existence projections."""
    if columns is None:
        from ..models import Card

        columns = Card.__table__.c
    allowed = [false()]
    for visibility in (CardVisibility.Shared, CardVisibility.Internal):
        if context.can_read_card(visibility):
            allowed.append(columns["visibility"] == visibility.value)
    if context.is_private_owner(context.actor_user_id):
        allowed.append(
            and_(
                columns["visibility"] == CardVisibility.Private.value,
                columns["owner_user_id"] == context.actor_user_id,
            )
        )
    return or_(*allowed)


def card_visibility_scope_by_project(contexts: dict[int, CardVisibilityContext]):
    """Batch current audiences without one predicate per board sharing the same policy."""
    from ..models import Card

    grouped: dict[CardVisibilityContext, list[int]] = {}
    for project_id, context in contexts.items():
        grouped.setdefault(context, []).append(project_id)
    return or_(
        false(),
        *(
            Card.project_id.in_(project_ids) & card_visibility_scope(context)
            for context, project_ids in grouped.items()
        ),
    )


def project_activity_visibility_scope(contexts: dict[int, CardVisibilityContext]):
    """Use the existing activity-feed audience for summary timestamps too."""
    from ..models import Card, ProjectActivity

    grouped: dict[CardVisibilityContext, list[int]] = {}
    for project_id, context in contexts.items():
        grouped.setdefault(context, []).append(project_id)
    scopes = []
    for context, project_ids in grouped.items():
        card_visible = (
            select(Card.id)
            .where(
                Card.id == ProjectActivity.card_id,
                Card.project_id == ProjectActivity.project_id,
                Card.deleted_at.is_(None),
                card_visibility_scope(context),
            )
            .correlate(ProjectActivity)
            .exists()
        )
        scopes.append(
            and_(
                ProjectActivity.project_id.in_(project_ids),
                or_(ProjectActivity.card_id.is_(None), card_visible),
            )
        )
    return or_(false(), *scopes)
