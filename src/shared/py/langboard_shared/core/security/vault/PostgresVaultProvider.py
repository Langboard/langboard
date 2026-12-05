from secrets import token_urlsafe

from sqlalchemy import column, delete, select, table
from sqlalchemy.dialects.postgresql import insert

from ....Env import Env
from ...db.DbEngine import DbEngine
from ...utils.Encryptor import Encryptor
from .VaultProvider import VaultProvider


class PostgresVaultProvider(VaultProvider):
    """Durable PostgreSQL-backed key provider.

    The database stores only ciphertext. The existing deployment secret
    ``KEY_PROVIDER_POSTGRES_ENCRYPTION_KEY`` supplies the encryption key.
    The JWT secret remains a backwards-compatible fallback for existing
    installations that have not provisioned the dedicated key yet.
    """

    _table = table("langboard_vault_secret", column("key_id"), column("encrypted_material"))

    def name(self) -> str:
        return "postgres"

    def create_key(self, key_id: str) -> str:
        material = token_urlsafe(32)
        self.store_secret(key_id, material)
        return material

    def store_secret(self, key_id: str, key_material: str) -> str:
        if not key_id or not key_material:
            raise ValueError("PostgreSQL vault identifiers and material must be nonempty")
        encrypted = Encryptor.encrypt(key_material, self._encryption_key())
        engine = DbEngine.get_main_engine()
        with engine.begin() as connection:
            connection.execute(
                insert(self._table)
                .values(key_id=key_id, encrypted_material=encrypted)
                .on_conflict_do_update(index_elements=[self._table.c.key_id], set_={"encrypted_material": encrypted})
            )
        return key_id

    def get_key(self, key_id: str) -> str:
        engine = DbEngine.get_main_engine()
        with engine.connect() as connection:
            encrypted = connection.execute(
                select(self._table.c.encrypted_material).where(self._table.c.key_id == key_id)
            ).scalar_one_or_none()
        if not encrypted:
            raise KeyError(f"API key '{key_id}' not found in PostgreSQL vault")
        material = Encryptor.decrypt(encrypted, self._encryption_key())
        if not material:
            raise RuntimeError(f"API key '{key_id}' could not be decrypted")
        return material

    def delete_key(self, key_id: str):
        engine = DbEngine.get_main_engine()
        with engine.begin() as connection:
            connection.execute(delete(self._table).where(self._table.c.key_id == key_id))

    def health_check(self) -> bool:
        try:
            engine = DbEngine.get_main_engine()
            with engine.connect() as connection:
                connection.execute(select(self._table.c.key_id).limit(0))
            return True
        except Exception:
            return False

    @staticmethod
    def _encryption_key() -> str:
        key = Env.KEY_PROVIDER_POSTGRES_ENCRYPTION_KEY or Env.JWT_SECRET_KEY
        if not key or key == f"{Env.PROJECT_NAME}_secret_key":
            raise ValueError("PostgreSQL vault requires KEY_PROVIDER_POSTGRES_ENCRYPTION_KEY")
        return key
