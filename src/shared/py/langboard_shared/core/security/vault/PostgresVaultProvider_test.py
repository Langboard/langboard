from sqlalchemy import create_engine, text
from ....Env import Env
from ...db.DbEngine import DbEngine
from .PostgresVaultProvider import PostgresVaultProvider


def test_postgres_provider_encrypts_and_round_trips(monkeypatch):
    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        connection.execute(
            text(
                "CREATE TABLE key_material (key_id VARCHAR(256) PRIMARY KEY, ciphertext TEXT NOT NULL, ciphertext_sha256 VARCHAR(64) NOT NULL, revision INTEGER NOT NULL, created_at DATETIME, updated_at DATETIME)"
            )
        )
    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(type(Env), "KEY_PROVIDER_POSTGRES_ENCRYPTION_KEY", property(lambda _: "test-master-key"))
    monkeypatch.setattr(
        type(Env),
        "KEY_PROVIDER_POSTGRES_ENCRYPTION_KEYS",
        property(lambda self: (self.KEY_PROVIDER_POSTGRES_ENCRYPTION_KEY,)),
    )

    provider = PostgresVaultProvider()
    assert provider.store_secret("credential", "secret-value") == "credential"
    assert provider.get_key("credential") == "secret-value"
    with engine.connect() as connection:
        ciphertext = connection.execute(
            text("SELECT ciphertext FROM key_material WHERE key_id = 'credential'")
        ).scalar_one()
    assert ciphertext != "secret-value"
    assert provider.get_key("credential") == "secret-value"
    provider.delete_key("credential")


def test_key_provider_default_remains_openbao_local_and_postgres_selects_provider(monkeypatch):
    from ..KeyVault import KeyVault

    monkeypatch.delenv("KEY_PROVIDER_TYPE", raising=False)
    monkeypatch.setattr(Env, "_Env__envs", {})
    assert Env.KEY_PROVIDER_TYPE == "openbao-local"

    monkeypatch.setattr(type(Env), "KEY_PROVIDER_TYPE", property(lambda _: "postgres"))
    monkeypatch.setattr(
        type(Env),
        "KEY_PROVIDER_POSTGRES_ENCRYPTION_KEYS",
        property(lambda _: ("test-master-key",)),
    )
    vault = type(KeyVault)()
    assert isinstance(vault.provider, PostgresVaultProvider)
