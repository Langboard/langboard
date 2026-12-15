"""Check the current employee policy and bounded directory responses."""

from importlib import import_module
from types import SimpleNamespace
import pytest
from langboard.mcp_tools.UserMcp import get_employee_status, list_employees
from langboard_shared.core.db import DbSession
from langboard_shared.core.types import SafeDateTime
from langboard_shared.Env import Env
from src.api.tests.identity.test_employee_membership_settings import add_member, membership  # noqa: F401


@pytest.fixture
def directory(membership, monkeypatch):  # noqa: F811
    service, group, _, _ = membership
    group.external_id = "employees"
    with DbSession.atomic() as db:
        db.update(group)
    monkeypatch.setattr(type(Env), "MCP_EMPLOYEE_GROUP_IDS", property(lambda _: ["employees"]))
    return service, group


@pytest.mark.parametrize("groups,issuer", [([], "https://directory.example"), (["employees"], "")])
def test_missing_policy_returns_unknown_without_reading_membership(directory, monkeypatch, groups, issuer):
    from langboard_shared.core.db.DbEngine import DbEngine
    from sqlalchemy import event

    service, group = directory
    user = add_member(group)
    monkeypatch.setattr(type(Env), "MCP_EMPLOYEE_GROUP_IDS", property(lambda _: groups))
    monkeypatch.setattr(type(Env), "SCIM_ISSUER", property(lambda _: issuer))
    reads = []
    event.listen(DbEngine.get_main_engine(), "before_cursor_execute", lambda c, cur, sql, *_: reads.append(sql))
    assert service.is_employee(user) is None
    assert service.list_employees()["policy_status"] == "unknown"
    assert not any("scim_group_member" in sql for sql in reads)


@pytest.mark.parametrize("state", ["member", "removed", "other_issuer", "inactive", "deleted"])
def test_latest_scim_membership_and_identity_determine_classification(directory, state):
    service, group = directory
    user = add_member(
        group,
        member=state != "removed",
        issuer="https://other.example" if state == "other_issuer" else "https://directory.example",
    )
    cached = user.model_copy()
    with DbSession.atomic() as db:
        if state == "inactive":
            user.activated_at = None
        if state == "deleted":
            user.deleted_at = SafeDateTime.now()
        db.update(user)
    assert service.is_employee(cached) is (state == "member")


def test_directory_requires_current_access_even_with_employee_status(directory):
    service, group = directory
    user = add_member(group)
    domain = SimpleNamespace(scim_provisioning=service)
    assert get_employee_status(user, domain)["is_employee"] is True
    with pytest.raises(PermissionError):
        list_employees(user, domain)
    domain.user = SimpleNamespace(is_internal_member=service.is_employee)
    assert list_employees(user, domain)["items"][0]["uid"] == user.get_uid()


def test_admin_directory_is_bounded_and_omits_identity_and_email(directory):
    service, group = directory
    user, member, _ = [add_member(group, index) for index in range(3)]
    user.is_admin = True
    result = list_employees(user, SimpleNamespace(scim_provisioning=service), page=2, limit=1)
    assert result["has_more"] is True
    assert result["items"] == [
        {"uid": member.get_uid(), "username": member.username, "firstname": "Member", "lastname": "1"}
    ]
    with pytest.raises(ValueError):
        service.list_employees(page=0)
    with pytest.raises(ValueError):
        service.list_employees(limit=51)


def test_employee_query_filters_before_pagination_and_deduplicates_groups(monkeypatch):
    from contextlib import contextmanager
    from langboard_shared.domain.models import User
    from sqlalchemy import create_engine, text

    module = import_module("langboard_shared.infrastructure.repositories.factory.ScimGroupMemberRepository")
    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        columns = ", ".join(
            f'"{column.name}" {"INTEGER" if column.name == "id" else "TEXT"}' for column in User.__table__.columns
        )
        connection.execute(text(f"CREATE TABLE user ({columns})"))
        connection.execute(text("CREATE TABLE user_identity_link (user_id INTEGER, provider TEXT, issuer TEXT)"))
        connection.execute(text("CREATE TABLE scim_group_member (user_id INTEGER, group_id INTEGER)"))
        connection.execute(text("CREATE TABLE scim_group (id INTEGER, external_id TEXT, source TEXT, issuer TEXT)"))
        connection.execute(
            text("""INSERT INTO scim_group VALUES
            (1, 'employees', 'scim', 'https://directory.example'),
            (2, 'employees-two', 'scim', 'https://directory.example'),
            (3, 'guests', 'scim', 'https://directory.example'),
            (4, 'employees', 'scim', 'https://other.example'),
            (5, 'employees', 'local', ''),
            (6, 'employees', 'legacy-unresolved', '')""")
        )
        for uid, issuer, active, deleted, group in [
            (1, "https://directory.example", True, False, 1),
            (2, "https://other.example", True, False, 1),
            (3, "https://directory.example", False, False, 1),
            (4, "https://directory.example", True, True, 1),
            (5, "https://directory.example", True, False, 3),
            (6, "https://directory.example", True, False, 1),
            (7, "https://directory.example", True, False, 4),
            (8, "https://directory.example", True, False, 5),
            (9, "https://directory.example", True, False, 6),
        ]:
            connection.execute(
                text("INSERT INTO user (id, activated_at, deleted_at) VALUES (:id, :active, :deleted)"),
                {"id": uid, "active": "2026-10-04" if active else None, "deleted": "2026-10-04" if deleted else None},
            )
            connection.execute(
                text("INSERT INTO user_identity_link VALUES (:id, 'scim', :issuer)"), {"id": uid, "issuer": issuer}
            )
            connection.execute(text("INSERT INTO scim_group_member VALUES (:id, :group)"), {"id": uid, "group": group})
        connection.execute(text("INSERT INTO scim_group_member VALUES (1, 2)"))

    @contextmanager
    def session(**kwargs):
        assert kwargs == {"readonly": False}
        with engine.connect() as connection:
            yield SimpleNamespace(exec=connection.execute)

    monkeypatch.setattr(module.DbSession, "use", session)
    repository = module.ScimGroupMemberRepository.__new__(module.ScimGroupMemberRepository)
    assert [
        row.id
        for row in repository.get_employee_users(
            ["employees", "employees-two"], "https://directory.example", offset=0, limit=1
        )
    ] == [1]
    assert [
        row.id
        for row in repository.get_employee_users(
            ["employees", "employees-two"], "https://directory.example", offset=1, limit=1
        )
    ] == [6]
    assert repository.get_employee_users(["employees"], "https://missing.example", offset=0, limit=50) == []
    engine.dispose()
