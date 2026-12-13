import asyncio
from kombu.exceptions import OperationalError
from ...core.broker import Broker
from ...core.logger import Logger
from ...core.types import SafeDateTime, SnowflakeID
from ...domain.models import ProjectActivity, ProjectActivityEmailDelivery, ProjectWikiActivity
from ...domain.models.NotificationEmailDelivery import NotificationEmailDeliveryStatus
from ...domain.services import DomainService
from ...domain.services.EmailDigestHelper import build_digest_email_message
from ...domain.services.factory.EmailService import EmailService
from ...Env import Env
from ...helpers import InfraHelper
from .ProjectEmailNotificationQueue import register_project_activity_email_task


logger = Logger.use("project-email-notification")


_FANOUT_RETRY = {
    "autoretry_for": (OperationalError,),
    "retry_backoff": True,
    "retry_backoff_max": 300,
    "retry_jitter": True,
    "retry_kwargs": {"max_retries": 3},
    "acks_late": True,
    "reject_on_worker_lost": True,
}


@Broker.wrap_async_task_decorator(_FANOUT_RETRY)
async def fanout_project_activity_email(activity_table: str, activity_id: SnowflakeID) -> None:
    activity = _get_activity(activity_table, activity_id)
    if activity is None:
        return
    with DomainService.use() as service:
        deliveries = _accept_fanout(service, activity)
    logger.info(
        "Queued board activity email: activity=%s/%s recipients=%d", activity_table, activity_id, len(deliveries)
    )
    if Env.NOTIFICATION_EMAIL_DIGEST_WINDOW_SECONDS <= 0 and EmailService.smtp_configured():
        for delivery in deliveries:
            if delivery.status == NotificationEmailDeliveryStatus.Pending:
                deliver_project_activity_email(activity_table, activity_id, delivery.recipient_email)


def register() -> None:
    register_project_activity_email_task(fanout_project_activity_email)


@Broker.wrap_async_task_decorator
async def deliver_project_activity_email(activity_table: str, activity_id: SnowflakeID, recipient_email: str) -> None:
    await asyncio.to_thread(_deliver_project_activity_email, activity_table, activity_id, recipient_email)


def _deliver_project_activity_email(activity_table: str, activity_id: SnowflakeID, recipient_email: str) -> bool:
    activity = _get_activity(activity_table, activity_id)
    if activity is None:
        return False
    with DomainService.use() as service:
        repository = service.project_email_notification.repo.project_activity_email_delivery
        delivery = repository.accept_one(activity, recipient_email)
        if delivery is None:
            return False
        delivery = repository.claim_one(delivery.id)
        if delivery is None:
            return False
        return _deliver_claimed(service, delivery)


def recover_pending_project_activity_email(limit: int = 8) -> int:
    with DomainService.use() as service:
        repository = service.project_email_notification.repo.project_activity_email_delivery
        for activity in repository.get_pending_fanout(limit):
            try:
                _accept_fanout(service, activity)
            except Exception:
                logger.exception(
                    "Cannot recover project activity email fanout %s/%s", activity.__tablename__, activity.id
                )
                repository.defer_pending_fanout(activity)
        repository.recover_stale(limit)
        if not EmailService.smtp_configured():
            return 0
        window_seconds = Env.NOTIFICATION_EMAIL_DIGEST_WINDOW_SECONDS
        max_wait_seconds = Env.NOTIFICATION_EMAIL_DIGEST_MAX_WAIT_SECONDS
        if window_seconds > 0 and hasattr(repository, "claim_due_pending"):
            deliveries = repository.claim_due_pending(
                limit,
                now=SafeDateTime.now(),
                window_seconds=window_seconds,
                max_wait_seconds=max_wait_seconds,
            )
        else:
            deliveries = repository.claim_pending(limit)

        by_recipient: dict[str, list[ProjectActivityEmailDelivery]] = {}
        for delivery in deliveries:
            by_recipient.setdefault(delivery.recipient_email.casefold(), []).append(delivery)

        completed = 0
        for group in by_recipient.values():
            if len(group) == 1:
                completed += int(_deliver_claimed(service, group[0]))
            else:
                completed += _deliver_claimed_digest(service, group)
        return completed


def _accept_fanout(
    service: DomainService, activity: ProjectActivity | ProjectWikiActivity
) -> list[ProjectActivityEmailDelivery]:
    recipients = service.project_email_notification.get_delivery_recipients(activity)
    return service.project_email_notification.repo.project_activity_email_delivery.accept_recipients(
        activity, [recipient.email for recipient in recipients]
    )


def _deliver_claimed(service: DomainService, delivery: ProjectActivityEmailDelivery) -> bool:
    repository = service.project_email_notification.repo.project_activity_email_delivery
    activity = _get_activity(delivery.activity_table, delivery.activity_id)
    if activity is None:
        repository.complete(delivery, NotificationEmailDeliveryStatus.Suppressed, "Activity is no longer available")
        return False

    try:
        message = service.project_email_notification.prepare_activity_email(activity, delivery.recipient_email)
    except Exception:
        logger.exception("Cannot prepare board activity email %s", delivery.id)
        repository.complete(delivery, NotificationEmailDeliveryStatus.Failed, "Email preparation failed")
        return False
    if message is None:
        repository.complete(delivery, NotificationEmailDeliveryStatus.Suppressed, "Recipient is no longer eligible")
        return False
    if not repository.begin_sending(delivery):
        return False

    try:
        EmailService.attach_attempt_metadata(message, source="project_activity", source_uid=delivery.id.to_short_code())
        accepted = service.email.send_message(message, strict=True)
    except Exception:
        logger.exception("Cannot confirm board activity SMTP outcome %s", delivery.id)
        accepted = False

    completed = repository.complete(
        delivery,
        NotificationEmailDeliveryStatus.Sent if accepted else NotificationEmailDeliveryStatus.Uncertain,
        None if accepted else "SMTP acceptance could not be confirmed",
    )
    if accepted and completed:
        service.project_email_notification.record_delivery(activity, delivery.recipient_email, succeeded=True)
        return True
    return False


def _deliver_claimed_digest(service: DomainService, group: list[ProjectActivityEmailDelivery]) -> int:
    repository = service.project_email_notification.repo.project_activity_email_delivery
    prepared: list[
        tuple[ProjectActivityEmailDelivery, ProjectActivity | ProjectWikiActivity, object, object, str | None]
    ] = []
    for delivery in group:
        activity = _get_activity(delivery.activity_table, delivery.activity_id)
        if activity is None:
            repository.complete(delivery, NotificationEmailDeliveryStatus.Suppressed, "Activity is no longer available")
            continue
        try:
            entry = service.project_email_notification.prepare_activity_digest_item(activity, delivery.recipient_email)
        except Exception:
            logger.exception("Cannot prepare board activity digest item %s", delivery.id)
            repository.complete(delivery, NotificationEmailDeliveryStatus.Failed, "Email preparation failed")
            continue
        if entry is None:
            repository.complete(delivery, NotificationEmailDeliveryStatus.Suppressed, "Recipient is no longer eligible")
            continue
        item, recipient, reply_to = entry
        prepared.append((delivery, activity, item, recipient, reply_to))

    if not prepared:
        return 0
    if len(prepared) == 1:
        return int(_deliver_claimed(service, prepared[0][0]))

    sending = [entry for entry in prepared if repository.begin_sending(entry[0])]
    if not sending:
        return 0

    first_delivery, first_activity, _, first_recipient, first_reply_to = sending[0]
    cfg = EmailService._resolved_smtp_settings()
    message = build_digest_email_message(
        recipient_email=first_recipient.email,
        preferred_lang=first_recipient.language,
        sender_email=cfg["sender"],
        from_name=cfg["from_name"],
        items=[entry[2] for entry in sending],
        reply_to=first_reply_to,
    )
    EmailService.attach_attempt_metadata(
        message, source="project_activity_digest", source_uid=first_delivery.id.to_short_code()
    )
    try:
        accepted = service.email.send_message(message, strict=True)
    except Exception:
        logger.exception("Cannot confirm board activity digest SMTP outcome %s", first_delivery.id)
        accepted = False

    status = NotificationEmailDeliveryStatus.Sent if accepted else NotificationEmailDeliveryStatus.Uncertain
    reason = None if accepted else "SMTP acceptance could not be confirmed"
    for delivery, activity, _, _, _ in sending:
        done = repository.complete(delivery, status, reason)
        if accepted and done:
            service.project_email_notification.record_delivery(activity, delivery.recipient_email, succeeded=True)
    return len(sending) if accepted else 0


def _get_activity(activity_table: str, activity_id: SnowflakeID) -> ProjectActivity | ProjectWikiActivity | None:
    model = {
        ProjectActivity.__tablename__: ProjectActivity,
        ProjectWikiActivity.__tablename__: ProjectWikiActivity,
    }.get(activity_table)
    if model is None:
        return None
    return InfraHelper.get_by_id_like(model, activity_id)
