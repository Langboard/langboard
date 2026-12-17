# ruff: noqa: F811
"""App submissions from accounts without board rights, on boards opened to every account."""

import io
from hashlib import sha256
from types import SimpleNamespace
import langboard.routes.settings.AppCardAttachmentApi  # noqa: F401
import langboard.routes.settings.AppCardCreationApi  # noqa: F401
import langboard.routes.settings.AppCardDescriptionApi  # noqa: F401
import langboard.routes.settings.AppCardReadApi  # noqa: F401
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from langboard.mcp_integration.Server import McpServer
from langboard.mcp_tools.AppConnectionMcp import connect_app
from langboard.middlewares.McpAuthMiddleware import mcp_auth_context
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.core.routing import AppRouter
from langboard_shared.core.storage import FileModel, Storage
from langboard_shared.core.types import SafeDateTime, SnowflakeID
from langboard_shared.domain.models import (
    AppConnection,
    AppDefinition,
    AppResourceBinding,
    BoardAppBinding,
    Card,
    CardAppOwnership,
    CardAppResourceSelection,
    User,
)
from langboard_shared.domain.services.app_card_attachments import upload_app_card_attachment
from langboard_shared.domain.services.AppCardCreation import (
    create_app_card,
    creation_payload_fingerprint,
    read_app_card_creation_receipt,
)
from langboard_shared.domain.services.AppCardDescription import (
    AppCardDescriptionConflict,
    description_revision,
    replace_app_card_description,
)
from langboard_shared.domain.services.AppCardRead import read_app_card
from langboard_shared.domain.services.AppConnectionManagement import open_app_session
from langboard_shared.domain.services.AppGovernance import (
    AppGovernanceDenied,
    current_policy,
    save_policy,
)
from langboard_shared.domain.services.AppRegistry import set_board_consent
from langboard_shared.domain.services.NativeMcpConsent import connect_native_client
from langboard_shared.Env import Env
from langboard_shared.publishers import CardAttachmentPublisher, CardPublisher
from langboard_shared.tasks.activities import CardActivityTask
from langboard_shared.tasks.bots import CardBotTask
from langboard_shared.tasks.notifications import ProjectEmailNotificationTask
from test_app_card_creation import creation  # noqa: F401


PASSWORD_HASH = "$2b$12$2us.T312V4zQeyePxKUcHefHkiiZZIdFVb2pwe6QNyDT1hsGmchMi"
CARDS = ["attachments.write", "cards.create", "cards.read", "resources.read"]
IDENTITY = {"resource_type": "project", "external_resource_id": "erp-project"}


def add_account(email):
    """An active account that is neither an employee nor a member of any board."""
    with DbSession.atomic() as db:
        db.insert(
            User(
                firstname="Outside",
                lastname="Account",
                email=email,
                password=PASSWORD_HASH,
                activated_at=SafeDateTime.now(),
            )
        )
        return db.exec(SqlBuilder.select.table(User).where(User.email == email)).first()


def definition_row():
    with DbSession.use(readonly=False) as db:
        return db.exec(SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == "example-erp")).first()


def binding_row(creation):
    with DbSession.use(readonly=False) as db:
        return db.exec(SqlBuilder.select.table(BoardAppBinding).where(BoardAppBinding.id == creation[3].id)).first()


def declare(creation, capabilities):
    with DbSession.atomic() as db:
        definition = db.exec(SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == "example-erp")).first()
        definition.declaration = {**definition.declaration, "capabilities": capabilities}
        db.update(definition)


def consent(creation, capabilities, submission_scope=None):
    """Save board grants through the board settings service, from freshly read rows."""
    board = creation[0]
    definition, binding = definition_row(), binding_row(creation)
    return set_board_consent(
        board[0],
        board[1],
        board[2].get_uid(),
        definition.key,
        definition.edit_revision(),
        binding.get_uid(),
        binding.edit_revision(),
        capabilities,
        submission_scope,
    )


@pytest.fixture(autouse=True)
def no_background_work(monkeypatch):
    """No mail fan-out or card-event thread may outlive a test and race its next write or the schema drop."""
    monkeypatch.setattr(ProjectEmailNotificationTask, "fanout_project_activity_email", lambda *args: None)
    for tasks in (CardActivityTask, CardBotTask):
        for task in ("card_created", "card_updated", "card_moved"):
            monkeypatch.setattr(tasks, task, lambda *args, **kwargs: None)


@pytest.fixture
def open_board(creation, monkeypatch):
    """The instance's own access mode: an unclassified account is not internal."""
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_ACCESS_MODE", property(lambda _: "scim"))
    declare(creation, CARDS)
    consent(creation, CARDS, "users")
    return creation


@pytest.mark.parametrize("board", ["postgresql-test"], indirect=True)
def test_board_consent_opens_and_closes_submissions(creation):
    board, _, _, _, _, definition, _ = creation
    declare(creation, CARDS)
    kept = consent(creation, CARDS[:3])
    assert kept["submission_scope"] == "members"
    with pytest.raises(ValueError):
        consent(creation, ["resources.read"], "users")
    with pytest.raises(ValueError):
        consent(creation, CARDS[:3], "everyone")
    opened = consent(creation, CARDS[:3], "users")
    assert opened["submission_scope"] == "users" and opened["revision"] != kept["revision"]
    item = next(row for row in board[0].get_app_catalog(board[1], board[2].get_uid()) if row["key"] == definition.key)
    assert item["binding"]["submission_scope"] == "users"
    closed = consent(creation, CARDS[:3], "members")
    assert closed["granted_capabilities"] == CARDS[:3]
    # A board that returns to its members keeps the revision it had before it opened.
    assert closed["submission_scope"] == "members" and closed["revision"] == kept["revision"]


@pytest.mark.parametrize("board", ["postgresql-test"], indirect=True)
def test_account_without_board_rights_submits_to_an_open_board(creation, monkeypatch, tmp_path):
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_ACCESS_MODE", property(lambda _: "scim"))
    board, token, connection, resource, *_ = creation
    project = board[2]
    outsider = add_account("outside-account@example.invalid")
    # A members-only board needs rights and a selected resource; an outsider has neither.
    session = open_app_session(outsider, "example-erp")
    assert session["app"] == {"key": "example-erp", "name": "Example ERP", "version": "1.0.0"}
    assert session["boards"] == [] and session["connection"]["state"] == "connected"
    with pytest.raises(AppGovernanceDenied):
        create_app_card(
            session["credential"]["token"], project.id, None, "issue-9", "Outside issue", card_type="issue", **IDENTITY
        )
    owner = open_app_session(board[1], "example-erp")
    assert [
        (row["submission_scope"], row["capabilities"], [item["external_id"] for item in row["resources"]])
        for row in owner["boards"]
    ] == [("members", ["cards.create", "cards.presentation", "resources.read"], ["erp-project"])]

    declare(creation, CARDS)
    consent(creation, CARDS, "users")
    session = open_app_session(outsider, "example-erp")
    [listed] = session["boards"]
    assert listed["uid"] == project.get_uid() and listed["title"] == project.title
    assert listed["submission_scope"] == "users" and listed["resources"] == []
    assert listed["capabilities"] == sorted(CARDS)
    assert listed["card_types"] == ["issue", "task"] and listed["resource_types"] == ["project"]
    again = open_app_session(outsider, "example-erp")
    assert again["connection"]["uid"] == session["connection"]["uid"]
    assert again["credential"]["token"] != session["credential"]["token"]
    with pytest.raises(ValueError):
        open_app_session(outsider, "Not An App Key")

    def save_file(file, storage, name, original):
        (tmp_path / name).write_bytes(file.read())
        return FileModel(
            storage_type="local",
            storage_name=storage.value,
            original_filename=original,
            filename=name,
            path=f"/file/{name}",
        )

    monkeypatch.setattr(Storage, "upload_named", save_file)
    monkeypatch.setattr(CardAttachmentPublisher, "uploaded", lambda *args: None)
    monkeypatch.setattr(CardPublisher, "metadata_changed", lambda *args: None)
    monkeypatch.setattr(CardPublisher, "updated", lambda *args: None)
    app = FastAPI()
    app.include_router(AppRouter.api)
    headers = {"Authorization": f"Bearer {session['credential']['token']}"}
    board_path = f"/apps/v1/boards/{project.get_uid()}"
    cards_path = f"{board_path}/cards"
    body = {
        **IDENTITY,
        "external_id": "issue-9",
        "title": "Outside issue",
        "description": "first body",
        "card_type": "issue",
    }

    def send(client, path, data):
        return client.post(
            path,
            headers=headers,
            files={"attachment": ("evidence.txt", io.BytesIO(data), "text/plain")},
            data={"sha256": sha256(data).hexdigest(), "byte_size": str(len(data))},
        )

    with TestClient(app) as client:
        assert client.post(cards_path, json=body).status_code == 401
        created = client.post(cards_path, json=body, headers=headers)
        assert created.status_code == 201, created.text
        assert created.json()["created"] is True
        card_uid = created.json()["card_uid"]
        replayed = client.post(cards_path, json=body, headers=headers)
        assert replayed.status_code == 200 and replayed.json()["created"] is False
        assert (replayed.json()["card_uid"], replayed.json()["receipt_uid"]) == (
            created.json()["card_uid"],
            created.json()["receipt_uid"],
        )
        assert client.post(cards_path, json={**body, "title": "Other title"}, headers=headers).status_code == 409
        for invalid in (
            {**body, "external_id": "issue-10", "resource_uid": resource.get_uid()},
            {**body, "external_id": "issue-10", "resource_type": "site", "external_resource_id": "example.com"},
            {**body, "external_id": "issue-10", "resource_type": None},
            {**body, "external_id": "issue-10", "external_resource_id": ""},
        ):
            assert client.post(cards_path, json=invalid, headers=headers).status_code == 400

        card_path = f"{cards_path}/{card_uid}"
        read = client.get(card_path, headers=headers)
        assert read.status_code == 200, read.text
        assert read.json()["description"]["revision"] == description_revision("first body")
        assert read.json()["source"] == {"app_key": "example-erp", "connection_uid": session["connection"]["uid"]}
        description_path = f"{card_path}/description"
        revision = read.json()["description"]["revision"]
        replaced = client.put(
            description_path, json={"description": "final body", "expected_revision": revision}, headers=headers
        )
        assert replaced.status_code == 200 and replaced.json() == {
            "card_uid": card_uid,
            "revision": description_revision("final body"),
            "changed": True,
        }
        assert (
            client.put(
                description_path, json={"description": "third body", "expected_revision": revision}, headers=headers
            ).status_code
            == 409
        )
        assert (
            client.put(description_path, json={"description": "final body"}, headers=headers).json()["changed"] is False
        )
        # Without a revision the body is replaced unconditionally.
        assert client.put(description_path, json={"description": ""}, headers=headers).json() == {
            "card_uid": card_uid,
            "revision": description_revision(""),
            "changed": True,
        }
        current_revision = client.get(card_path, headers=headers).json()["description"]["revision"]
        assert client.put(
            description_path, json={"description": "final body", "expected_revision": current_revision}, headers=headers
        ).json() == {"card_uid": card_uid, "revision": description_revision("final body"), "changed": True}

        attachment_path = f"{card_path}/attachments/capture:1"
        first = send(client, attachment_path, b"evidence")
        assert first.status_code == 201, first.text
        receipt = first.json()["receipt"]
        assert receipt["url"] == "/file/" + next(tmp_path.iterdir()).name
        replay = send(client, attachment_path, b"evidence")
        assert replay.status_code == 200 and replay.json() == {"created": False, "receipt": receipt}
        assert send(client, attachment_path, b"changed").status_code == 409
        # A receipt is read only through the submitter's own resource.
        receipt_path = f"{board_path}/card-creation-receipt"
        receipt_query = {
            "external_id": "issue-9",
            "payload_fingerprint": creation_payload_fingerprint("Outside issue", "first body", None, "issue"),
        }
        assert (
            client.get(
                receipt_path, params={**receipt_query, "resource_uid": resource.get_uid()}, headers=headers
            ).status_code
            == 403
        )

        with DbSession.atomic() as db:
            card = db.exec(
                SqlBuilder.select.table(Card).where(Card.id == SnowflakeID.from_short_code(card_uid))
            ).first()
            assert card.visibility == "INTERNAL" and card.created_by_user_id == outsider.id
            assert card.description.content == "final body"
            [ownership] = db.exec(
                SqlBuilder.select.table(CardAppOwnership).where(CardAppOwnership.card_id == card.id)
            ).all()
            assert ownership.app_key == "example-erp"
            [selection] = db.exec(
                SqlBuilder.select.table(CardAppResourceSelection).where(CardAppResourceSelection.card_id == card.id)
            ).all()
            assert selection.connection_id != connection.id
            [bound] = db.exec(
                SqlBuilder.select.table(AppResourceBinding).where(
                    AppResourceBinding.connection_id == selection.connection_id
                )
            ).all()
            assert (bound.is_selected, bound.access_state, bound.access_revision) == (True, "granted", 1)
            assert selection.resource_uids == [bound.get_uid()] and bound.resource_type == "project"
            bound_uid = bound.get_uid()

    # Closing the board ends the outsider's access at once.
    consent(creation, CARDS, "members")
    with TestClient(app) as client:
        assert client.get(card_path, headers=headers).status_code == 403
        assert client.post(cards_path, json=body, headers=headers).status_code == 403
        assert client.put(description_path, json={"description": "late body"}, headers=headers).status_code == 403
        assert send(client, attachment_path, b"evidence").status_code == 403
        # Another connection never reaches the card, even with the owner's rights.
        assert client.get(card_path, headers={"Authorization": f"Bearer {token}"}).status_code == 403
    consent(creation, CARDS, "users")
    with TestClient(app) as client:
        reconciled = client.get(receipt_path, params={**receipt_query, "resource_uid": bound_uid}, headers=headers)
        assert reconciled.status_code == 200 and reconciled.json()["receipt"]["card_uid"] == card_uid


@pytest.mark.parametrize("board", ["postgresql-test"], indirect=True)
def test_submission_boards_name_what_each_board_grants(creation, monkeypatch):
    """A client reads what a board grants before it sends, and a board that cannot take cards is not named."""
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_ACCESS_MODE", property(lambda _: "scim"))
    board, _, _, _, resource, *_ = creation
    project, owner = board[2], board[1]

    # The fixture's board takes cards but no attachments, and only from its members.
    [listed] = open_app_session(owner, "example-erp")["boards"]
    assert (listed["submission_scope"], listed["capabilities"]) == (
        "members",
        ["cards.create", "cards.presentation", "resources.read"],
    )
    # A grant is named only while the app declares the capability.
    declare(creation, CARDS)
    [listed] = open_app_session(owner, "example-erp")["boards"]
    assert (listed["submission_scope"], listed["capabilities"]) == ("members", ["cards.create", "resources.read"])
    opened = consent(creation, ["cards.create", "resources.read"], "users")
    assert opened["granted_capabilities"] == ["cards.create", "resources.read"]
    session = open_app_session(owner, "example-erp")
    [listed] = session["boards"]
    assert (listed["submission_scope"], listed["capabilities"]) == ("users", ["cards.create", "resources.read"])
    created = create_app_card(
        session["credential"]["token"], project.id, resource.id, "issue-7", "Kept card", card_type="issue"
    )
    # The card is created; the upload is what the board did not grant.
    upload = SimpleNamespace(filename="evidence.txt", file=io.BytesIO(b"evidence"))
    with pytest.raises(AppGovernanceDenied):
        upload_app_card_attachment(
            session["credential"]["token"],
            project.id,
            SnowflakeID.from_short_code(created["card_uid"]),
            "capture:1",
            sha256(b"evidence").hexdigest(),
            8,
            upload,
        )

    # A board without a grant that card creation needs is not named at all;
    # opening one without it is refused where the grants are saved.
    consent(creation, ["cards.create", "cards.read"], "members")
    assert open_app_session(owner, "example-erp")["boards"] == []
    with pytest.raises(ValueError):
        consent(creation, ["cards.read", "resources.read"], "users")
    consent(creation, CARDS, "users")
    [listed] = open_app_session(owner, "example-erp")["boards"]
    assert listed["capabilities"] == sorted(CARDS)


@pytest.mark.parametrize("board", ["postgresql-test"], indirect=True)
def test_a_board_without_a_backlog_column_is_not_named(open_board):
    """Card creation lands in the mapped backlog column; a board without one refuses every card."""
    board, *_ = open_board
    project, owner = board[2], board[1]

    def map_again(mapping):
        with DbSession.atomic() as db:
            binding = db.exec(
                SqlBuilder.select.table(BoardAppBinding).where(BoardAppBinding.project_id == project.id)
            ).first()
            kept = binding.workflow_mapping
            binding.workflow_mapping = mapping
            db.update(binding)
            return kept

    assert [row["uid"] for row in open_app_session(owner, "example-erp")["boards"]] == [project.get_uid()]
    mapping = map_again({})
    session = open_app_session(owner, "example-erp")
    assert session["boards"] == []
    with pytest.raises(AppGovernanceDenied):
        create_app_card(
            session["credential"]["token"], project.id, None, "issue-8", "Unmapped board", card_type="issue", **IDENTITY
        )
    map_again(mapping)
    assert [row["uid"] for row in open_app_session(owner, "example-erp")["boards"]] == [project.get_uid()]


@pytest.mark.parametrize("board", ["postgresql-test"], indirect=True)
def test_two_accounts_on_an_open_board_keep_their_own_cards(open_board):
    board, *_ = open_board
    project = board[2]
    first = open_app_session(add_account("first-account@example.invalid"), "example-erp")
    second = open_app_session(add_account("second-account@example.invalid"), "example-erp")
    assert first["connection"]["uid"] != second["connection"]["uid"]
    created = create_app_card(
        first["credential"]["token"], project.id, None, "issue-1", "First issue", card_type="issue", **IDENTITY
    )
    other = create_app_card(
        second["credential"]["token"], project.id, None, "issue-2", "Second issue", card_type="issue", **IDENTITY
    )
    assert created["card_uid"] != other["card_uid"]
    token, card_id = second["credential"]["token"], SnowflakeID.from_short_code(created["card_uid"])
    with DbSession.use(readonly=False) as db:
        [first_resource] = db.exec(
            SqlBuilder.select.table(AppResourceBinding).where(
                AppResourceBinding.connection_id == SnowflakeID.from_short_code(first["connection"]["uid"])
            )
        ).all()
    first_resource = first_resource.get_uid()
    upload = SimpleNamespace(filename="evidence.txt", file=io.BytesIO(b"evidence"))
    for refused in (
        lambda: replace_app_card_description(token, project.id, card_id, "taken over"),
        lambda: read_app_card(token, project.id, card_id),
        lambda: read_app_card_creation_receipt(
            token,
            project.id,
            SnowflakeID.from_short_code(first_resource),
            "issue-1",
            creation_payload_fingerprint("First issue", "", None, "issue"),
        ),
        lambda: upload_app_card_attachment(
            token, project.id, card_id, "capture:1", sha256(b"evidence").hexdigest(), 8, upload
        ),
    ):
        with pytest.raises(AppGovernanceDenied):
            refused()
    # Each connection still finishes its own card, and only against the revision it read.
    assert (
        replace_app_card_description(
            second["credential"]["token"], project.id, SnowflakeID.from_short_code(other["card_uid"]), "second body"
        )["changed"]
        is True
    )
    with pytest.raises(AppCardDescriptionConflict):
        replace_app_card_description(
            first["credential"]["token"], project.id, card_id, "stale", sha256(b"old").hexdigest()
        )


@pytest.mark.parametrize("board", ["postgresql-test"], indirect=True)
def test_open_submissions_follow_app_policy_and_connection_state(open_board):
    board, *_ = open_board
    project = board[2]
    outsider = add_account("policy-account@example.invalid")
    session = open_app_session(outsider, "example-erp")
    # A disconnected connection is left behind; the next session gets a new one.
    with DbSession.atomic() as db:
        row = db.exec(
            SqlBuilder.select.table(AppConnection).where(
                AppConnection.id == SnowflakeID.from_short_code(session["connection"]["uid"])
            )
        ).first()
        row.state = "disconnected"
        db.update(row)
    with pytest.raises(AppGovernanceDenied):
        create_app_card(
            session["credential"]["token"], project.id, None, "issue-3", "Closed issue", card_type="issue", **IDENTITY
        )
    fresh = open_app_session(outsider, "example-erp")
    assert fresh["connection"]["uid"] != session["connection"]["uid"]

    with DbSession.atomic() as db:
        board[1].is_admin = True
        db.update(board[1])
    with DbSession.use(readonly=False) as db:
        default = current_policy(db)
    disabled = save_policy(board[1], "disabled", default["revision"])
    try:
        with pytest.raises(AppGovernanceDenied):
            open_app_session(outsider, "example-erp")
        with pytest.raises(AppGovernanceDenied):
            create_app_card(
                fresh["credential"]["token"], project.id, None, "issue-3", "Closed issue", card_type="issue", **IDENTITY
            )
    finally:
        save_policy(board[1], default["effective_mode"], disabled["revision"])
    assert [row["uid"] for row in open_app_session(outsider, "example-erp")["boards"]] == [project.get_uid()]


@pytest.mark.parametrize("board", ["postgresql-test"], indirect=True)
async def test_connect_app_tool_needs_no_board_approval(open_board):
    from langboard.mcp_integration.NativeConsent import _scope
    from langboard_shared.domain.services.NativeMcpBoundary import native_mcp_boundary

    board, *_ = open_board
    outsider = add_account("native-account@example.invalid")
    connection = connect_native_client(outsider, "extension-client")
    auth = {"transport": "oauth", "user_or_bot": outsider, "native_connection_id": connection.id}
    # With no board approved, the consent scope of this tool is empty and hides every binding.
    scope = _scope(auth, "connect_app", {})
    assert scope["read"] == scope["write"] == frozenset()
    token = native_mcp_boundary.set(scope)
    try:
        with DbSession.use(readonly=False) as db:
            assert db.exec(SqlBuilder.select.table(BoardAppBinding)).all() == []
    finally:
        native_mcp_boundary.reset(token)

    token = mcp_auth_context.set(auth)
    try:
        wrapped = McpServer._wrap_tool("connect_app", connect_app)
        result = await wrapped(app_key="example-erp")
        assert [row["uid"] for row in result["boards"]] == [board[2].get_uid()]
        assert result["connection"]["state"] == "connected" and result["credential"]["token"].startswith("lbac_")
        with pytest.raises(ValueError):
            await wrapped(app_key="missing-app")
    finally:
        mcp_auth_context.reset(token)
    assert native_mcp_boundary.get() is None
    # The returned credential is the outsider's own connection.
    created = create_app_card(
        result["credential"]["token"], board[2].id, None, "issue-4", "Native issue", card_type="issue", **IDENTITY
    )
    assert created["created"] is True
