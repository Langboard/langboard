from sqlalchemy import create_engine, text

from ....Env import Env
from ...db.DbEngine import DbEngine
from .PostgresVaultProvider import PostgresVaultProvider


def test_postgres_provider_encrypts_and_round_trips(monkeypatch):
    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE key_material (key_id VARCHAR(256) PRIMARY KEY, ciphertext TEXT NOT NULL, ciphertext_sha256 VARCHAR(64) NOT NULL, revision INTEGER NOT NULL, created_at DATETIME, updated_at DATETIME)"))
    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(Env, "KEY_PROVIDER_POSTGRES_ENCRYPTION_KEY", "test-master-key", raising=False)

    provider = PostgresVaultProvider()
    assert provider.store_secret("credential", "secret-value") == "credential"
    assert provider.get_key("credential") == "secret-value"
    with engine.connect() as connection:
        ciphertext = connection.execute(text("SELECT ciphertext FROM key_material WHERE key_id = 'credential'")).scalar_one()
    assert ciphertext != "secret-value"
    assert provider.get_key("credential") == "secret-value"
    provider.delete_key("credential")
