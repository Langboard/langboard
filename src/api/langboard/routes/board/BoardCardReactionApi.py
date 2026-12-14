from typing import Literal

from fastapi import Request
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.core.filter import AuthFilter
from langboard_shared.core.routing import AppRouter, BaseFormModel, JsonResponse, form_model
from langboard_shared.domain.models import Card, CardReaction, ProjectRole, User
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.filter import RoleFilter
from langboard_shared.security import Auth, RoleFinder

from .CardAccess import require_visible_card


@form_model
class CardReactionForm(BaseFormModel):
    reaction: Literal["check-mark", "confusing", "eyes", "heart", "laughing", "party-popper", "rocket", "thumbs-down", "thumbs-up"]
    active: bool


@AppRouter.api.get("/board/{project_uid}/card/{card_uid}/reactions", tags=["Board.Card"])
@RoleFilter.add(ProjectRole, [ProjectRoleAction.Read], RoleFinder.project)
@AuthFilter.add("user")
def get_card_reactions(
    project_uid: str,
    card_uid: str,
    request: Request,
    actor: User = Auth.scope("user"),
    service: DomainService = DomainService.scope(),
) -> JsonResponse:
    card = require_visible_card(project_uid, card_uid, request, actor, service)
    with DbSession.use(readonly=False):
        reactions = service.reaction.get_api_map(CardReaction, card).get(card.id, {})
    return JsonResponse(content={"reactions": reactions}, headers={"Cache-Control": "no-store"})


@AppRouter.api.put("/board/{project_uid}/card/{card_uid}/reactions", tags=["Board.Card"])
@RoleFilter.add(ProjectRole, [ProjectRoleAction.Read], RoleFinder.project)
@AuthFilter.add("user")
def set_card_reaction(
    project_uid: str,
    card_uid: str,
    request: Request,
    form: CardReactionForm,
    actor: User = Auth.scope("user"),
    service: DomainService = DomainService.scope(),
) -> JsonResponse:
    card = require_visible_card(project_uid, card_uid, request, actor, service)
    with DbSession.atomic() as db:
        # Keep parallel or retried writes deterministic, including the first reaction.
        db.exec(SqlBuilder.select.table(Card).where(Card.id == card.id).with_for_update()).first()
        card = require_visible_card(project_uid, card_uid, request, actor, service)
        service.reaction.set_active(actor, CardReaction, card, form.reaction, form.active)
        reactions = service.reaction.get_api_map(CardReaction, card).get(card.id, {})
    return JsonResponse(content={"reactions": reactions}, headers={"Cache-Control": "no-store"})
