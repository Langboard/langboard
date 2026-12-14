"""Deliver a column approval request to the explicitly selected board bots."""

from ...core.broker import Broker
from ...core.db import DbSession, SqlBuilder
from ...core.security.CollaborationChannel import CollaborationChannel
from ...core.types import SafeDateTime
from ...domain.constants.DomainEventType import DomainEventType
from ...domain.models import DecisionCase, ProjectBotScope, User
from ...domain.services import DomainService
from ...domain.services.ColumnApprovals import ColumnApprovals
from ...domain.services.DecisionFlow import DecisionConflict, DecisionDenied, DecisionMissing, _aware, _uid
from .utils import BotTaskDataHelper, BotTaskHelper
from .utils.requests.BaseBotRequest import BotRequestOutcome


@Broker.wrap_async_task_decorator
async def dispatch_column_approval(decision_uid: str) -> None:
    with DomainService.use() as service:
        approvals = ColumnApprovals(service)
        with DbSession.use(readonly=False) as db:
            case = db.exec(
                SqlBuilder.select.table(DecisionCase).where(
                    DecisionCase.id == _uid(decision_uid),
                    DecisionCase.source_kind == "column_approval",
                    DecisionCase.state == "pending",
                )
            ).first()
            if not case or not case.deadline or SafeDateTime.now() >= _aware(case.deadline):
                return
            requester = db.exec(SqlBuilder.select.table(User).where(User.id == case.creator_id)).first()
            if not requester:
                return
            try:
                project, card = approvals.flow._authorized(
                    db,
                    requester,
                    case.project_id.to_short_code(),
                    case.card_id.to_short_code(),
                    CollaborationChannel.HumanUI,
                    manage=True,
                )
            except (DecisionDenied, DecisionMissing):
                return
            if approvals.target_revision(db, card) != case.target_revision:
                return
            bots = {bot.get_uid(): bot for bot in approvals._bots(db, project)}
        for uid in case.snapshot["bots"]:
            if uid not in bots or uid in case.snapshot.get("bot_votes", {}):
                continue
            bot = bots[uid]
            with DbSession.use(readonly=False) as db:
                scope = db.exec(
                    SqlBuilder.select.table(ProjectBotScope).where(
                        ProjectBotScope.bot_id == bot.id,
                        ProjectBotScope.project_id == project.id,
                        ProjectBotScope.is_frozen.is_(False),
                    )
                ).first()
            if scope is None or not service.card.resolve_readable_card(project, card, bot, CollaborationChannel.Mcp):
                continue
            result = await BotTaskHelper.run(
                bot,
                DomainEventType.CardColumnApprovalRequested,
                {
                    **BotTaskDataHelper.create_card(requester, project, card),
                    "approval_round_id": case.round_id,
                    "approval_target_column_uid": case.snapshot["column_uid"],
                    "approval_deadline": _aware(case.deadline).isoformat(),
                    "workflow_rule": {"idempotency_key": f"column-approval:{case.round_id}:{uid}"},
                },
                project,
                scope,
                emit_webhook=False,
            )
            if result == [BotRequestOutcome.PermanentFailure]:
                try:
                    approvals.respond_bot(bot, project.get_uid(), card.get_uid(), case.round_id, "unavailable")
                except (DecisionConflict, DecisionDenied):
                    continue
