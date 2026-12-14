"""Column approval tests through native move and decision operations."""

import pytest
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain import models as m
from langboard_shared.domain.services.ColumnApprovalRules import ColumnApprovalRule
from langboard_shared.domain.services.ColumnApprovals import ColumnApprovals
from langboard_shared.domain.services.DecisionFlow import DecisionDenied, _hash
from langboard_shared.domain.services.DecisionGate import DecisionGateBlocked
from sqlalchemy import select
from test_decision_gate import base_native, gate_native  # noqa: F401


@pytest.fixture
def column_native(gate_native):  # noqa: F811
    engine = gate_native[0][0]
    for model in (m.ProjectBotScope, m.IdentityConnection, m.DirectoryGroupEdge):
        model.__table__.create(engine, checkfirst=True)
    return gate_native


def test_column_policy_freezes_and_preserves_outcome_on_block(column_native):
    native, _, old, target = column_native
    engine, flow, users, board, _, card = native
    owner, approver = users[:2]
    approvals = ColumnApprovals(flow.service)
    rule = ColumnApprovalRule(people=[approver.get_uid()], approved={"kind": "column", "column_uid": target.get_uid()})
    channel = CollaborationChannel.HumanUI

    with pytest.raises(DecisionDenied):
        approvals.save(owner, board.get_uid(), target.get_uid(), rule, _hash(None), CollaborationChannel.Mcp)
    approvals.save(owner, board.get_uid(), target.get_uid(), rule, _hash(None), channel)
    move = lambda: flow.service.card.change_order(owner, board, card, 0, target, channel=channel)  # noqa: E731
    pending = move()
    assert pending["approval_required"] and move() == pending
    with pytest.raises(DecisionDenied):
        flow.respond_to_round(owner, card.get_uid(), pending["round_id"], "approve", channel=channel)

    blocked_rule = ColumnApprovalRule(people=[approver.get_uid()])
    approvals.save(owner, board.get_uid(), target.get_uid(), blocked_rule, _hash(rule.model_dump(mode="json")), channel)
    result = flow.respond_to_round(approver, card.get_uid(), pending["round_id"], "approve", channel=channel)
    assert result["state"] == "passed"
    assert result["effect_result"]["reason"] == "destination_requires_approval"
    with engine.connect() as conn:
        assert conn.execute(select(m.Card.project_column_id).where(m.Card.id == card.id)).scalar_one() == old.id


@pytest.mark.parametrize(
    ("destination_change", "blocked_reason"),
    [("stage", "approval_destination_stage_changed"), ("delete", "approval_destination_unavailable")],
)
def test_workflow_destination_changes_preserve_rejection(column_native, destination_change, blocked_reason):
    native, _, old, target = column_native
    engine, flow, users, board, _, card = native
    owner, approver = users[:2]
    approvals = ColumnApprovals(flow.service)
    channel = CollaborationChannel.HumanUI
    with DbSession.atomic() as db:
        destination = m.ProjectColumn(
            project_id=board.id, name="Other Done", order=2, workflow_stage=target.workflow_stage
        )
        db.insert(destination)

    rule = ColumnApprovalRule(
        people=[approver.get_uid()],
        rejected={"kind": "workflow", "stage": target.workflow_stage, "column_uid": destination.get_uid()},
    )
    approvals.save(owner, board.get_uid(), target.get_uid(), rule, _hash(None), channel)
    pending = flow.service.card.change_order(owner, board, card, 0, target, channel=channel)
    with pytest.raises(DecisionGateBlocked, match="cancel_existing_approval"):
        flow.service.card.change_order(owner, board, card, 0, destination, channel=channel)

    with DbSession.atomic() as db:
        current = db.exec(SqlBuilder.select.table(m.ProjectColumn).where(m.ProjectColumn.id == destination.id)).first()
        if destination_change == "stage":
            current.workflow_stage = None
            db.update(current)
        else:
            from langboard_shared.core.types import SafeDateTime

            current.deleted_at = SafeDateTime.now()
            db.update(current)

    result = flow.respond_to_round(
        approver, card.get_uid(), pending["round_id"], "reject", "Review evidence is missing.", channel=channel
    )
    assert result["state"] == "rejected"
    assert result["effect_result"]["status"] == "blocked"
    assert result["effect_result"]["reason"] == blocked_reason
    assert result["rejections"][0]["reason"] == "Review evidence is missing."
    with engine.connect() as conn:
        assert conn.execute(select(m.Card.project_column_id).where(m.Card.id == card.id)).scalar_one() == old.id


def test_cycle_cancel_and_requester_quorum(column_native):
    native, _, old, target = column_native
    _, flow, users, board, _, card = native
    owner, approver = users[:2]
    approvals = ColumnApprovals(flow.service)
    channel = CollaborationChannel.HumanUI
    first = ColumnApprovalRule(people=[approver.get_uid()], approved={"kind": "column", "column_uid": old.get_uid()})
    approvals.save(owner, board.get_uid(), target.get_uid(), first, _hash(None), channel)
    other = ColumnApprovalRule(people=[approver.get_uid()], rejected={"kind": "column", "column_uid": target.get_uid()})
    with pytest.raises(ValueError, match="Approval policy cycle"):
        approvals.save(owner, board.get_uid(), old.get_uid(), other, _hash(None), channel)
    pending = flow.service.card.change_order(owner, board, card, 0, target, channel=channel)
    assert (
        approvals.cancel(owner, board.get_uid(), card.get_uid(), pending["round_id"], channel)["state"] == "cancelled"
    )
    team = m.BoardTeam(project_id=board.id, name="QA")
    with DbSession.atomic() as db:
        db.insert(team)
        for actor in (owner, approver):
            db.insert(m.BoardTeamMember(team_id=team.id, user_id=actor.id))
    approvals.save(
        owner,
        board.get_uid(),
        target.get_uid(),
        ColumnApprovalRule(groups=[{"kind": "team", "uid": team.get_uid(), "required": 2}]),
        _hash(first.model_dump(mode="json")),
        channel,
    )
    with pytest.raises(DecisionGateBlocked, match="approval_quorum_unreachable"):
        flow.service.card.change_order(owner, board, card, 0, target, channel=channel)


@pytest.mark.parametrize("bot_choice", ["approve", "reject", "timeout"])
def test_overlapping_human_conditions_and_required_bot_move_once(column_native, monkeypatch, bot_choice):
    from langboard_shared.tasks.bots import ColumnApprovalBotTask

    enqueued = []
    monkeypatch.setattr(ColumnApprovalBotTask, "dispatch_column_approval", enqueued.append)
    from langboard_shared.core.types import SafeDateTime
    from langboard_shared.domain.models.BaseBotModel import BotPlatform, BotPlatformRunningType

    native, _, old, target = column_native
    engine, flow, users, board, _, card = native
    owner, approver = users[:2]
    approvals = ColumnApprovals(flow.service)
    channel = CollaborationChannel.HumanUI
    team = m.BoardTeam(project_id=board.id, name="QA")
    bot = m.Bot(
        name="Review bot",
        bot_uname="bot-review",
        platform=BotPlatform.Default,
        platform_running_type=BotPlatformRunningType.Default,
        app_api_token="test-only",
    )
    with DbSession.atomic() as db:
        db.insert(team)
        db.insert(m.BoardTeamMember(team_id=team.id, user_id=approver.id))
        db.insert(bot)
        db.insert(m.ProjectBotScope(project_id=board.id, bot_id=bot.id, conditions=[]))
    rule = ColumnApprovalRule(
        people=[approver.get_uid()],
        groups=[{"kind": "team", "uid": team.get_uid(), "required": 1}],
        bots=[bot.get_uid()],
        approved={"kind": "column", "column_uid": target.get_uid()},
    )
    approvals.save(owner, board.get_uid(), target.get_uid(), rule, _hash(None), channel)
    pending = flow.service.card.change_order(owner, board, card, 0, target, channel=channel)
    result = flow.respond_to_round(approver, card.get_uid(), pending["round_id"], "approve", channel=channel)
    assert result["state"] == "pending" and result["groups"][0]["approved"] == 1
    assert result["bots"][bot.get_uid()] == "pending"
    assert enqueued == [pending["decision_uid"]]
    assert approvals.bot_rounds(bot, board.get_uid())["items"][0]["round_id"] == pending["round_id"]
    if bot_choice == "timeout":
        # Advance the native timeout without waiting for the scheduler.
        with DbSession.atomic() as db:
            case = db.exec(SqlBuilder.select.table(m.DecisionCase)).first()
            case.deadline = SafeDateTime.now()
            db.update(case)
        approvals.sweep()
    else:
        reason = "Review blocked" if bot_choice == "reject" else None
        response = approvals.respond_bot(bot, board.get_uid(), card.get_uid(), pending["round_id"], bot_choice, reason)
        assert response["state"] == ("rejected" if reason else "passed")
        assert approvals.respond_bot(bot, board.get_uid(), card.get_uid(), pending["round_id"], bot_choice, reason)[
            "replayed"
        ]
    expected_column = old if bot_choice == "reject" else target
    with engine.connect() as conn:
        assert (
            conn.execute(select(m.Card.project_column_id).where(m.Card.id == card.id)).scalar_one()
            == expected_column.id
        )
    result = flow.list(owner, board.get_uid(), card.get_uid(), channel=channel)["items"][0]
    assert result["state"] == ("rejected" if bot_choice == "reject" else "passed")
    assert result["bots"][bot.get_uid()] == ("unavailable" if bot_choice == "timeout" else bot_choice)
    assert result["effect_result"]["status"] == ("unchanged" if bot_choice == "reject" else "moved")
    if bot_choice == "reject":
        assert result["rejections"][0]["actor_uid"] == bot.get_uid()
        assert result["rejections"][0]["reason"] == "Review blocked"
