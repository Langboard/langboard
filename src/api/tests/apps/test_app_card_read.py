# ruff: noqa: F811
"""Current scoped content reads retain native revision and bounded pagination."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from langboard.routes.settings import AppCardReadApi  # noqa: F401
from langboard_shared.core.db import DbSession, EditorContentModel
from langboard_shared.core.routing import AppRouter
from langboard_shared.domain.services.AppCardDescription import description_revision
from test_app_execution_grant import grant_scope


@pytest.mark.parametrize('board', ['sqlite-http', 'postgresql-test'], indirect=True)
def test_card_read_native_revision_paging_and_current_authority(board):
    connection, definition, binding, _, card, token = grant_scope(board)
    with DbSession.atomic() as db:
        definition.declaration = {**definition.declaration, 'capabilities': [*definition.declaration['capabilities'], 'cards.read']}
        binding.granted_capabilities = [*binding.granted_capabilities, 'cards.read']
        card.description = EditorContentModel(content='abcdefghij')
        card.last_change_seq = 47
        db.update(definition)
        db.update(binding)
        db.update(card)
    app = FastAPI()
    app.include_router(AppRouter.api)
    path = f'/apps/v1/boards/{board[2].get_uid()}/cards/{card.get_uid()}'
    headers = {'Authorization': f'Bearer {token}'}
    with TestClient(app) as client:
        assert client.get(path).status_code == 401
        assert client.get(path, headers={'Authorization': 'Bearer invalid'}).status_code == 401
        first = client.get(path, headers=headers, params={'offset': 0, 'limit': 4})
        assert first.status_code == 200, first.text
        value = first.json()
        assert value['card_revision'] == 47 and value['execution_generation'] == 3
        assert value['description'] == {'content': 'abcd', 'format': 'markdown', 'total_chars': 10, 'next_offset': 4,
                                        'revision': description_revision('abcdefghij')}
        assert first.headers['cache-control'] == 'no-store'
        assert client.get(path, headers=headers, params={'offset': 4, 'limit': 6}).json()['description']['content'] == 'efghij'
        assert client.get(path, headers=headers, params={'offset': 100, 'limit': 4}).json()['description']['next_offset'] is None
        for capability in ('cards.read', 'resources.read'):
            with DbSession.atomic() as db:
                saved = list(binding.granted_capabilities)
                binding.granted_capabilities = [x for x in saved if x != capability]
                db.update(binding)
            assert client.get(path, headers=headers).status_code == 403
            with DbSession.atomic() as db:
                binding.granted_capabilities = saved
                db.update(binding)
        with DbSession.atomic() as db:
            connection.state = 'disconnected'
            db.update(connection)
        assert client.get(path, headers=headers).status_code in (401, 403)


@pytest.mark.parametrize('board', ['sqlite-http', 'postgresql-test'], indirect=True)
def test_board_cards_list_and_comment_enforce_consent_and_isolation(board):
    from langboard_shared.core.db import BaseDbModel
    from langboard_shared.core.db.DbEngine import DbEngine
    from langboard_shared.helpers import ensure_models_imported

    connection, definition, binding, _, card, token = grant_scope(board)
    ensure_models_imported()
    BaseDbModel.metadata.create_all(DbEngine.get_main_engine(), checkfirst=True)
    with DbSession.atomic() as db:
        definition.declaration = {
            **definition.declaration,
            'capabilities': [*definition.declaration['capabilities'], 'cards.read', 'cards.create'],
        }
        binding.granted_capabilities = [*binding.granted_capabilities, 'cards.read', 'cards.create']
        card.title = 'Kakao linked issue'
        db.update(definition)
        db.update(binding)
        db.update(card)

    app = FastAPI()
    app.include_router(AppRouter.api)
    board_uid = board[2].get_uid()
    list_path = f'/apps/v1/boards/{board_uid}/cards'
    comment_path = f'/apps/v1/boards/{board_uid}/cards/{card.get_uid()}/comments'
    headers = {'Authorization': f'Bearer {token}'}

    with TestClient(app) as client:
        assert client.get(list_path).status_code == 401
        assert client.post(comment_path, json={'body': 'hi'}).status_code == 401

        listed = client.get(list_path, headers=headers, params={'status': 'open', 'limit': 10})
        assert listed.status_code == 200, listed.text
        assert listed.headers['cache-control'] == 'no-store'
        body = listed.json()
        assert body['board_uid'] == board_uid
        assert any(row['uid'] == card.get_uid() and row['title'] == 'Kakao linked issue' for row in body['cards'])
        assert len(body['columns']) >= 1

        # Cross-board access with an unbound board UID must fail closed (403)
        assert client.get('/apps/v1/boards/ZZZZZZZZZZZ/cards', headers=headers).status_code == 403

        # Revoking cards.read must immediately deny board list (403)
        with DbSession.atomic() as db:
            saved = list(binding.granted_capabilities)
            binding.granted_capabilities = [x for x in saved if x != 'cards.read']
            db.update(binding)
        assert client.get(list_path, headers=headers).status_code == 403
        with DbSession.atomic() as db:
            binding.granted_capabilities = saved
            db.update(binding)

        # App-scoped card comment succeeds with 201 and enforces cards.create consent
        created = client.post(comment_path, headers=headers, json={'body': 'Follow-up from Kakao'})
        assert created.status_code == 201, created.text
        assert created.json()['comment']['content'] == 'Follow-up from Kakao'

        with DbSession.atomic() as db:
            binding.granted_capabilities = [x for x in saved if x != 'cards.create']
            db.update(binding)
        assert client.post(comment_path, headers=headers, json={'body': 'Blocked'}).status_code == 403
