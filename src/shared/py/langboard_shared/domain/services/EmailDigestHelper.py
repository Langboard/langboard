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


def normalize_email_lang(lang: str | None) -> str:
    """Normalize a user language tag to a supported email locale directory."""
    raw = (lang or "").strip().replace("_", "-").lower()
    if raw.startswith("ko"):
        return "ko-KR"
    if raw.startswith("ja"):
        return "ja-JP"
    if raw.startswith("zh"):
        return "zh-CN"
    return "en-US"


_ACTIVITY_LABELS: dict[str, dict[str, str]] = {
    "ko-KR": {
        "card_created": "카드 생성",
        "card_updated": "카드 수정",
        "card_moved": "카드 이동",
        "card_deleted": "카드 삭제",
        "card_linked": "카드 연결",
        "card_cloned": "카드 복제",
        "card_assigned_users_updated": "담당자 변경",
        "card_labels_updated": "라벨 변경",
        "card_comment_added": "댓글 작성",
        "card_comment_updated": "댓글 수정",
        "card_comment_deleted": "댓글 삭제",
        "card_attachment_uploaded": "첨부파일 업로드",
        "card_attachment_name_changed": "첨부파일 이름 변경",
        "card_attachment_deleted": "첨부파일 삭제",
        "assigned_to_card": "카드 담당자 지정",
        "mentioned_in_card": "카드에서 언급",
        "mentioned_in_comment": "댓글에서 언급",
        "mentioned_in_wiki": "위키에서 언급",
        "reacted_to_comment": "댓글 반응",
        "workflow_stage_entered": "워크플로우 단계 이동",
        "project_updated": "프로젝트 수정",
        "project_wiki_created": "위키 생성",
        "project_wiki_updated": "위키 수정",
    },
    "ja-JP": {
        "card_created": "カード作成",
        "card_updated": "カード更新",
        "card_moved": "カード移動",
        "card_deleted": "カード削除",
        "card_comment_added": "コメント追加",
        "card_assigned_users_updated": "担当者変更",
        "assigned_to_card": "カード担当者に設定",
        "mentioned_in_card": "カードでメンション",
        "mentioned_in_comment": "コメントでメンション",
        "mentioned_in_wiki": "Wikiでメンション",
        "reacted_to_comment": "コメントにリアクション",
        "workflow_stage_entered": "ワークフローステージ移動",
    },
    "zh-CN": {
        "card_created": "创建卡片",
        "card_updated": "更新卡片",
        "card_moved": "移动卡片",
        "card_deleted": "删除卡片",
        "card_comment_added": "添加评论",
        "card_assigned_users_updated": "变更负责人",
        "assigned_to_card": "指派为卡片负责人",
        "mentioned_in_card": "在卡片中提及",
        "mentioned_in_comment": "在评论中提及",
        "mentioned_in_wiki": "在维基中提及",
        "reacted_to_comment": "回应评论",
        "workflow_stage_entered": "进入工作流阶段",
    },
}

_STAGE_LABELS: dict[str, dict[str, str]] = {
    "ko-KR": {
        "backlog": "백로그",
        "todo": "할 일",
        "in_progress": "진행 중",
        "review": "검토",
        "done": "완료",
        "blocked": "보류",
        "cancelled": "취소",
    },
    "ja-JP": {
        "backlog": "バックログ",
        "todo": "未着手",
        "in_progress": "進行中",
        "review": "レビュー",
        "done": "完了",
        "blocked": "ブロック",
        "cancelled": "キャンセル",
    },
    "zh-CN": {
        "backlog": "待办池",
        "todo": "待处理",
        "in_progress": "进行中",
        "review": "审核中",
        "done": "已完成",
        "blocked": "已阻塞",
        "cancelled": "已取消",
    },
}


def localize_activity_label(
    activity_key: str,
    preferred_lang: str | None,
    *,
    column_name: str | None = None,
    stage_key: str | None = None,
) -> str:
    """Return a localized human-readable action label for email notifications."""
    locale = normalize_email_lang(preferred_lang)
    key = (activity_key or "").strip().lower()
    if column_name:
        stage_label = _STAGE_LABELS.get(locale, {}).get((stage_key or "").lower(), stage_key or "")
        if locale == "ko-KR":
            return f"'{column_name}'({stage_label}) 단계로 이동" if stage_label else f"'{column_name}'(으)로 이동"
        if locale == "ja-JP":
            return f"「{column_name}」({stage_label})へ移動" if stage_label else f"「{column_name}」へ移動"
        if locale == "zh-CN":
            return f"移动至「{column_name}」({stage_label})" if stage_label else f"移动至「{column_name}」"
        return f"moved to {column_name} ({stage_key})" if stage_key else f"moved to {column_name}"

    if key in _ACTIVITY_LABELS.get(locale, {}):
        return _ACTIVITY_LABELS[locale][key]
    if locale == "en-US":
        if key == "card_comment_added":
            return "commented on"
        if key == "card_moved":
            return "moved card"
    return key.replace("_", " ").capitalize() if key else "Updated"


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
    locale = normalize_email_lang(preferred_lang)
    count = len(items)
    if locale == "ko-KR":
        subject = f"[Langboard] {count}건의 새 알림 요약"
        heading = f"새 알림 {count}건이 도착했습니다"
        intro = "짧은 시간 동안 발생한 알림을 한 통으로 묶어 보내드립니다."
        open_label = "열기"
    elif locale == "ja-JP":
        subject = f"[Langboard] {count}件の新しい通知"
        heading = f"新しい通知が{count}件届いています"
        intro = "短時間に発生した通知をまとめてお届けします。"
        open_label = "開く"
    elif locale == "zh-CN":
        subject = f"[Langboard] {count} 条新通知汇总"
        heading = f"您有 {count} 条新通知"
        intro = "已将短时间内的更新合并为一封汇总邮件。"
        open_label = "打开"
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
