"""The app connection that created a card may replace its body; nothing else of the card."""

import re
from hashlib import sha256
from json import dumps
from ...core.db import DbSession, EditorContentModel
from ...core.exceptions.CardDescriptionConflict import CardDescriptionConflict
from ..models import Project, User
from .AppCardScope import require_app_card_scope
from .AppConnectionAuthentication import authenticate_connection_credential
from .AppExecutionGrant import AppExecutionCredentialDenied
from .AppGovernance import AppGovernanceDenied, _current, lock_policy_mutation
from .DomainService import DomainService


class AppCardDescriptionConflict(Exception):
    """The card body changed after the app read it."""


def description_revision(content) -> str:
    """The content hash the native card bundle reports as the description revision."""
    encoded = dumps(content, ensure_ascii=False, separators=(",", ":"), sort_keys=True, default=str).encode()
    return sha256(encoded).hexdigest()


def replace_app_card_description(token, project_id, card_id, description, expected_revision=None):
    """Replace the body of a card this connection created, under the grants that created it.

    An omitted ``expected_revision`` replaces the body unconditionally. The
    capability that creates cards is the one that finishes its own card.
    """
    if not isinstance(description, str) or len(description) > 100000:
        raise ValueError("Invalid card description")
    if expected_revision is not None and (
        not isinstance(expected_revision, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_revision)
    ):
        raise ValueError("Invalid description revision")
    service = DomainService()
    try:
        with DbSession.atomic() as db:
            lock_policy_mutation(db)
            try:
                principal = authenticate_connection_credential(token)
            except AppGovernanceDenied as exc:
                raise AppExecutionCredentialDenied() from exc
            card, *_ = require_app_card_scope(
                db, principal, project_id, card_id, capability="cards.create", role_action="card_update"
            )
            current = card.description.content if card.description is not None else ""
            revision = description_revision(current)
            if expected_revision is not None and expected_revision.lower() != revision:
                raise AppCardDescriptionConflict()
            if current == description:
                return {"card_uid": card.get_uid(), "revision": revision, "changed": False}
            project = _current(db, Project, project_id)
            actor = _current(db, User, principal.owner_id)
            try:
                service.card.update(
                    actor,
                    project,
                    card,
                    {"description": EditorContentModel(content=description)},
                    expected_description=current,
                )
            except CardDescriptionConflict as exc:
                raise AppCardDescriptionConflict() from exc
            content = card.description.content if card.description is not None else ""
            return {"card_uid": card.get_uid(), "revision": description_revision(content), "changed": True}
    finally:
        service.close()
