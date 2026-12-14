"""Tests for modular WorkflowRuleRegistry, built-in stage presets, and new actions."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest

from langboard_shared.core.db import DbEngine, DbSession, SqlBuilder
from langboard_shared.domain.models import (
    Card,
    Project,
    ProjectColumn,
    User,
    UserCardNotificationPreference,
    WorkflowActionRun,
    WorkflowRule,
    WorkflowRuleRun,
    WorkflowStageDefinition,
)
from langboard_shared.domain.services.factory.WorkflowRuleService import (
    replace_rules,
    rows,
    validate_rules,
)
from langboard_shared.domain.services.WorkflowRuleRegistry import (
    build_rule_catalog,
    default_rules_for_stage,
)
from langboard_shared.tasks.WorkflowRuleTask import run_due_rules


def test_builtin_stage_defaults_and_catalog_are_valid():
    catalog = build_rule_catalog(locale="ko")
    assert len(catalog["presets"]) >= 6
    assert "review" in catalog["stage_defaults"]
    assert "closed" in catalog["stage_defaults"]

    review_rules = default_rules_for_stage("review")
    assert len(review_rules) == 2
    validated_review = validate_rules(review_rules)
    assert validated_review[0]["conditions"][0]["value"] == 2 * 86_400
    assert validated_review[0]["actions"][0]["kind"] == "stakeholders.notify"
    assert validated_review[1]["conditions"][0]["value"] == 10 * 86_400
    assert validated_review[1]["actions"][0]["kind"] == "card.complete"

    closed_rules = default_rules_for_stage("closed")
    assert len(closed_rules) == 1
    validated_closed = validate_rules(closed_rules)
    assert validated_closed[0]["conditions"][0]["value"] == 3 * 86_400
    assert [a["kind"] for a in validated_closed[0]["actions"]] == ["comments.compact", "card.archive"]
    assert validated_closed[0]["actions"][0]["config"]["best_effort"] is True
    assert validated_closed[0]["actions"][1]["requires_previous_success"] is False
    assert validated_closed[0]["actions"][1]["executor"]["kind"] == "system"


def test_strict_compaction_still_rejects_non_volume_conditions():
    strict_rule = {
        "name": "Strict compact",
        "is_enabled": True,
        "trigger": {"kind": "interval", "interval_seconds": 3600},
        "condition_match": "all",
        "conditions": [{"kind": "stage_residency_seconds", "operator": "gte", "value": 86_400}],
        "actions": [
            {
                "kind": "comments.compact",
                "executor": {"kind": "compactor"},
                "config": {},
                "requires_previous_success": False,
            }
        ],
    }
    with pytest.raises(ValueError, match="Compaction requires enabled OR volume conditions"):
        validate_rules([strict_rule])


def _setup_sqlite_db(tmp_path):
    import langboard_shared.domain.models  # noqa: F401 - ensure all tables register in metadata
    from langboard_shared.core.db import BaseDbModel
    from langboard_shared.core.db.DbEngine import DbEngine as EngineMgr
    from sqlalchemy import create_engine, event

    url = f"sqlite:///{tmp_path / 'workflow_presets.db'}"
    engine = create_engine(url, connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def _register_pg_stubs(dbapi_connection, _record):
        dbapi_connection.create_function("pg_advisory_xact_lock", 1, lambda _key: 0)
        dbapi_connection.create_function("hashtextextended", 2, lambda text, seed: hash((text, seed)) & 0x7FFFFFFF)

    BaseDbModel.metadata.create_all(engine)
    EngineMgr._DbEngine__main_engine = engine
    EngineMgr._DbEngine__read_engine = engine
    return engine


def test_review_notify_complete_and_closed_best_effort_archive(tmp_path):
    _setup_sqlite_db(tmp_path)
    base_time = datetime(2026, 6, 1, 0, 0, 0, tzinfo=timezone.utc)

    with DbSession.atomic() as db:
        owner = User(
            email="owner@example.com",
            password="x",
            firstname="Owner",
            lastname="User",
            is_admin=True,
            activated_at=base_time,
        )
        author = User(
            email="author@example.com",
            password="x",
            firstname="Author",
            lastname="User",
            is_admin=False,
            activated_at=base_time,
        )
        subscriber = User(
            email="sub@example.com",
            password="x",
            firstname="Sub",
            lastname="User",
            is_admin=False,
            activated_at=base_time,
        )
        db.insert(owner)
        db.insert(author)
        db.insert(subscriber)

        review_stage = WorkflowStageDefinition(
            key="review",
            name="Review",
            description="",
            color="#8B5CF6",
            order=3,
            is_builtin=True,
            is_active=True,
            counts_as_completed=False,
            active_queue_policy="exclude",
            overdue_policy="normal",
        )
        closed_stage = WorkflowStageDefinition(
            key="closed",
            name="Closed",
            description="",
            color="#64748B",
            order=4,
            is_builtin=True,
            is_active=True,
            counts_as_completed=True,
            active_queue_policy="exclude",
            overdue_policy="suppress",
        )
        db.insert(review_stage)
        db.insert(closed_stage)
        replace_rules(db, review_stage, default_rules_for_stage("review"))
        replace_rules(db, closed_stage, default_rules_for_stage("closed"))

        project = Project(title="Demo Board", owner_id=owner.id, visibility="INTERNAL")
        db.insert(project)
        review_col = ProjectColumn(project_id=project.id, name="Check", order=0, workflow_stage="review")
        closed_col = ProjectColumn(project_id=project.id, name="Done", order=1, workflow_stage="closed")
        db.insert(review_col)
        db.insert(closed_col)

        card = Card(
            project_id=project.id,
            project_column_id=review_col.id,
            title="Review card",
            order=0,
            visibility="INTERNAL",
            created_by_user_id=author.id,
            workflow_stage_entered_key="review",
            workflow_stage_entered_at=base_time,
        )
        db.insert(card)
        db.insert(
            UserCardNotificationPreference(
                user_id=subscriber.id,
                card_id=card.id,
                mode="comments_and_moves",
            )
        )
        card_id, closed_col_id = card.id, closed_col.id

    notified_calls: list[tuple[int, int]] = []

    def fake_notify(self, project, card, column, stage_key, **kwargs):
        notified_calls.append((card.id, len([k for k in kwargs if k])))
        return {"notified": 2, "recipient_count": 2}

    from contextlib import contextmanager

    class _NoopExecutionUow:
        def __init__(self, db_session):
            self.db = db_session

        def watch_card_and_dependents(self, *_args, **_kwargs):
            return None

        def watch(self, *_args, **_kwargs):
            return None

        def emit_if_ready(self, *_args, **_kwargs):
            return None

    @contextmanager
    def _noop_execution_uow(db_session=None, *_args, **_kwargs):
        if db_session is None:
            with DbSession.atomic() as db_session:
                yield _NoopExecutionUow(db_session)
        else:
            yield _NoopExecutionUow(db_session)

    with (
        patch(
            "langboard_shared.domain.services.factory.NotificationService.NotificationService.notify_workflow_rule_stakeholders",
            new=fake_notify,
        ),
        patch(
            "langboard_shared.domain.services.factory.CardService.execution_readiness_uow",
            new=_noop_execution_uow,
        ),
    ):
        # At 1 day: nothing should run yet
        ran = asyncio.run(run_due_rules(limit=10, now=base_time + timedelta(days=1)))
        assert ran == 0
        assert len(notified_calls) == 0

        # At 2 days + 5 minutes: review 2-day notification fires once
        ran = asyncio.run(run_due_rules(limit=10, now=base_time + timedelta(days=2, minutes=5)))
        assert ran == 1
        assert len(notified_calls) == 1

        # At 2 days + 2 hours: one-shot residency guard prevents duplicate notification spam
        ran = asyncio.run(run_due_rules(limit=10, now=base_time + timedelta(days=2, hours=2)))
        assert ran == 0
        assert len(notified_calls) == 1

        # At 10 days + 5 minutes: review 10-day auto-complete moves card to closed column
        ran = asyncio.run(run_due_rules(limit=10, now=base_time + timedelta(days=10, minutes=5)))
        assert ran == 1

    with DbSession.use(readonly=False) as db:
        refreshed = db.exec(SqlBuilder.select.table(Card).where(Card.id == card_id)).first()
        assert refreshed is not None
        assert refreshed.project_column_id == closed_col_id
        assert refreshed.workflow_stage_entered_key == "closed"
        # Pin closed entry timestamp for deterministic 3-day test
        refreshed.workflow_stage_entered_at = base_time + timedelta(days=10)
        db.update(refreshed)

    # At 13 days + 5 minutes (3 days in closed): compactor is unconfigured -> compact skips cleanly, archive STILL runs!
    with (
        patch(
            "langboard_shared.domain.services.factory.InternalBotService.InternalBotService.get_comment_compaction_binding",
            return_value=None,
        ),
        patch(
            "langboard_shared.domain.services.factory.CardService.execution_readiness_uow",
            new=_noop_execution_uow,
        ),
    ):
        ran = asyncio.run(run_due_rules(limit=10, now=base_time + timedelta(days=13, minutes=5)))
        assert ran == 1

    with DbSession.use(readonly=False) as db:
        archived = db.exec(SqlBuilder.select.table(Card).where(Card.id == card_id)).first()
        assert archived is not None
        assert archived.archived_at is not None

        closed_rule = db.exec(
            SqlBuilder.select.table(WorkflowRule).where(WorkflowRule.name.like("%아카이브%"))
        ).first()
        runs = rows(db, WorkflowRuleRun, rule_id=closed_rule.id, card_id=card_id)
        assert len(runs) == 1
        assert runs[0].status == "succeeded"
        action_runs = sorted(rows(db, WorkflowActionRun, rule_run_id=runs[0].id), key=lambda r: r.id)
        assert [(a.kind, a.status) for a in action_runs] == [
            ("comments.compact", "skipped"),
            ("card.archive", "succeeded"),
        ]
