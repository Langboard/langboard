import hashlib
import json
import secrets
from base64 import urlsafe_b64encode

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from sqlalchemy import text

from ....Env import Env
from ...db.DbEngine import DbEngine
from .VaultProvider import VaultProvider


class PostgresVaultProvider(VaultProvider):
    """Store encrypted key material in the application's primary database."""

    def __init__(self):
        keys = Env.KEY_PROVIDER_POSTGRES_ENCRYPTION_KEYS
        if not 1 <= len(keys) <= 3:
            raise ValueError("One current Postgres key and at most two retained keys are required")
        self._cipher = MultiFernet([Fernet(self._fernet_key(key)) for key in keys])

    def name(self) -> str:
        return "postgres"

    def create_key(self, key_id: str) -> str:
        material = secrets.token_urlsafe(32)
        self.store_secret(key_id, material)
        return material

    def store_secret(self, secret_id: str, value: str) -> str:
        ciphertext = self._seal(secret_id, value)
        fingerprint = hashlib.sha256(ciphertext.encode()).hexdigest()
        with DbEngine.get_main_engine().begin() as connection:
            connection.execute(
                text("""
                    INSERT INTO key_material (key_id, ciphertext, ciphertext_sha256, revision)
                    VALUES (:key_id, :ciphertext, :fingerprint, 0)
                    ON CONFLICT (key_id) DO UPDATE SET
                        ciphertext = EXCLUDED.ciphertext,
                        ciphertext_sha256 = EXCLUDED.ciphertext_sha256,
                        revision = key_material.revision + 1,
                        updated_at = CURRENT_TIMESTAMP
                """),
                {"key_id": secret_id, "ciphertext": ciphertext, "fingerprint": fingerprint},
            )
        return secret_id

    def get_key(self, key_id: str) -> str:
        with DbEngine.get_main_engine().connect() as connection:
            row = connection.execute(
                text("SELECT ciphertext, ciphertext_sha256 FROM key_material WHERE key_id = :key_id"),
                {"key_id": key_id},
            ).one_or_none()
        if row is None:
            raise KeyError(f"API key '{key_id}' not found in Postgres")
        if hashlib.sha256(row.ciphertext.encode()).hexdigest() != row.ciphertext_sha256:
            raise RuntimeError("Stored Postgres key material fingerprint mismatch")
        return self._open(key_id, row.ciphertext)

    def delete_key(self, key_id: str):
        with DbEngine.get_main_engine().begin() as connection:
            connection.execute(text("DELETE FROM key_material WHERE key_id = :key_id"), {"key_id": key_id})

    def health_check(self) -> bool:
        try:
            with DbEngine.get_main_engine().connect() as connection:
                connection.execute(text("SELECT 1"))
            return True
        except Exception:
            return False

    def _seal(self, key_id: str, value: str) -> str:
        payload = json.dumps({"key_id": key_id, "value": value}, sort_keys=True, separators=(",", ":"))
        return self._cipher.encrypt(payload.encode()).decode()

    def _open(self, key_id: str, ciphertext: str) -> str:
        try:
            payload = json.loads(self._cipher.decrypt(ciphertext.encode()))
            if payload.get("key_id") != key_id or not isinstance(payload.get("value"), str) or not payload["value"]:
                raise ValueError
            return payload["value"]
        except (InvalidToken, ValueError, TypeError, json.JSONDecodeError, KeyError):
            raise RuntimeError("Stored Postgres key material could not be decrypted") from None

    @staticmethod
    def _fernet_key(raw: str) -> bytes:
        try:
            Fernet(raw.encode())
            return raw.encode()
        except ValueError:
            return urlsafe_b64encode(hashlib.sha256(raw.encode()).digest())
