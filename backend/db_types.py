"""SQLAlchemy type decorators for IPMaze."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy.types import DateTime, TypeDecorator


class UtcDateTime(TypeDecorator):
    """Datetime column that always round-trips through UTC.

    SQLite doesn't support timezone-aware datetimes natively; SQLAlchemy's
    default `DateTime()` therefore stores tz-aware values as naive and
    returns them naive on read, breaking JSON serialization (the browser
    treats a tz-less ISO string as local time).

    On write: convert to UTC and strip tzinfo so the underlying column
    type (NAIVE DateTime) accepts it.
    On read: stamp tzinfo=UTC so Pydantic and clients see explicit UTC.

    Storage layout in SQLite is unchanged (still naive ISO strings), so
    no migration is needed when switching existing columns to this type.
    """
    impl = DateTime
    cache_ok = True

    def process_bind_param(
        self, value: Optional[datetime], dialect: Any
    ) -> Optional[datetime]:
        if value is None:
            return None
        if value.tzinfo is None:
            # Caller already supplied a naive datetime; we trust it's UTC.
            return value
        return value.astimezone(timezone.utc).replace(tzinfo=None)

    def process_result_value(
        self, value: Optional[datetime], dialect: Any
    ) -> Optional[datetime]:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)
