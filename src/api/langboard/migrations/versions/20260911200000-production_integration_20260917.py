"""merge production integration migration heads

Revision ID: production_integration_20260917
Revises: a3d9f6c27b41, b82e65d4f013, 6d4f2e8a9c10
Create Date: 2026-09-17 02:00:00.000000

"""

from collections.abc import Sequence


revision: str = "production_integration_20260917"
down_revision: tuple[str, ...] = (
    "a3d9f6c27b41",
    "b82e65d4f013",
    "6d4f2e8a9c10",
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Converge independently reviewed production migrations onto one head."""


def downgrade() -> None:
    """Return to the independent production branch heads."""
