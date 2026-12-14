IMMEDIATE_DELETE_BLOCK_MESSAGES: dict[str, str] = {
    "linked_resource": "Linked resource cards must be archived or unlinked before deletion.",
    "shared_visibility": "Shared cards must be archived before deletion.",
    "unsupported_visibility": "Cards with unsupported visibility must be archived before deletion.",
    "has_comments": "Cards with comments must be archived before deletion.",
    "has_checklists": "Cards with checklists must be archived before deletion.",
    "has_attachments": "Cards with attachments must be archived before deletion.",
    "has_relationships": "Cards with relationships must be archived before deletion.",
    "has_bot_scopes": "Cards with bot scopes must be archived before deletion.",
    "has_bot_schedules": "Cards with bot schedules must be archived before deletion.",
    "has_reminders": "Cards with reminders must be archived before deletion.",
    "has_app_ownership": "App-owned cards must be archived before deletion.",
    "has_app_resources": "Cards with app resources must be archived before deletion.",
    "has_app_signals": "Cards with signal bindings must be archived before deletion.",
    "has_app_interactions": "Cards with app interactions must be archived before deletion.",
    "has_execution_records": "Cards with execution records must be archived before deletion.",
    "has_approvals": "Cards with approval requests must be archived before deletion.",
    "has_decisions": "Cards with decisions must be archived before deletion.",
    "has_other_assignees": "Cards assigned to other members must be archived before deletion.",
    "has_whispers": "Cards with whisper threads must be archived before deletion.",
    "has_verification": "Cards with verification records must be archived before deletion.",
    "has_work_timers": "Cards with recorded work timers must be archived before deletion.",
}


class CardDeleteArchiveRequired(ValueError):
    """Unarchived card is not disposable and must be archived before deletion."""

    code = "CARD_DELETE_ARCHIVE_REQUIRED"

    def __init__(self, reason: str, message: str | None = None):
        self.reason = reason
        detail = message or IMMEDIATE_DELETE_BLOCK_MESSAGES.get(
            reason, f"Card must be archived before deletion ({reason})."
        )
        super().__init__(detail)
