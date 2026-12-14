"""Column approval configuration and actor resolution for the native decision flow."""

from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4
from ...core.db import SqlBuilder
from ...core.security.CollaborationChannel import CollaborationChannel
from ...core.types import SafeDateTime
from ...helpers import InfraHelper
from ..models import (
    BoardTeam,
    BoardTeamMember,
    Bot,
    CardAttachment,
    DecisionCase,
    Organization,
    Project,
    ProjectAssignedUser,
    ProjectBotScope,
    ProjectColumn,
    ProjectRole,
    ScimGroup,
    ScimGroupMember,
    User,
)
from ..models.ProjectRole import ProjectRoleAction
from ..models.SettingRole import SettingRoleAction
from .ColumnApprovalRules import (
    ColumnApprovalRule,
    check_column_approval_graph,
    destination_column,
    evaluate_column_approval,
)
from .DecisionFlow import DecisionConflict, DecisionDenied, DecisionFlow, DecisionMissing, _aware, _hash, _uid
from .factory.GroupDirectoryService import GroupDirectoryDenied, GroupDirectoryService
from .PlatformOperators import eligible_groups, group_tree


class ColumnApprovals:
    def __init__(self, service):
        self.flow = DecisionFlow(service if hasattr(service, "card") else SimpleNamespace(card=service))

    @staticmethod
    def columns(db, project_id):
        return {
            column.get_uid(): column
            for column in db.exec(
                SqlBuilder.select.table(ProjectColumn)
                .where(ProjectColumn.project_id == project_id, ProjectColumn.is_archive.is_(False))
                .order_by(ProjectColumn.order, ProjectColumn.id)
            ).all()
        }

    @staticmethod
    def _board(db, actor, project_uid, channel, *, write=False):
        if not isinstance(actor, User) or channel != CollaborationChannel.HumanUI:
            raise DecisionDenied()
        project = db.exec(
            SqlBuilder.select.table(Project).where(Project.id == _uid(project_uid)).with_for_update()
            if write
            else SqlBuilder.select.table(Project).where(Project.id == _uid(project_uid))
        ).first()
        if project is None:
            raise DecisionMissing()
        current_actor = db.exec(SqlBuilder.select.table(User).where(User.id == actor.id)).first()
        role = db.exec(
            SqlBuilder.select.table(ProjectRole).where(
                ProjectRole.project_id == project.id, ProjectRole.user_id == actor.id
            )
        ).first()
        if not current_actor or not current_actor.activated_at or not project.is_writable:
            raise DecisionDenied()
        if (
            not current_actor.is_admin
            and current_actor.id != project.owner_id
            and not (role and role.is_granted([ProjectRoleAction.Read, ProjectRoleAction.Update]))
        ):
            raise DecisionDenied()
        return project

    @staticmethod
    def _company_groups(db, project, actor=None):
        if project.organization_id is None:
            return []
        organization = db.exec(
            SqlBuilder.select.table(Organization).where(Organization.id == project.organization_id)
        ).first()
        if not organization or not organization.is_active or organization.suspended_at:
            return []
        if actor is not None:
            try:
                GroupDirectoryService._authorized(db, actor.id, SettingRoleAction.GroupRead)
            except GroupDirectoryDenied:
                return []
        return db.exec(
            SqlBuilder.select.table(ScimGroup).where(eligible_groups()).order_by(ScimGroup.display_name)
        ).all()

    @staticmethod
    def _teams(db, project):
        return db.exec(
            SqlBuilder.select.table(BoardTeam).where(BoardTeam.project_id == project.id).order_by(BoardTeam.name)
        ).all()

    @staticmethod
    def _bots(db, project):
        return db.exec(
            SqlBuilder.select.table(Bot)
            .join(ProjectBotScope, Bot.id == ProjectBotScope.bot_id)
            .where(ProjectBotScope.project_id == project.id, ProjectBotScope.is_frozen.is_(False))
            .order_by(Bot.name)
        ).all()

    @staticmethod
    def _people(db, project):
        return db.exec(
            SqlBuilder.select.table(User)
            .outerjoin(
                ProjectAssignedUser,
                (ProjectAssignedUser.user_id == User.id) & (ProjectAssignedUser.project_id == project.id),
            )
            .where(
                User.activated_at.is_not(None),
                (User.id == project.owner_id) | ProjectAssignedUser.id.is_not(None),
            )
            .order_by(User.firstname, User.lastname)
        ).all()

    def choices(self, db, project, actor):
        return {
            "people": [{"uid": user.get_uid(), "label": user.get_fullname()} for user in self._people(db, project)],
            "teams": [{"uid": team.get_uid(), "label": team.name} for team in self._teams(db, project)],
            "groups": [
                {"uid": group.get_uid(), "label": group.display_name}
                for group in self._company_groups(db, project, actor)
            ],
            "bots": [{"uid": bot.get_uid(), "label": bot.name} for bot in self._bots(db, project)],
        }

    def read(self, actor, project_uid, channel):
        with self.flow._transaction(read_only=True) as db:
            project = self._board(db, actor, project_uid, channel)
            return {
                **self.choices(db, project, actor),
                "columns": [
                    {
                        "uid": uid,
                        "label": column.name,
                        "stage": column.workflow_stage,
                        "policy": column.approval_policy,
                        "revision": _hash(column.approval_policy),
                    }
                    for uid, column in self.columns(db, project.id).items()
                ],
            }

    def save(self, actor, project_uid, column_uid, rule, expected_revision, channel):
        with self.flow._transaction(column_approval=True) as db:
            project = self._board(db, actor, project_uid, channel, write=True)
            columns = self.columns(db, project.id)
            column = columns.get(column_uid)
            if column is None:
                raise DecisionMissing()
            if _hash(column.approval_policy) != expected_revision:
                raise DecisionConflict("The approval policy changed")
            if rule is not None:
                choices = {
                    key: {item["uid"] for item in values} for key, values in self.choices(db, project, actor).items()
                }
                if set(rule.people) - choices["people"] or set(rule.bots) - choices["bots"]:
                    raise ValueError("Select only current board participants and active bots")
                if any(group.uid not in choices[group.kind + "s"] for group in rule.groups):
                    raise ValueError("Select only authorized groups")
                rules = {
                    uid: ColumnApprovalRule.model_validate(item.approval_policy)
                    for uid, item in columns.items()
                    if item.approval_policy
                }
                rules[column_uid] = rule
                check_column_approval_graph(columns, rules)
            column.approval_policy = rule.model_dump(mode="json") if rule else None
            db.update(column)
            return {"policy": column.approval_policy, "revision": _hash(column.approval_policy)}

    def members(self, db, project, kind, uid):
        if kind == "team":
            team = db.exec(
                SqlBuilder.select.table(BoardTeam).where(BoardTeam.project_id == project.id, BoardTeam.id == _uid(uid))
            ).first()
            if team is None:
                return set()
            query = SqlBuilder.select.column(BoardTeamMember.user_id).where(BoardTeamMember.team_id == team.id)
        else:
            from sqlalchemy import select

            if not any(group.get_uid() == uid for group in self._company_groups(db, project)):
                return set()
            tree = group_tree([_uid(uid)])
            query = SqlBuilder.select.column(ScimGroupMember.user_id).where(
                ScimGroupMember.group_id.in_(select(tree.c.id))
            )
        return {InfraHelper.convert_uid(user_id) for user_id in db.exec(query).all()}

    @staticmethod
    def target_revision(db, card):
        attachments = db.exec(
            SqlBuilder.select.table(CardAttachment).where(CardAttachment.card_id == card.id).order_by(CardAttachment.id)
        ).all()
        return _hash(
            {
                "title": card.title,
                "body": card.description.model_dump(mode="json"),
                "column": str(card.project_column_id),
                "approvers": sorted(card.approver_uids or []),
                "attachments": [(item.get_uid(), item.updated_at.isoformat()) for item in attachments],
            }
        )

    def current_round(self, db, card):
        from sqlalchemy import update
        from ...core.db.DbEngine import DbEngine
        from ..models import Card

        if DbEngine.get_main_engine().dialect.name == "sqlite":
            db.exec(update(Card.__table__).where(Card.id == card.id).values(updated_at=Card.updated_at))

        pending = db.exec(
            SqlBuilder.select.table(DecisionCase).where(
                DecisionCase.card_id == card.id,
                DecisionCase.source_kind == "column_approval",
                DecisionCase.state == "pending",
            )
        ).first()
        if pending and pending.target_revision != self.target_revision(db, card):
            pending.state = "cancelled"
            pending.revision += 1
            db.update(pending)
            return None
        return pending

    def open(self, db, actor, project, card, target, channel):
        from .DecisionGate import DecisionGateBlocked, fence_move_authority

        fence_move_authority(db, column_approval=True)
        if not isinstance(actor, User):
            raise DecisionGateBlocked("human_move_request_required")
        self.flow._authorized(db, actor, project.get_uid(), card.get_uid(), channel, manage=True)
        revision = self.target_revision(db, card)
        pending = self.current_round(db, card)
        if pending:
            if pending.snapshot["column_uid"] != target.get_uid():
                raise DecisionGateBlocked("cancel_existing_approval")
            return {"approval_required": True, "round_id": pending.round_id, "decision_uid": pending.get_uid()}

        rule = ColumnApprovalRule.model_validate(target.approval_policy)
        requester = actor.get_uid()
        people = sorted(set(rule.people) | set(card.approver_uids or []))
        groups = [
            {**group.model_dump(), "candidates": sorted(self.members(db, project, group.kind, group.uid) - {requester})}
            for group in rule.groups
        ]
        candidates = set(people).union(*(group["candidates"] for group in groups))
        eligible = self.flow._authorization(db, candidates, project.id, card, channel)
        if requester in people or not set(people) <= eligible:
            raise DecisionGateBlocked("required_approver_unavailable")
        for group in groups:
            group["candidates"] = [uid for uid in group["candidates"] if uid in eligible]
            if len(group["candidates"]) < group["required"]:
                raise DecisionGateBlocked("approval_quorum_unreachable")
        candidates = sorted(set(people).union(*(group["candidates"] for group in groups)))
        if len(candidates) > 256:
            raise DecisionGateBlocked("approval_candidate_limit")
        columns = self.columns(db, project.id)
        previous = InfraHelper.convert_uid(card.project_column_id)
        destinations = {}
        for key, destination in (("passed", rule.approved), ("rejected", rule.rejected)):
            column = destination_column(destination, columns, previous)
            destinations[key] = {
                "uid": column.get_uid() if column else destination.column_uid,
                "label": column.name if column else None,
                "stage": destination.stage,
                "kind": destination.kind,
            }
        selected_groups = {team.get_uid(): team.name for team in self._teams(db, project)} if rule.groups else {}
        if any(group.kind == "group" for group in rule.groups):
            selected_groups.update({group.get_uid(): group.display_name for group in self._company_groups(db, project)})
        for group in groups:
            group["label"] = selected_groups.get(group["uid"], group["uid"])
        snapshot = {
            "authorization": "column_approval",
            "configured_revision": _hash(target.approval_policy),
            "column_uid": target.get_uid(),
            "previous_uid": previous,
            "participant_uids": candidates,
            "people": people,
            "people_labels": {
                user.get_uid(): user.get_fullname()
                for user in db.exec(
                    SqlBuilder.select.table(User).where(User.id.in_([_uid(uid) for uid in people]))
                ).all()
            }
            if people
            else {},
            "bot_labels": {bot.get_uid(): bot.name for bot in self._bots(db, project) if bot.get_uid() in rule.bots}
            if rule.bots
            else {},
            "groups": groups,
            "bots": rule.bots,
            "destinations": destinations,
        }
        case = DecisionCase(
            project_id=project.id,
            card_id=card.id,
            creator_id=actor.id,
            request_id=str(uuid4()),
            request_hash=_hash(snapshot),
            round_id=str(uuid4()),
            source_kind="column_approval",
            question=target.name,
            target_revision=revision,
            policy_revision=_hash(snapshot),
            snapshot=snapshot,
            deadline=SafeDateTime.now() + timedelta(minutes=5) if rule.bots else None,
        )
        db.insert(case)
        if rule.bots:
            from ...tasks.bots.ColumnApprovalBotTask import dispatch_column_approval

            db.after_commit(lambda: dispatch_column_approval(case.get_uid()))
        return {"approval_required": True, "round_id": case.round_id, "decision_uid": case.get_uid()}

    def evaluate(self, db, project, card, case, channel, now, rows, authorization=None):
        snapshot = case.snapshot
        eligible = authorization
        if eligible is None:
            eligible = self.flow._authorization(db, snapshot["participant_uids"], project.id, card, channel)
        people = {uid: uid in eligible for uid in snapshot["people"]}
        groups = [
            {
                **group,
                "eligible": set(group["candidates"])
                & eligible
                & self.members(db, project, group["kind"], group["uid"]),
            }
            for group in snapshot["groups"]
        ]
        votes = {InfraHelper.convert_uid(row.actor_id): row.choice for row in rows}
        enabled = {bot.get_uid() for bot in self._bots(db, project)} if snapshot["bots"] else set()
        bots = {
            uid: "unavailable"
            if uid not in enabled
            else snapshot.get("bot_votes", {}).get(
                uid, {"choice": "unavailable" if case.deadline and now >= _aware(case.deadline) else "pending"}
            )["choice"]
            for uid in snapshot["bots"]
        }
        state, progress = evaluate_column_approval(people, groups, votes, bots)
        active = (set(snapshot["people"]).union(*(group["eligible"] for group in groups)) & eligible) - votes.keys()
        return state, progress, bots, active

    def cancel(self, actor, project_uid, card_uid, round_id, channel):
        with self.flow._transaction(column_approval=True) as db:
            _, card = self.flow._authorized(db, actor, project_uid, card_uid, channel, manage=True)
            case = db.exec(
                SqlBuilder.select.table(DecisionCase).where(
                    DecisionCase.card_id == card.id,
                    DecisionCase.round_id == round_id,
                    DecisionCase.source_kind == "column_approval",
                )
            ).first()
            if case is None:
                raise DecisionMissing()
            if case.state != "pending":
                raise DecisionConflict("Only a pending approval can be cancelled")
            case.state = "cancelled"
            case.revision += 1
            db.update(case)
            return {"state": case.state, "round_id": case.round_id}

    def finish(self, db, project, card, case, channel):
        from .DecisionGate import DecisionGateBlocked

        destination = case.snapshot["destinations"][case.state]
        columns = self.columns(db, project.id)
        column = columns.get(destination["uid"])
        if column is None:
            return {"status": "blocked", "reason": "approval_destination_unavailable"}
        uid = column.get_uid()
        if destination["kind"] == "workflow" and column.workflow_stage != destination["stage"]:
            return {"status": "blocked", "reason": "approval_destination_stage_changed", "column_uid": uid}
        if column.id == card.project_column_id:
            return {"status": "unchanged", "column_uid": uid}

        requester = db.exec(SqlBuilder.select.table(User).where(User.id == case.creator_id)).first()
        try:
            with db.savepoint():
                if not requester:
                    raise DecisionDenied()
                self.flow._authorized(db, requester, project.get_uid(), card.get_uid(), channel, manage=True)
                if column.approval_policy and (
                    case.state != "passed"
                    or uid != case.snapshot["column_uid"]
                    or _hash(column.approval_policy) != case.snapshot["configured_revision"]
                ):
                    raise DecisionGateBlocked("destination_requires_approval")
                if self.flow.service.card._root_move_family(db, project, card, column):
                    raise DecisionGateBlocked("destination_requires_family_confirmation")
                if not self.flow.service.card._change_order(
                    requester, project, card, 0, column, channel=channel, approved_column=column.id
                ):
                    raise DecisionGateBlocked("approval_destination_unavailable")
        except (DecisionDenied, DecisionMissing):
            return {"status": "blocked", "reason": "move_authority_changed", "column_uid": uid}
        except DecisionGateBlocked as exc:
            return {"status": "blocked", "reason": exc.reason, "column_uid": uid}
        return {"status": "moved", "column_uid": uid}

    def settle(self, db, project, card, case, channel):
        self.flow._validate_policy_snapshot(case)
        if self.target_revision(db, card) != case.target_revision:
            case.state = "cancelled"
        else:
            state, progress, bots, _ = self.evaluate(
                db, project, card, case, channel, SafeDateTime.now(), self.flow._response_rows(db, case)
            )
            if state == "pending":
                return
            case.state = state
            case.snapshot = {
                **case.snapshot,
                "final_progress": [progress, bots],
                "effect_result": self.finish(db, project, card, case, channel),
            }
        case.revision += 1
        db.update(case)

    def sweep(self, limit=100):
        from sqlalchemy import update
        from ...core.db import DbSession
        from ..models import Card

        with DbSession.use(readonly=False) as db:
            pending = db.exec(
                SqlBuilder.select.table(DecisionCase)
                .where(DecisionCase.source_kind == "column_approval", DecisionCase.state == "pending")
                .order_by(DecisionCase.updated_at, DecisionCase.id)
                .limit(limit)
            ).all()
        for item in pending:
            with self.flow._transaction(column_approval=True) as db:
                case = db.exec(
                    SqlBuilder.select.table(DecisionCase).where(
                        DecisionCase.id == item.id, DecisionCase.state == "pending"
                    )
                ).first()
                if not case:
                    continue
                card = db.exec(SqlBuilder.select.table(Card).where(Card.id == case.card_id)).first()
                project = db.exec(SqlBuilder.select.table(Project).where(Project.id == case.project_id)).first()
                if card and project and card.project_id == project.id:
                    self.settle(db, project, card, case, CollaborationChannel.HumanUI)
                else:
                    case.state = "cancelled"
                    case.revision += 1
                    db.update(case)
                if case.state == "pending":
                    db.exec(
                        update(DecisionCase.__table__)
                        .where(DecisionCase.id == case.id)
                        .values(updated_at=SafeDateTime.now())
                    )

    def bot_rounds(self, bot, project_uid):
        with self.flow._transaction(read_only=True) as db:
            project = db.exec(SqlBuilder.select.table(Project).where(Project.id == _uid(project_uid))).first()
            if not project or bot.get_uid() not in {item.get_uid() for item in self._bots(db, project)}:
                raise DecisionDenied()
            cases = db.exec(
                SqlBuilder.select.table(DecisionCase)
                .where(
                    DecisionCase.project_id == project.id,
                    DecisionCase.source_kind == "column_approval",
                    DecisionCase.state == "pending",
                )
                .order_by(DecisionCase.id)
                .limit(100)
            ).all()
            return {
                "items": [
                    {
                        "round_id": case.round_id,
                        "card_id": InfraHelper.convert_uid(case.card_id),
                        "deadline": _aware(case.deadline).isoformat(),
                    }
                    for case in cases
                    if bot.get_uid() in case.snapshot["bots"]
                    and bot.get_uid() not in case.snapshot.get("bot_votes", {})
                    and case.deadline
                    and _aware(case.deadline) > SafeDateTime.now()
                    and self.flow.service.card.resolve_readable_card(
                        project, case.card_id, bot, CollaborationChannel.Mcp
                    )
                ]
            }

    def respond_bot(self, bot, project_uid, card_uid, round_id, choice, reason=None):
        from ...core.db import EditorContentModel
        from ...publishers import CardCommentPublisher
        from ..models import CardComment
        from .CardChangeTransaction import dispatch_after_commit
        from .DecisionFlow import rejection_reason

        reason = rejection_reason(choice, reason)
        with self.flow._transaction(column_approval=True) as db:
            resolved = self.flow.service.card.resolve_readable_card(
                project_uid, card_uid, bot, CollaborationChannel.Mcp
            )
            if resolved is None:
                raise DecisionDenied()
            project, card, _ = resolved
            case = db.exec(
                SqlBuilder.select.table(DecisionCase).where(
                    DecisionCase.project_id == project.id,
                    DecisionCase.card_id == card.id,
                    DecisionCase.round_id == round_id,
                    DecisionCase.source_kind == "column_approval",
                )
            ).first()
            uid = bot.get_uid()
            if (
                not case
                or uid not in case.snapshot["bots"]
                or uid not in {item.get_uid() for item in self._bots(db, project)}
            ):
                raise DecisionDenied()
            recorded = case.snapshot.get("bot_votes", {}).get(uid)
            if recorded:
                if (recorded["choice"], recorded["reason"]) != (choice, reason):
                    raise DecisionConflict("Your response is already recorded")
                return {"state": case.state, "round_id": round_id, "choice": choice, "replayed": True}
            if case.state != "pending" or not case.deadline or _aware(case.deadline) <= SafeDateTime.now():
                raise DecisionConflict("The bot response window has closed")
            if self.target_revision(db, card) != case.target_revision:
                raise DecisionConflict("Target revision changed")
            now = SafeDateTime.now()
            vote = {"choice": choice, "reason": reason, "responded_at": now.isoformat()}
            if reason is not None:
                comment = CardComment(
                    card_id=card.id,
                    bot_id=bot.id,
                    created_at=now,
                    approval_round_id=round_id,
                    content=EditorContentModel(content=reason),
                )
                db.insert(comment)
                self.flow.service.card.mark_card_changed(card, "comment", comment.id, touch_updated_at=False)
                dispatch_after_commit(CardCommentPublisher.created, bot, project, card, comment)
                vote["comment_uid"] = comment.get_uid()
            case.snapshot = {**case.snapshot, "bot_votes": {**case.snapshot.get("bot_votes", {}), uid: vote}}
            case.revision += 1
            self.settle(db, project, card, case, CollaborationChannel.HumanUI)
            db.update(case)
            return {
                "state": case.state,
                "round_id": round_id,
                "choice": choice,
                "effect_result": case.snapshot.get("effect_result"),
                "replayed": False,
            }
