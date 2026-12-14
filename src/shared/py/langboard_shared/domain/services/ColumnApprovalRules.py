"""Board column approval rules and deterministic evaluation of a frozen round."""

from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from typing_extensions import Annotated


ApprovalUID = Annotated[str, StringConstraints(pattern=r"^[0-9A-Za-z]{11}$")]


class ApprovalGroup(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["team", "group"]
    uid: ApprovalUID
    required: int = Field(strict=True, ge=1, le=256)


class ApprovalDestination(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["previous", "leftmost", "column", "workflow"] = "previous"
    column_uid: ApprovalUID | None = None
    stage: str | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def validate_target(self):
        if (self.kind in {"column", "workflow"}) != (self.column_uid is not None):
            raise ValueError("Choose a destination column")
        if (self.kind == "workflow") != (self.stage is not None):
            raise ValueError("Choose a workflow stage")
        return self


class InvalidApprovalDestination(ValueError):
    pass


class ColumnApprovalRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    people: list[ApprovalUID] = Field(default_factory=list, max_length=256)
    groups: list[ApprovalGroup] = Field(default_factory=list, max_length=64)
    bots: list[ApprovalUID] = Field(default_factory=list, max_length=64)
    approved: ApprovalDestination = Field(default_factory=ApprovalDestination)
    rejected: ApprovalDestination = Field(default_factory=ApprovalDestination)

    @model_validator(mode="after")
    def validate_conditions(self):
        if not (self.people or self.groups or self.bots):
            raise ValueError("Select at least one approval condition")
        if (
            len(self.people) != len(set(self.people))
            or len(self.bots) != len(set(self.bots))
            or len(self.groups) != len({(group.kind, group.uid) for group in self.groups})
        ):
            raise ValueError("Approval conditions must be unique")
        return self


def destination_column(destination, columns, previous_uid=None):
    if destination.kind == "previous":
        return columns.get(previous_uid)
    if destination.kind == "leftmost":
        return min(columns.values(), key=lambda column: (column.order, column.id), default=None)
    column = columns.get(destination.column_uid)
    if column and destination.kind == "workflow" and column.workflow_stage != destination.stage:
        return None
    return column


def check_column_approval_graph(columns, rules):
    """Check both outcome paths. Returning to the occupied source is a no-op."""
    edges = {uid: [] for uid in rules}
    for uid, rule in rules.items():
        for destination in (rule.approved, rule.rejected):
            if destination.kind == "previous":
                continue
            column = destination_column(destination, columns)
            if column is None:
                raise InvalidApprovalDestination("The selected approval destination is unavailable")
            target = column.get_uid()
            if target != uid and target in rules:
                edges[uid].append(target)
    checked = set()
    for start in edges:
        path = []
        visiting = set()
        stack = [(start, False)]
        while stack:
            uid, leaving = stack.pop()
            if leaving:
                path.pop()
                visiting.remove(uid)
                checked.add(uid)
                continue
            if uid in checked:
                continue
            if uid in visiting:
                cycle = path[path.index(uid) :] + [uid]
                raise InvalidApprovalDestination(
                    "Approval policy cycle: " + " → ".join(columns[key].name for key in cycle)
                )
            visiting.add(uid)
            path.append(uid)
            stack.append((uid, True))
            stack.extend((target, False) for target in edges[uid])


def evaluate_column_approval(people, groups, human_votes, bot_votes):
    """Evaluate currently eligible votes. One human vote may satisfy multiple conditions."""
    rejected = any(not eligible or human_votes.get(uid) == "reject" for uid, eligible in people.items())
    pending = any(human_votes.get(uid) != "approve" for uid in people)
    progress = []
    for group in groups:
        candidates = group["eligible"]
        approved = sum(human_votes.get(uid) == "approve" for uid in candidates)
        remaining = sum(uid not in human_votes for uid in candidates)
        rejected |= approved + remaining < group["required"]
        pending |= approved < group["required"]
        progress.append(
            {
                "uid": group["uid"],
                "kind": group["kind"],
                "label": group.get("label", group["uid"]),
                "approved": approved,
                "required": group["required"],
            }
        )
    rejected |= "reject" in bot_votes.values()
    pending |= "pending" in bot_votes.values()
    return ("rejected" if rejected else "pending" if pending else "passed"), progress
