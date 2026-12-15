"""Persisted native SCIM IDs work even when the IdP omits externalId."""

import pytest
from langboard_shared.core.db import DbSession
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.types import SafeDateTime
from langboard_shared.domain.models import (
    DirectoryGroupEdge,
    EmployeeMembershipPolicy,
    IdentityConnection,
    IdentityProvider,
    ScimGroup,
    ScimGroupMember,
    User,
    UserIdentityLink,
)
from langboard_shared.domain.services.factory.ScimProvisioningService import ScimProvisioningService
from langboard_shared.Env import Env
from sqlalchemy import create_engine, delete, event


@pytest.fixture
def membership(monkeypatch):
    engine = create_engine("sqlite://")
    for model in (
        EmployeeMembershipPolicy,
        ScimGroup,
        DirectoryGroupEdge,
        IdentityConnection,
        User,
        UserIdentityLink,
        ScimGroupMember,
    ):
        model.__table__.create(engine)
    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(type(Env), "SCIM_ISSUER", property(lambda _: "https://directory.example/"))
    monkeypatch.setattr(type(Env), "MCP_EMPLOYEE_GROUP_IDS", property(lambda _: []))
    with DbSession.use(readonly=False) as db:
        group = ScimGroup(
            source="scim", issuer="https://directory.example", display_name="Any IdP staff", external_id=None
        )
        other = ScimGroup(
            source="scim", issuer="https://directory.example", display_name="Customers", external_id="unrelated"
        )
        db.insert(group)
        db.insert(other)
    service = ScimProvisioningService(lambda _: None, lambda _: None, None)
    yield service, group, other, engine
    engine.dispose()


def add_member(group, index=1, *, issuer="https://directory.example", member=True):
    with DbSession.atomic() as db:
        user = User(
            firstname="Member",
            lastname=str(index),
            email=f"staff{index}@example.invalid",
            password="fixture",
            activated_at=SafeDateTime.now(),
        )
        db.insert(user)
        db.insert(
            UserIdentityLink(
                user_id=user.id, provider=IdentityProvider.Scim, issuer=issuer, external_id=f"staff-{index}"
            )
        )
        if member:
            db.insert(ScimGroupMember(user_id=user.id, group_id=group.id))
    return user


def test_native_group_selection_survives_service_restart(membership):
    service, group, _, _ = membership
    user = add_member(group)
    assert service.is_employee(user) is None
    saved = service.save_employee_membership_settings([group.get_uid(), group.get_uid()])
    assert saved["group_uids"] == [group.get_uid()]
    restarted = ScimProvisioningService(lambda _: None, lambda _: None, None)
    assert restarted.is_employee(user) is True
    assert [item["uid"] for item in restarted.list_employees()["items"]] == [user.get_uid()]


def test_unselected_removed_and_empty_membership_fail_closed(membership):
    service, group, other, _ = membership
    user = add_member(group)
    service.save_employee_membership_settings([other.get_uid()])
    assert service.is_employee(user) is False
    service.save_employee_membership_settings([group.get_uid()])
    assert service.is_employee(user) is True
    with DbSession.atomic() as db:
        db.exec(delete(ScimGroupMember).where(ScimGroupMember.user_id == user.id))
    assert service.is_employee(user) is False
    service.save_employee_membership_settings([])
    assert service.is_employee(user) is False


def test_authority_change_never_reuses_old_employee_selection(membership, monkeypatch):
    service, group, _, _ = membership
    user = add_member(group)
    service.save_employee_membership_settings([group.get_uid()])
    monkeypatch.setattr(type(Env), "SCIM_ISSUER", property(lambda _: "https://new.example"))
    assert service.is_employee(user) is False
    assert service.list_employees()["items"] == []


def test_unknown_group_cannot_grant_access(membership):
    service, _, _, _ = membership
    with pytest.raises(ValueError):
        service.save_employee_membership_settings(["not-a-synchronized-group"])
    assert service.get_employee_membership_settings()["configured"] is False


def test_avatar_projection_uses_verified_identity_and_bounded_reads(membership, monkeypatch):
    service, group, _, _ = membership
    engine = DbEngine.get_main_engine()
    with DbSession.use(readonly=False) as db:
        staff = User(
            firstname="Staff",
            lastname="Test",
            email="unrelated@customer.example",
            password="fixture",
            activated_at=SafeDateTime.now(),
        )
        customer = User(
            firstname="Customer",
            lastname="Test",
            email="looks-internal@staff.example",
            password="fixture",
            activated_at=SafeDateTime.now(),
        )
        db.insert(staff)
        db.insert(customer)
        db.insert(
            UserIdentityLink(
                user_id=staff.id,
                provider=IdentityProvider.Scim,
                issuer="https://directory.example",
                external_id="staff",
            )
        )
        db.insert(ScimGroupMember(user_id=staff.id, group_id=group.id))
    service.save_employee_membership_settings([group.get_uid()])
    reads = []

    def record(connection, cursor, statement, params, context, executemany):
        if statement.lstrip().upper().startswith(("SELECT", "WITH")):
            reads.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    result = service.classify_members([staff.id, customer.id])
    event.remove(engine, "before_cursor_execute", record)
    assert result == {staff.get_uid(): "internal", customer.get_uid(): "external"}
    assert len(reads) == 3
    service.save_employee_membership_settings([])
    assert service.classify_members([staff.id])[staff.get_uid()] == "external"


@pytest.mark.parametrize("size", [1, 25])
@pytest.mark.parametrize("mode,expected_reads", [("unknown", 2), ("oidc", 3), ("disabled-oidc", 2), ("empty-scim", 3)])
def test_avatar_projection_skips_unused_identity_sources(membership, monkeypatch, size, mode, expected_reads):
    service, _, _, _ = membership
    engine = DbEngine.get_main_engine()
    monkeypatch.setattr(
        type(Env),
        "CARD_INTERNAL_ACCESS_MODE",
        property(lambda _: "account" if mode == "disabled-oidc" else "oidc_issuers"),
    )
    monkeypatch.setattr(
        type(Env),
        "CARD_INTERNAL_OIDC_ISSUERS",
        property(lambda _: [] if mode == "unknown" else ["https://identity.example"]),
    )
    users = []
    with DbSession.use(readonly=False) as db:
        for index in range(size):
            user = User(
                firstname="Avatar",
                lastname=str(index),
                email=f"avatar{index}@example.invalid",
                password="fixture",
                activated_at=SafeDateTime.now() if index == 0 else None,
            )
            db.insert(user)
            db.insert(
                UserIdentityLink(
                    user_id=user.id,
                    provider=IdentityProvider.Oidc,
                    issuer="https://identity.example",
                    external_id=f"avatar{index}",
                )
            )
            users.append(user)
    if mode == "empty-scim":
        service.save_employee_membership_settings([])
    reads = []

    def record(connection, cursor, statement, params, context, executemany):
        if statement.lstrip().upper().startswith(("SELECT", "WITH")):
            reads.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        result = service.classify_members([user.id for user in users])
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert len(reads) == expected_reads
    if mode != "empty-scim":
        assert not any("scim_group" in sql for sql in reads)
    expected_active = "internal" if mode == "oidc" else "external" if mode == "empty-scim" else "unknown"
    assert result == {user.get_uid(): expected_active if index == 0 else "unknown" for index, user in enumerate(users)}
