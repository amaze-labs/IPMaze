"""SQLAlchemy type decorators and query helpers for IPMaze."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any, Iterable, Optional
from uuid import UUID

from sqlalchemy import Integer, String, any_, bindparam, false, func, inspect, select, type_coerce
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from sqlalchemy.sql.functions import FunctionElement
from sqlalchemy.types import DateTime, TypeDecorator, Uuid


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


def ids_in(session: Session, column: Any, ids: Iterable[UUID]) -> Any:
    """Match `column` against `ids` using a single bind parameter.

    `column.in_(ids)` sends one parameter per id, which hits PostgreSQL's
    65,535-parameter limit and SQLite's 32,766-parameter limit on large
    workspaces (#750). Sends an array on PostgreSQL (`= ANY(...)`) and a JSON
    list on SQLite (`IN (SELECT value FROM json_each(...))`).
    """
    values = list(dict.fromkeys(ids))
    if not values:
        return false()
    if session.get_bind().dialect.name == "postgresql":
        listed = bindparam(None, value=values, type_=ARRAY(Uuid()), unique=True)
        return column == any_(listed)
    # SQLite stores UUIDs as 32-character lowercase hex strings.
    listed = bindparam(None, value=json.dumps([v.hex for v in values]), type_=String(), unique=True)
    return type_coerce(column, String).in_(select(func.json_each(listed).table_valued("value").c.value))


@lru_cache(maxsize=None)
def _columns(model: type) -> tuple[Any, ...]:
    return tuple(getattr(model, c.key) for c in inspect(model).column_attrs)


def select_rows(model: type) -> Any:
    """`select(model)` for a list that is only read (#753): the same SQL, so the
    same rows in the same order, as plain rows with the model's attributes. The
    session keeps no object for each of them, which is most of what a long list
    costs. Still an ORM statement: the filter on sites reaches it (#742)."""
    return select(*_columns(model))


class folded(FunctionElement):
    """`folded(text)`: in small letters, accented ones included, as Python's
    and JavaScript's lower-case do; compared and sorted by code point (#752).

    SQLite's own `lower()` knows A-Z only, so the engine registers Python's
    (`dependencies.py`). PostgreSQL's follows the collation, which a database
    made with `C` doesn't have: ICU's is named, in every usual build.
    """
    type = String()
    inherit_cache = True


@compiles(folded)
def _folded_sqlite(element, compiler, **kw):
    return f"ipmaze_lower({compiler.process(element.clauses, **kw)})"


@compiles(folded, "postgresql")
def _folded_postgresql(element, compiler, **kw):
    return f"""(lower({compiler.process(element.clauses, **kw)} COLLATE "und-x-icu") COLLATE "C")"""


class position_of(FunctionElement):
    """`position_of(text, part)`: where `part` starts in `text`, from 1; 0 =
    nowhere. No character of `part` is special, unlike in a LIKE."""
    type = Integer()
    inherit_cache = True


@compiles(position_of)
def _position_of_sqlite(element, compiler, **kw):
    return f"instr({compiler.process(element.clauses, **kw)})"


@compiles(position_of, "postgresql")
def _position_of_postgresql(element, compiler, **kw):
    return f"strpos({compiler.process(element.clauses, **kw)})"
