"""Verify sliding debounce digest batching and workflow review-stage matching."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from langboard_shared.domain.models.ProjectActivity import ProjectActivityType
from langboard_shared.domain.services.EmailDigestHelper import (
    DigestEmailItem,
    build_digest_email_message,
    is_digest_batch_due,
)
from langboard_shared.domain.services.factory.ProjectEmailNotificationService import (
    ProjectEmailNotificationService,
)


def test_sliding_debounce_waits_for_quiet_window_or_max_wait():
    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)

    # Fresh event 2 minutes ago -> not due for 5-minute window
    assert not is_digest_batch_due(
        [now - timedelta(minutes=2)],
        now=now,
        window_seconds=300,
        max_wait_seconds=900,
    )

    # Burst with newest event 1 minute ago, oldest 10 minutes ago -> still sliding
    assert not is_digest_batch_due(
        [now - timedelta(minutes=10), now - timedelta(minutes=1)],
        now=now,
        window_seconds=300,
        max_wait_seconds=900,
    )

    # Quiet for 5 minutes -> due
    assert is_digest_batch_due(
        [now - timedelta(minutes=8), now - timedelta(minutes=5)],
        now=now,
        window_seconds=300,
        max_wait_seconds=900,
    )

    # Continuous burst hitting 15-minute max wait cap -> due even if newest is 10s ago
    assert is_digest_batch_due(
        [now - timedelta(minutes=15), now - timedelta(seconds=10)],
        now=now,
        window_seconds=300,
        max_wait_seconds=900,
    )


def test_build_digest_email_message_korean_and_english():
    items = [
        DigestEmailItem(
            project_name="랭보드",
            target_name="로그인 버그 수정",
            action_summary="moved to 검토",
            sender_name="김종대",
            url="https://langboard.example.com/board/abc/123",
        ),
        DigestEmailItem(
            project_name="랭보드",
            target_name="배포 체크리스트",
            action_summary="commented on",
            sender_name="이레나",
            url="https://langboard.example.com/board/abc/456",
        ),
    ]
    ko = build_digest_email_message(
        recipient_email="user@example.com",
        preferred_lang="ko-KR",
        sender_email="noreply@example.com",
        from_name="Langboard",
        items=items,
    )
    assert ko["Subject"] == "[Langboard] 2건의 새 알림 요약"
    assert "로그인 버그 수정" in ko.get_body(preferencelist=("html",)).get_content()

    en = build_digest_email_message(
        recipient_email="user@example.com",
        preferred_lang="en-US",
        sender_email="noreply@example.com",
        from_name="Langboard",
        items=items,
    )
    assert en["Subject"] == "[Langboard] 2 new notifications"


def test_matches_card_move_target_prefers_workflow_review_stage():
    policy = SimpleNamespace(card_move_target_columns=["Review"])
    # Korean column name mapped to workflow_stage="review" matches even though name != "Review"
    activity = SimpleNamespace(
        activity_type=ProjectActivityType.CardMoved,
        activity_history={"column": {"name": "검토", "workflow_stage": "review"}},
        card_id=None,
    )
    # Bypass isinstance(activity, ProjectActivity) by checking helper directly on review stage
    assert ProjectEmailNotificationService._resolve_moved_column_workflow_stage(activity) == "review"


def test_attach_attempt_metadata_accepts_digest_sources_and_long_recipient_column():
    from email.message import EmailMessage
    from langboard_shared.core.types import SnowflakeID
    from langboard_shared.domain.models.MailDeliveryAttempt import MailDeliveryAttempt
    from langboard_shared.domain.services.factory.EmailService import EmailService

    uid = SnowflakeID().to_short_code()
    for src in ("notification", "notification_digest", "project_activity", "project_activity_digest"):
        msg = EmailMessage()
        EmailService.attach_attempt_metadata(msg, source=src, source_uid=uid)
        assert msg._langboard_attempt_metadata["source"] == src

    field_info = MailDeliveryAttempt.model_fields["recipient_masked"]
    max_len = getattr(field_info, "max_length", None) or next(
        (getattr(m, "max_length", None) for m in getattr(field_info, "metadata", []) if getattr(m, "max_length", None)),
        None,
    )
    assert max_len is not None and max_len >= 255


def test_email_i18n_templates_and_activity_labels():
    from pathlib import Path
    from langboard_shared.domain.services.EmailDigestHelper import (
        localize_activity_label,
        normalize_email_lang,
    )

    assert normalize_email_lang("ko") == "ko-KR"
    assert normalize_email_lang("ko_KR") == "ko-KR"
    assert normalize_email_lang("ja-JP") == "ja-JP"
    assert normalize_email_lang("zh-CN") == "zh-CN"
    assert normalize_email_lang("fr-FR") == "en-US"

    assert localize_activity_label("card_comment_added", "ko-KR") == "댓글 작성"
    assert localize_activity_label("card_moved", "ko-KR", column_name="검토", stage_key="review") == "'검토'(검토) 단계로 이동"
    assert localize_activity_label("card_comment_added", "ja-JP") == "コメント追加"
    assert localize_activity_label("card_comment_added", "zh-CN") == "添加评论"

    locales_root = Path(__file__).resolve().parents[3] / "resources" / "locales"
    for locale in ("en-US", "ko-KR", "ja-JP", "zh-CN"):
        assert (locales_root / locale / "lang.json").is_file()
        assert (locales_root / locale / "project_activity_updated_email.html").is_file()
        assert (locales_root / locale / "assigned_to_card_email.html").is_file()
