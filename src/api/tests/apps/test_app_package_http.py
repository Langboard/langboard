# ruff: noqa: F811
"""Authenticated ZIP install, revision guard and disabled asset readback."""
import httpx
import langboard.routes.settings.AppPackageSettingsApi  # noqa: F401
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from langboard.middlewares.ApiAuthMiddleware import ApiAuthMiddleware
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.routing import AppRouter
from langboard_shared.core.security import AuthSecurity
from langboard_shared.Env import Env
from test_app_package import DECLARATION, bundle


@pytest.fixture(autouse=True)
def isolated_package_auth_cache(monkeypatch, tmp_path):
    monkeypatch.setattr(type(Env), "CACHE_DIR", property(lambda _: tmp_path / "cache"))


@pytest.mark.parametrize("board", ["sqlite-http", "postgresql-test"], indirect=True)
def test_official_install_malformed_release_returns_bad_request_without_registration(board, monkeypatch):
    from langboard.apps.OfficialAppPackages import download_official_package
    from langboard.routes.settings import AppPackageSettingsApi
    from langboard_shared.domain.services.AppRegistry import list_definitions
    monkeypatch.setattr(DbEngine, "get_readonly_engine", DbEngine.get_main_engine)
    actor = board[1]
    with DbSession.use(readonly=False) as db:
        actor.is_admin = True
        db.update(actor)
    app = FastAPI()
    app.include_router(AppRouter.api)
    app.add_middleware(ApiAuthMiddleware, routes=AppRouter.api.routes)
    access, refresh = AuthSecurity.authenticate(actor.id)
    with TestClient(app) as client:
        client.cookies.set(Env.REFRESH_TOKEN_NAME, refresh)
        for payload in (b"not JSON", b"null", b'{"tag_name":"v1.0.0","assets":null}',
            b'{"tag_name":"v1.0.0","assets":[{"name":"langboard-app-github.zip","state":"uploaded"}]}'):
            def download(key, tag):
                with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, content=payload))) as upstream:
                    return download_official_package(key, tag, client=upstream)
            monkeypatch.setattr(AppPackageSettingsApi, "download_official_package", download)
            response = client.post("/settings/apps/packages/official/github-panel/install", json={},
                headers={"Authorization": f"Bearer {access}"})
            assert response.status_code == 400, response.text
            assert list_definitions(actor) == []


@pytest.mark.parametrize("board", ["sqlite-http", "postgresql-test"], indirect=True)
def test_install_revision_update_disable_and_revocation(board, monkeypatch, tmp_path):
    from langboard_shared.publishers import AppSettingPublisher
    monkeypatch.setattr(AppSettingPublisher, "apps_changed", lambda: None)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", DbEngine.get_main_engine)
    monkeypatch.setattr(type(Env), "API_URL", property(lambda _: "https://api.example.invalid"))
    monkeypatch.setattr(type(Env), "PUBLIC_UI_URL", property(lambda _: "https://host.example.invalid"))
    monkeypatch.setattr(type(Env), "LOCAL_STORAGE_DIR", property(lambda _: tmp_path / "files"))
    monkeypatch.setattr(type(Env), "CACHE_DIR", property(lambda _: tmp_path / "cache"))
    actor = board[1]
    with DbSession.use(readonly=False) as db:
        actor.is_admin = True
        db.update(actor)
    app = FastAPI()
    app.include_router(AppRouter.api)
    app.add_middleware(ApiAuthMiddleware, routes=AppRouter.api.routes)
    access, refresh = AuthSecurity.authenticate(actor.id)
    headers = {"Authorization": f"Bearer {access}"}
    with TestClient(app) as client:
        client.cookies.set(Env.REFRESH_TOKEN_NAME, refresh)
        response = client.post("/settings/apps/packages/upload", files={"file": ("app.zip", bundle(), "application/zip")}, headers=headers)
        assert response.status_code == 200, response.text
        installed = response.json()["app"]
        assert installed["installation"]["kind"] == "manual"
        assert "storage" not in installed["installation"]
        assert installed["is_enabled"]
        path = installed["declaration"]["panel"]["url"].removeprefix("https://api.example.invalid")
        asset = client.get(path)
        assert asset.status_code == 200
        assert "sandbox allow-scripts" in asset.headers["Content-Security-Policy"]
        host_module = client.get(path.replace("index.html", "host.mjs"))
        assert host_module.status_code == 200
        assert host_module.text == 'export const hostOrigin = "https://host.example.invalid";'
        assert "placeholder.invalid" not in host_module.text
        catalog = client.get("/settings/apps/packages", headers=headers).json()
        assert catalog["installed"][0]["revision"] == installed["revision"]
        changed = bundle(declaration={**DECLARATION, "version": "1.1.0"})
        missing_revision = client.post("/settings/apps/packages/upload", files={"file": ("app.zip", changed)}, headers=headers)
        assert missing_revision.status_code == 409
        update = client.post("/settings/apps/packages/upload", files={"file": ("app.zip", changed)}, data={"expected_revision": installed["revision"]}, headers=headers)
        assert update.status_code == 200, update.text
        updated = update.json()["app"]
        assert updated["revision"] != installed["revision"]
        assert client.get(path).status_code == 404
        disabled = client.post("/settings/apps/registry/github-panel/disable", json={"expected_revision": updated["revision"]}, headers=headers)
        assert disabled.status_code == 200, disabled.text
        new_path = updated["declaration"]["panel"]["url"].removeprefix("https://api.example.invalid")
        assert client.get(new_path).status_code == 404
        with DbSession.use(readonly=False) as db:
            actor.is_admin = False
            db.update(actor)
        denied = client.post("/settings/apps/packages/upload", files={"file": ("app.zip", changed)}, headers=headers)
        assert denied.status_code == 403


@pytest.mark.parametrize("board", ["sqlite-http", "postgresql-test"], indirect=True)
def test_package_update_keeps_board_grants_until_the_publisher_changes(board, monkeypatch, tmp_path):
    from langboard_shared.domain.models import AppConnection, BoardAppBinding
    from langboard_shared.publishers import AppSettingPublisher

    monkeypatch.setattr(AppSettingPublisher, "apps_changed", lambda: None)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", DbEngine.get_main_engine)
    monkeypatch.setattr(type(Env), "API_URL", property(lambda _: "https://api.example.invalid"))
    monkeypatch.setattr(type(Env), "PUBLIC_UI_URL", property(lambda _: "https://host.example.invalid"))
    monkeypatch.setattr(type(Env), "LOCAL_STORAGE_DIR", property(lambda _: tmp_path / "files"))
    actor = board[1]
    with DbSession.use(readonly=False) as db:
        actor.is_admin = True
        db.update(actor)
    app = FastAPI()
    app.include_router(AppRouter.api)
    app.add_middleware(ApiAuthMiddleware, routes=AppRouter.api.routes)
    access, refresh = AuthSecurity.authenticate(actor.id)
    headers = {"Authorization": f"Bearer {access}"}

    def upload(declaration, revision):
        data = {} if revision is None else {"expected_revision": revision}
        response = client.post("/settings/apps/packages/upload", files={"file": ("app.zip", bundle(declaration=declaration))}, data=data, headers=headers)
        assert response.status_code == 200, response.text
        return response.json()["app"]

    with TestClient(app) as client:
        client.cookies.set(Env.REFRESH_TOKEN_NAME, refresh)
        installed = upload(DECLARATION, None)
        with DbSession.use(readonly=False) as db:
            binding = BoardAppBinding(project_id=board[2].id, app_key="github-panel", state="enabled", granted_capabilities=["panels.render"])
            connection = AppConnection(app_key="github-panel", owner_id=actor.id, state="connected")
            db.insert(binding)
            db.insert(connection)
            binding_id, connection_id = binding.id, connection.id
        updated = upload({**DECLARATION, "version": "1.1.0"}, installed["revision"])
        # The new archive is served from its own content address.
        assert updated["declaration"]["panel"]["url"] != installed["declaration"]["panel"]["url"]
        with DbSession.use(readonly=False) as db:
            current = db.exec(SqlBuilder.select.table(BoardAppBinding).where(BoardAppBinding.id == binding_id)).first()
            assert current.state == "enabled" and current.granted_capabilities == ["panels.render"]
            assert db.exec(SqlBuilder.select.table(AppConnection).where(AppConnection.id == connection_id)).first().state == "connected"
        republished = upload({**DECLARATION, "version": "1.2.0", "publisher": "New Publisher"}, updated["revision"])
        assert republished["declaration"]["version"] == "1.2.0"
        with DbSession.use(readonly=False) as db:
            current = db.exec(SqlBuilder.select.table(BoardAppBinding).where(BoardAppBinding.id == binding_id)).first()
            assert current.state == "needs_attention" and current.granted_capabilities == []
            assert db.exec(SqlBuilder.select.table(AppConnection).where(AppConnection.id == connection_id)).first().state == "revoked"


@pytest.mark.parametrize("board", ["sqlite-http", "postgresql-test"], indirect=True)
def test_headless_install_update_disable_has_no_panel_or_implicit_board_grants(board, monkeypatch, tmp_path):
    from langboard_shared.domain.models import AppConnection, AppResourceBinding, BoardAppBinding
    from langboard_shared.publishers import AppSettingPublisher
    from sqlalchemy import select
    from test_app_package import HEADLESS_DECLARATION, headless_bundle

    monkeypatch.setattr(AppSettingPublisher, "apps_changed", lambda: None)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", DbEngine.get_main_engine)
    # Headless apps do not need or rewrite a panel origin.
    monkeypatch.setattr(type(Env), "API_URL", property(lambda _: "http://localhost"))
    monkeypatch.setattr(type(Env), "PUBLIC_UI_URL", property(lambda _: "http://localhost"))
    monkeypatch.setattr(type(Env), "LOCAL_STORAGE_DIR", property(lambda _: tmp_path / "files"))
    actor = board[1]
    with DbSession.use(readonly=False) as db:
        actor.is_admin = True
        db.update(actor)
    app = FastAPI()
    app.include_router(AppRouter.api)
    app.add_middleware(ApiAuthMiddleware, routes=AppRouter.api.routes)
    access, refresh = AuthSecurity.authenticate(actor.id)
    headers = {"Authorization": f"Bearer {access}"}
    with TestClient(app) as client:
        client.cookies.set(Env.REFRESH_TOKEN_NAME, refresh)
        response = client.post("/settings/apps/packages/upload", files={"file": ("app.zip", headless_bundle())}, headers=headers)
        assert response.status_code == 200, response.text
        installed = response.json()["app"]
        assert installed["declaration"] == HEADLESS_DECLARATION
        assert installed["installation"]["panel_entry"] is None
        assert "storage" not in installed["installation"]
        with DbSession.use(readonly=False) as db:
            for model in (AppConnection, AppResourceBinding, BoardAppBinding):
                assert db.exec(select(model)).all() == []
        path = "/apps/packages/issue-import/" + installed["installation"]["sha256"] + "/panel/index.html"
        assert client.get(path).status_code == 404
        changed = headless_bundle(declaration={**HEADLESS_DECLARATION, "version": "1.1.0"})
        assert client.post("/settings/apps/packages/upload", files={"file": ("app.zip", changed)}, headers=headers).status_code == 409
        updated = client.post("/settings/apps/packages/upload", files={"file": ("app.zip", changed)},
                              data={"expected_revision": installed["revision"]}, headers=headers)
        assert updated.status_code == 200, updated.text
        assert updated.json()["app"]["declaration"]["version"] == "1.1.0"
        disabled = client.post("/settings/apps/registry/issue-import/disable",
                               json={"expected_revision": updated.json()["app"]["revision"]}, headers=headers)
        assert disabled.status_code == 200, disabled.text
        assert not disabled.json()["app"]["is_enabled"]
        with DbSession.use(readonly=False) as db:
            actor.is_admin = False
            db.update(actor)
        assert client.post("/settings/apps/packages/upload", files={"file": ("app.zip", changed)}, headers=headers).status_code == 403
