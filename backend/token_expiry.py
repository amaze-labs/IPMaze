"""When an API token stops working (#741), a person's or a workspace's."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from api_errors import api_error


def _now() -> datetime:
    return datetime.now(timezone.utc)


def is_expired(token) -> bool:
    """Of either kind. The moment itself is already too late."""
    return token.expires_at is not None and token.expires_at <= _now()


def refuse_change_if_expired(token) -> None:
    """An expired token can only be deleted: one that could be given more time
    would come back to life wherever it was left."""
    if is_expired(token):
        raise api_error("token_expired_no_change")


def expiry_change(new: Optional[datetime], old: Optional[datetime]) -> dict:
    """The audit's metadata of a moved expiry; null = never."""
    return {
        "expires_at": new and new.isoformat(),
        "previous_expires_at": old and old.isoformat(),
    }
