"""The ids an access kept to some sites is worked out from (#742), read only
where the question asked needs them.

`site_reach.py` asks for one row by its key, or for the rows that point at a
record; what isn't here yet is read from the database. A question runs again
once what it missed is there, so its rules are never answered on a guess, and
what many questions miss is read together: one round trip, whatever the tables.

It goes by the connection, past the filter of `site_access.py`: it is what
that filter is made of.
"""

from __future__ import annotations

import json
from collections import defaultdict, namedtuple
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Callable, Iterable, Optional, TypeVar
from uuid import UUID

from sqlalchemy import Connection, Table

T = TypeVar("T")
Ask = tuple[type, str]  # (table, column): the rows with these values there


@dataclass(frozen=True)
class Shape:
    """What is read of a table: its key, its references to other data, and
    `text`, one plain column."""
    table: Table
    keys: tuple[str, ...]
    ids: tuple[str, ...]
    text: Optional[str]
    # Without a `tenant_id`: the column and the table that say whose a row is.
    owner: Optional[tuple[str, Table]]
    row: type

    @classmethod
    def of(cls, table: Table, ids: Iterable[str], text: Optional[str], owner: Optional[tuple[str, Table]]) -> "Shape":
        ids = tuple(ids)
        keys = tuple(c.name for c in table.primary_key.columns)
        return cls(table, keys, ids, text, owner, namedtuple(f"{table.name}_row", ids + ((text,) if text else ())))

    def key(self, row: Any) -> Any:
        return row[0] if len(self.keys) == 1 else tuple(getattr(row, k) for k in self.keys)


class NotRead(Exception):
    """A question met something that isn't here yet."""


class Rows:
    """The rows of one workspace, each as it was the first time it was read.
    `shapes` says what there is; `with_it` what is worth reading in the same
    trip, by the same values: it costs or saves time, and changes no answer."""

    def __init__(
        self, connection: Callable[[], Connection], tenant_id: UUID, shapes: dict[type, Shape],
        with_it: dict[Ask, tuple[Ask, ...]],
    ):
        self._connection, self._tenant_id = connection, tenant_id
        self._shapes, self._with_it = shapes, with_it
        self._rows: dict[type, dict[Any, Any]] = {model: {} for model in shapes}
        # What was asked, a value at a time; none found is an empty list.
        self._found: dict[Ask, dict[UUID, list]] = defaultdict(dict)
        self._missing: dict[Ask, set[UUID]] = defaultdict(set)
        self._whose: dict[UUID, type] = {}  # the table of each id read
        self._any: dict[type, bool] = {}  # whether the workspace has a row there
        self._unsure: set[type] = set()
        self._asking = False
        self.trips = self.read = 0

    # ---- what a question calls ----

    def get(self, model: type, key: Any) -> Optional[Any]:
        """The row with this key, None when the workspace has none."""
        row = self._rows[model].get(key)
        if row is None and key is not None:
            keys = self._shapes[model].keys
            self.by(model, keys[0], key if len(keys) == 1 else key[0])
            row = self._rows[model].get(key)
        return row

    def by(self, model: type, column: str, value: Optional[UUID]) -> list:
        """The rows of `model` with this value."""
        if value is None:
            return []
        found = self._found[model, column].get(value)
        if found is None:
            if not self._asking:
                raise RuntimeError("a row asked for outside `answers`")
            self._missing[model, column].add(value)
            raise NotRead
        return found

    def has(self, model: type) -> bool:
        """Whether the workspace has any row of this table."""
        found = self._any.get(model)
        if found is None:
            self._unsure.add(model)
            raise NotRead
        return found

    def table_of(self, key: UUID, first: Optional[type] = None) -> Optional[type]:
        """Whose id this is; `first` is where to look first."""
        if key in self._whose:
            return self._whose[key]
        if first is not None and self.get(first, key) is not None:
            return first
        with_id = [model for model, shape in self._shapes.items() if shape.keys == ("id",)]
        found = self.every(lambda model: self.get(model, key), with_id)
        return next((model for model, row in zip(with_id, found) if row is not None), None)

    @staticmethod
    def every(ask: Callable[[Any], T], items: Iterable) -> list[T]:
        """`ask` of each: what they miss is missed together."""
        out, missed = [], False
        for item in items:
            try:
                out.append(ask(item))
            except NotRead:
                missed = True
        if missed:
            raise NotRead
        return out

    # ---- how questions are asked ----

    def spread(self, ask: Callable[[Any], Iterable], items: Iterable) -> set:
        """Asks each item which others follow from it, and those too, until
        there is none left. All the items met."""
        met = set(items)
        left = list(met)
        if self._asking:
            raise RuntimeError("a question that starts another")
        while left:
            again = []
            self._asking = True
            try:
                for item in left:  # grows while it is walked
                    try:
                        found = ask(item)
                    except NotRead:
                        again.append(item)
                        continue
                    for other in found:
                        if other not in met:
                            met.add(other)
                            left.append(other)
            finally:
                self._asking = False
            if again:
                self._read()
            left = again
        return met

    def answers(self, ask: Callable[[Any], T], items: Iterable) -> dict[Any, T]:
        """The answer of each item."""
        out: dict[Any, T] = {}

        def one(item: Any) -> Iterable:
            out[item] = ask(item)
            return ()

        self.spread(one, items)
        return out

    def answer(self, ask: Callable[[], T]) -> T:
        """One question; inside another, a part of it."""
        return ask() if self._asking else self.answers(lambda _: ask(), (None,))[None]

    # ---- the database ----

    def _read(self) -> None:
        wanted, self._missing = self._missing, defaultdict(set)
        unsure, self._unsure = sorted(self._unsure, key=lambda model: model.__name__), set()
        for ask, values in list(wanted.items()):
            for other in self._with_it.get(ask, ()):
                wanted[other] |= values
        for ask, values in list(wanted.items()):
            values -= self._found[ask].keys()
            if not values:
                del wanted[ask]
        if not wanted and not unsure:
            raise RuntimeError("a question that can't be answered")  # it would ask for ever
        connection = self._connection()
        postgresql = connection.dialect.name == "postgresql"
        tenant = self._tenant_id if postgresql else self._tenant_id.hex
        asks = sorted(wanted, key=lambda ask: (ask[0].__name__, ask[1]))
        parameters: list[Any] = []
        parts = []
        for model, column in asks:
            shape, values = self._shapes[model], wanted[model, column]
            found = self._found[model, column]
            found.update((value, []) for value in values)
            lists = [values]
            if shape.keys == ("id",) and column != "id" and len(self._rows[model]) > LONG:
                # What is here already isn't sent again: the same interfaces
                # are asked for by network, then by host.
                held = [row for row in self._rows[model].values() if getattr(row, column) in values]
                if len(held) > LONG:
                    lists.append([row[0] for row in held])
                    for row in held:
                        found[getattr(row, column)].append(row)
            parts.append((shape, column, len(values) > LONG, len(lists) > 1))
            parameters.append(tenant)
            parameters += (list(ids) if postgresql else json.dumps([i.hex for i in ids]) for ids in lists)
        parameters += [tenant] * len(unsure)
        self._any.update(dict.fromkeys(unsure, False))
        statement = _statement(tuple(parts), tuple(self._shapes[model] for model in unsure), postgresql)
        self.trips += 1
        for cells in connection.exec_driver_sql(statement, tuple(parameters)):
            if cells[0] >= len(asks):
                self._any[unsure[cells[0] - len(asks)]] = True
                continue
            self.read += 1
            model, column = asks[cells[0]]
            shape = self._shapes[model]
            ids = cells[2:2 + len(shape.ids)]
            if not postgresql:  # SQLite keeps a UUID as its 32 hexadecimal digits
                ids = [None if i is None else UUID(i) for i in ids]
            row = shape.row(*ids, cells[1]) if shape.text else shape.row(*ids)
            row = self._rows[model].setdefault(shape.key(row), row)
            if shape.keys == ("id",):
                self._whose[row[0]] = model
            found = self._found[model, column].get(getattr(row, column))
            if found is not None:
                found.append(row)


# PostgreSQL may go through an array once for every row of a join, sorting it
# each time; `unnest` it hashes once, for a little more planning.
LONG = 100


@lru_cache(maxsize=1024)
def _statement(asks: tuple[tuple[Shape, str, bool, bool], ...], unsure: tuple[Shape, ...], postgresql: bool) -> str:
    """One SELECT for all: which it is, the text column, then the ids; and for
    each table of `unsure` one line if it has a row. The names are the models',
    the values are parameters: ONE for each list, since one each would stop at
    65,535 on PostgreSQL and at 32,766 on SQLite."""
    width = max((len(shape.ids) for shape, *_ in asks), default=0)
    none, no_text = ("NULL::uuid", "NULL::text") if postgresql else ("NULL", "NULL")
    one = "%s" if postgresql else "?"
    many = "(SELECT unnest(%s::uuid[]))" if postgresql else "(SELECT value FROM json_each(?))"

    def source(shape: Shape) -> str:
        table = f"{shape.table.name} AS t"
        if shape.owner is None:
            return f"{table} WHERE t.tenant_id = {one}"
        return f"{table} JOIN {shape.owner[1].name} AS o ON o.id = t.{shape.owner[0]} WHERE o.tenant_id = {one}"

    selects = []
    for number, (shape, column, long, but) in enumerate(asks):
        cells = [f"t.{i}" for i in shape.ids] + [none] * (width - len(shape.ids))
        within = f"IN {many}" if long or not postgresql else "= ANY(%s)"
        selects.append(
            f"SELECT {', '.join([str(number), f't.{shape.text}' if shape.text else no_text, *cells])} "
            f"FROM {source(shape)} AND t.{column} {within}{f' AND t.id NOT IN {many}' if but else ''}"
        )
    for number, shape in enumerate(unsure, len(asks)):
        cells = ", ".join([str(number), no_text, *[none] * width])
        selects.append(f"SELECT {cells} WHERE EXISTS (SELECT 1 FROM {source(shape)})")
    return " UNION ALL ".join(selects)


class Undone:
    """The same rows as they were before a save: `originals` has each row it
    touched as it found it, None for one it made."""

    def __init__(self, rows: Rows, originals: dict[type, dict[Any, Any]]):
        self._rows, self._originals = rows, originals
        self.every, self.spread, self.answers, self.answer = rows.every, rows.spread, rows.answers, rows.answer
        self.table_of = rows.table_of

    def get(self, model: type, key: Any) -> Optional[Any]:
        originals = self._originals.get(model, {})
        return originals[key] if key in originals else self._rows.get(model, key)

    def by(self, model: type, column: str, value: Optional[UUID]) -> list:
        rows = self._rows.by(model, column, value)
        originals = self._originals.get(model)
        if not originals or value is None:
            return rows
        key = self._rows._shapes[model].key
        return [r for r in rows if key(r) not in originals] + [
            r for r in originals.values() if r is not None and getattr(r, column) == value
        ]

    def has(self, model: type) -> bool:
        return any(self._originals.get(model, {}).values()) or self._rows.has(model)

    def ever(self, model: type, column: str, value: UUID) -> list:
        """`by`, before the save or by now."""
        return self.by(model, column, value) + self._rows.by(model, column, value)
