from unittest.mock import Mock
import pytest
from langboard_shared.core.types import SnowflakeID
from langboard_shared.domain.models import GraphApprovalRequest, User
from langboard_shared.domain.models.GraphApprovalRequest import GraphApprovalOriginType, GraphApprovalStatus
from langboard_shared.domain.services.factory.GraphApprovalRequestService import GraphApprovalRequestService


@pytest.mark.parametrize("reason", [None, "Not permitted"])
def test_direct_rejection_preserves_optional_reason_and_resumes_once(monkeypatch, reason):
    approval = GraphApprovalRequest(thread_id="legacy", request_type=GraphApprovalOriginType.Chat)
    repository = Mock()
    repository.graph_approval_request.get_by_id_like.return_value = approval
    repository.graph_approval_request.get_detail.return_value = None
    repository.internal_bot_run.get_board_chat_run_by_approval.return_value = None
    service = GraphApprovalRequestService(lambda _: None, lambda _: None, repository)
    resume = Mock(return_value={"interrupts": [{"id": "next"}]})
    monkeypatch.setattr(GraphApprovalRequestService, "_GraphApprovalRequestService__resume_graph", resume)
    user = User(firstname="Test", lastname="Reviewer", password="unused", email="reviewer@example.invalid")
    uid = approval.get_uid()

    approval.decision_case_id = SnowflakeID(1)
    assert service.reject(uid, user, reason) is None
    assert service.approve(uid, user) is None
    resume.assert_not_called()

    approval.decision_case_id = None
    assert service.reject(uid, user, reason) is approval
    assert approval.status == GraphApprovalStatus.Rejected
    assert approval.rejection_reason == reason
    assert approval.resolved_by_user_id == user.id
    assert approval.resolved_at is not None
    assert service.approve(uid, user) is None
    assert service.reject(uid, user, reason) is None
    resume.assert_called_once_with(approval, {"approved": False, "rejected": True, "reason": reason or ""})
    repository.graph_approval_request.update.assert_called_once_with(approval)
