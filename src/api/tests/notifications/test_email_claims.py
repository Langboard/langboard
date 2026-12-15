"""Mail workers share ordering and skip locked rows within a transaction."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import pytest
from langboard_shared.core.db import DbSession
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.types import SafeDateTime
from langboard_shared.domain.models import NotificationEmailDelivery, ProjectActivityEmailDelivery
from langboard_shared.domain.models.NotificationEmailDelivery import NotificationEmailDeliveryStatus
from langboard_shared.domain.models.UserNotification import NotificationType
from langboard_shared.infrastructure.repositories.factory.NotificationEmailDeliveryRepository import (
    NotificationEmailDeliveryRepository,
)
from langboard_shared.infrastructure.repositories.factory.ProjectActivityEmailDeliveryRepository import (
    ProjectActivityEmailDeliveryRepository,
)
from sqlalchemy.orm import Session


@pytest.mark.parametrize(
    "repository_type", [NotificationEmailDeliveryRepository, ProjectActivityEmailDeliveryRepository]
)
def test_claim_order_and_competing_workers(board, repository_type):
    engine = DbEngine.get_main_engine()
    model = repository_type.model_cls()
    model.__table__.create(engine)
    repository = repository_type(lambda _: None, lambda _: None)
    now = SafeDateTime.now()
    with Session(engine) as db, db.begin():
        for i in (2, 1, 3):
            row = (
                NotificationEmailDelivery(
                    notification_id=i,
                    receiver_id=board[1].id,
                    notification_type=NotificationType.ProjectInvited,
                    preferred_lang="en-US",
                    template_name="invited",
                    recipient_email="reader@example.invalid",
                )
                if model is NotificationEmailDelivery
                else ProjectActivityEmailDelivery(
                    project_id=board[2].id,
                    activity_table="activity",
                    activity_id=i,
                    recipient_email="reader@example.invalid",
                )
            )
            row.id = i
            row.created_at = now
            db.add(row)

    with DbSession.atomic():
        first = repository.claim_pending(1)
        assert [row.id for row in first] == [1]
        assert first[0].status == NotificationEmailDeliveryStatus.Preparing
        assert first[0].claimed_at is not None
        if engine.dialect.name == "postgresql":
            with ThreadPoolExecutor(max_workers=1) as worker:
                second = worker.submit(repository.claim_pending, 1).result(timeout=5)
                assert [row.id for row in second] == [2]

    def claim_digest(when):
        return repository.claim_due_pending(1, now=when, window_seconds=60, max_wait_seconds=120)

    assert claim_digest(now) == []
    due = claim_digest(now + timedelta(minutes=3))
    assert [row.id for row in due] == ([3] if engine.dialect.name == "postgresql" else [2, 3])
    assert all(row.status == NotificationEmailDeliveryStatus.Preparing for row in due)
    assert repository.claim_pending(1) == []
