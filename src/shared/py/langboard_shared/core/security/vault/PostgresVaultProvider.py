from secrets import token_urlsafe

from sqlalchemy import delete, insert, select

from ....Env import Env
from ...db.DbEngine import DbEngine
from ...utils.Encryptor import Encryptor
from .VaultProvider import VaultProvider


class PostgresVaultProvider(VaultProvider):
    """Durable PostgreSQL-backed key provider.

    The database stores only ciphertext. The existing deployment secret
    ``JWT_SECRET_KEY`` supplies the encryption key, matching the native
    encrypted-token boundary used elsewhere in Langboard.
    """

    table_name = "langboard_vault_secret"

    def name(self) -> str:
        return "postgres"

    def create_key(self, key_id: str) -> str:
        material = token_urlsafe(32)
        self.store_secret(key_id, material)
        return material

    def store_secret(self, key_id: str, key_material: str) -> str:
        if not key_id or not key_material:
            raise ValueError("PostgreSQL vault identifiers and material must be nonempty")
        encrypted = Encryptor.encrypt(key_material, Env.JWT_SECRET_KEY)
        engine = DbEngine.get_main_engine()
        with engine.begin() as connection:
            connection.execute(
                insert(self._table()).values(key_id=key_id, encrypted_material=encrypted)
            )
        return key_id

    def get_key(self, key_id: str) -> str:
        engine = DbEngine.get_main_engine()
        with engine.connect() as connection:
            encrypted = connection.execute(
                select(self._table().c.encrypted_material).where(self._table().c.key_id == key_id)
            ).scalar_one_or_none()
        if not encrypted:
            raise KeyError(f"API key '{key_id}' not found in PostgreSQL vault")
        material = Encryptor.decrypt(encrypted, Env.JWT_SECRET_KEY)
        if not material:
            raise RuntimeError(f"API key '{key_id}' could not be decrypted")
        return material

    def delete_key(self, key_id: str):
        engine = DbEngine.get_main_engine()
        with engine.begin() as connection:
            connection.execute(delete(self._table()).where(self._table().c.key_id == key_id))

    def health_check(self) -> bool:
        try:
            engine = DbEngine.get_main_engine()
            with engine.connect() as connection:
                connection.execute(select(1))
            return True
        except Exception:
            return False

    @classmethod
    def _table(cls):
        from sqlalchemy import MetaData, Table

        return Table(cls.table_name, MetaData(), autoload_with=DbEngine.get_main_engine())
