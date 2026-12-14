"""Keep a creation key and its card in the same native transaction."""

from collections.abc import Callable
from hashlib import sha256
from json import dumps
from uuid import UUID
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import Bot, User
from langboard_shared.domain.models.CardCreationReceipt import CardCreationReceipt
from langboard_shared.domain.services import DomainService
from sqlalchemy.exc import IntegrityError
from ..domain import CardInputRejected


def creation_key(request_uuid: str) -> str:
    try:
        return str(UUID(str(request_uuid)))
    except ValueError as exc:
        raise CardInputRejected("Invalid card creation request UUID") from exc


def _receipt_query(actor: User | Bot, key: str):
    return SqlBuilder.select.table(CardCreationReceipt).where(
        CardCreationReceipt.actor_type == ("user" if isinstance(actor, User) else "bot"),
        CardCreationReceipt.actor_id == actor.id,
        CardCreationReceipt.request_uuid == key,
    )


def _readable_result(service, actor, project_uid, card_id):
    resolved = service.card.resolve_readable_card(
        project_uid, card_id, actor, CollaborationChannel.Mcp, metadata_only=True
    )
    if resolved is None:
        return None
    project, card, _ = resolved
    return {"uid": card.get_uid(), "project_uid": project.get_uid()}


def lookup_creation(service: DomainService, actor: User | Bot, project_uid: str, request_uuid: str) -> dict:
    """Never distinguish an absent receipt from one whose card is no longer readable."""
    key = creation_key(request_uuid)
    with DbSession.use(readonly=False) as db:
        receipt = db.exec(_receipt_query(actor, key)).first()
        result = _readable_result(service, actor, project_uid, receipt.card_id) if receipt else None
    if not result:
        return {"request_id": UUID(key).hex, "outcome": "unknown"}
    return {"request_id": UUID(key).hex, "outcome": "applied", **result}


def _digest(project_uid: str, intent: list) -> str:
    return sha256(dumps([project_uid, *intent], ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def create_once(
    service: DomainService,
    actor: User | Bot,
    project_uid: str,
    request_uuid: str,
    intent: list,
    create: Callable[[], tuple],
) -> dict:
    key = creation_key(request_uuid)
    digest = _digest(project_uid, intent)
    reservation = CardCreationReceipt(
        actor_id=actor.id,
        actor_type="user" if isinstance(actor, User) else "bot",
        request_uuid=key,
        payload_digest=digest,
    )
    with DbSession.atomic() as db, db.savepoint():
        try:
            with db.savepoint():
                db.insert(reservation)
        except IntegrityError:
            previous = db.exec(_receipt_query(actor, key)).first()
            if previous is None:
                raise
            if previous.payload_digest != digest:
                # Older clients reserved a nullable field immediately before priority.
                legacy = [*intent[:-1], None, intent[-1]] if len(intent) == 5 else None
                if legacy is None or previous.payload_digest != _digest(project_uid, legacy):
                    raise CardInputRejected("Card creation request UUID already used with different input")
            result = _readable_result(service, actor, project_uid, previous.card_id)
            if result is None:
                raise CardInputRejected("Original card is unavailable in this project")
            return {**result, "replayed": True}
        card, result = create()
        reservation.card_id = card.id
        db.update(reservation)
        return result
