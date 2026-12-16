from ...core.domain import BaseDomainService


class CardChildService(BaseDomainService):
    """Child mutations advance the owning card's unread cursor."""

    def _mark_card_changed_for_unread(self, card, target_type: str, target_id=None) -> None:
        from .factory.CardService import CardService

        self._get_service(CardService).mark_card_changed(card, target_type, target_id)
