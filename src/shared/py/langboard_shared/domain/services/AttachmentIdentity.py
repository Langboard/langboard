"""Shared JSON expressions for exact native file provenance.

Keep PostgreSQL paths literal so generic plans match the existing expression indexes.
"""
from sqlalchemy import cast, func, literal_column
from sqlalchemy.dialects.postgresql import JSONB
from ...core.db.DbEngine import DbEngine


def attachment_identity(model, storage_type, storage_name, filename):
    column = model.column("file")
    dialect = DbEngine.get_main_engine().dialect.name
    if dialect == "postgresql":
        decoded = cast(cast(column, JSONB).op("#>>")(literal_column("ARRAY[]::text[]")), JSONB)

        def value(key):
            return decoded.op("->>")(literal_column(f"'{key}'"))
    elif dialect == "sqlite":

        def value(key):
            return func.json_extract(func.json_extract(column, literal_column("'$'")), literal_column(f"'$.{key}'"))
    elif dialect in {"mysql", "mariadb"}:

        def value(key):
            return func.json_unquote(func.json_extract(func.json_unquote(column), f"$.{key}"))
    else:
        raise ValueError("Unsupported database dialect for file provenance")
    return (value("storage_type") == storage_type, value("storage_name") == storage_name, value("filename") == filename)
