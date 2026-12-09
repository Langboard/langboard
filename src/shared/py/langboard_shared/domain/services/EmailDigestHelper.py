"""Sliding debounce and digest batching helpers for notification emails."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr
from html import escape

from ..models.UserNotification import NotificationType


URGENT_EMAIL_NOTIFICATION_TYPES: frozenset[NotificationType] = frozenset(
    {
        NotificationType.MentionedInCard,
        NotificationType.MentionedInComment,
        NotificationType.MentionedInWiki,
        NotificationType.ProjectInvited,
    }
)


@dataclass(frozen=True)
class DigestEmailItem:
    project_name: str
    target_name: str
    action_summary: str
    sender_name: str
    url: str


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def is_digest_batch_due(
    created_ats: Sequence[datetime],
    *,
    now: datetime,
    window_seconds: int,
    max_wait_seconds: int,
) -> bool:
    """Return True when a recipient's pending batch should flush.

    Flushes when either:
    - no new event has arrived for at least ``window_seconds`` (sliding debounce), OR
    - the oldest pending event has waited at least ``max_wait_seconds`` (hard cap).
    """
    if not created_ats:
        return False
    if window_seconds <= 0:
        return True
    now_utc = _as_utc(now)
    timestamps = [_as_utc(ts) for ts in created_ats]
    newest = max(timestamps)
    oldest = min(timestamps)
    if (now_utc - newest) >= timedelta(seconds=window_seconds):
        return True
    effective_max_wait = max(window_seconds, max_wait_seconds)
    return (now_utc - oldest) >= timedelta(seconds=effective_max_wait)


def build_digest_email_message(
    *,
    recipient_email: str,
    preferred_lang: str,
    sender_email: str,
    from_name: str,
    items: Sequence[DigestEmailItem],
    reply_to: str | None = None,
) -> EmailMessage:
    """Build a single clean HTML + plain-text digest email summarizing N notifications."""
    is_korean = (preferred_lang or "").lower().startswith("ko")
    count = len(items)
    if is_korean:
        subject = f"[Langboard] {count}건의 새 알림 요약"
        heading = f"새 알림 {count}건이 도착했습니다"
        intro = "짧은 시간 동안 발생한 알림을 한 통으로 묶어 보내드립니다."
        open_label = "열기"
    else:
        subject = f"[Langboard] {count} new notifications"
        heading = f"You have {count} new notifications"
        intro = "Recent updates were grouped into a single digest."
        open_label = "Open"

    plain_lines = [heading, "", intro, ""]
    html_rows: list[str] = []
    for item in items:
        project_text = item.project_name.strip() or "Langboard"
        target_text = item.target_name.strip() or project_text
        sender_text = item.sender_name.strip()
        action_text = item.action_summary.strip()
        meta = " · ".join(part for part in (project_text, sender_text, action_text) if part)
        plain_lines.append(f"- [{project_text}] {target_text}: {sender_text} {action_text}".strip())
        if item.url:
            plain_lines.append(f"  {item.url}")

        link_html = (
            f'<a href="{escape(item.url, quote=True)}" '
            f'style="color:#6d28d9;text-decoration:none;font-weight:600;white-space:nowrap;">{escape(open_label)} →</a>'
            if item.url
            else ""
        )
        html_rows.append(
            "<tr>"
            '<td style="padding:12px 14px;border-bottom:1px solid #e5e7eb;">'
            f'<div style="font-size:14px;font-weight:600;color:#111827;margin-bottom:4px;">{escape(target_text)}</div>'
            f'<div style="font-size:12px;color:#6b7280;">{escape(meta)}</div>'
            "</td>"
            f'<td style="padding:12px 14px;border-bottom:1px solid #e5e7eb;text-align:right;vertical-align:middle;">{link_html}</td>'
            "</tr>"
        )

    html_body = (
        "<!doctype html><html><body style=\"margin:0;padding:24px;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;\">"
        '<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">'
        '<div style="padding:20px 24px;border-bottom:1px solid #e5e7eb;background:#111827;color:#ffffff;">'
        f'<div style="font-size:16px;font-weight:700;">{escape(heading)}</div>'
        f'<div style="font-size:12px;color:#d1d5db;margin-top:4px;">{escape(intro)}</div>'
        "</div>"
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">'
        + "".join(html_rows)
        + "</table>"
        "</div></body></html>"
    )

    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = formataddr((from_name, sender_email)) if from_name else sender_email
    message["To"] = recipient_email
    if reply_to:
        message["Reply-To"] = reply_to
    message.set_content("\n".join(plain_lines))
    message.add_alternative(html_body, subtype="html")
    return message
