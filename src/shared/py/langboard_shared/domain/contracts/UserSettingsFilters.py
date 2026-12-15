"""Filters common to user directory counts and pages."""

from datetime import datetime
from typing import TypedDict


class UserSettingsFilters(TypedDict, total=False):
    column_filters: dict[str, str] | None
    identity_provider: str
    admin_role: str
    exclude_user_uid: str | None
    group_uid: str | None
    project_uid: str | None
    last_signed_in_from: datetime | None
    last_signed_in_before: datetime | None
    last_business_activity_from: datetime | None
    last_business_activity_before: datetime | None
