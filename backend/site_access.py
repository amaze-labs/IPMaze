"""An access kept to some sites (#742): which sites, and the filter that holds
a request to them.

The filter sits on the database SESSION, not in the routes: every SELECT on a
table of data gets "only what they may see" by itself, so a query written next
year is filtered too. What a record touches is `site_reach.py`'s answer.

Everything here fails closed. The session is shut before the sites are worked
out, so a failure is an error and never the whole workspace; a statement the
filter can't reach (SQL as text, a Core table) is refused; no sites left is
"sees nothing", never "sees everything". Somebody who sees everything has no
filter, and costs no query.

A request that WRITES is different: the rules have to see everything (is this
address free, does this chain loop?), so the filter is off until its commit.
Three things take its place: an id the caller names goes through `ctx_owns`,
which hides what isn't theirs; the gate (`_check`) looks at every record the
save touches, right before the commit; and from the commit on the filter is
back, for whatever the answer reads.
"""

from __future__ import annotations

import json
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Optional
from uuid import UUID

from sqlalchemy import String, Table, any_, bindparam, event, func, inspect, select, type_coerce
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import ORMExecuteState, Session, object_session, with_loader_criteria
from sqlalchemy.sql import operators, visitors
from sqlalchemy.sql.elements import BinaryExpression, BindParameter, BooleanClauseList, ColumnClause
from sqlalchemy.sql.selectable import AliasedReturnsRows, Select, SelectBase
from sqlalchemy.types import Uuid

from api_errors import api_error
from db_lock import CHANGES_NOTHING
from models import Cluster, Host, NetworkScan, NetworkScanAnswer, Site, SiteSpeedtest, Wifi
from site_reach import KINDS, SHAPES, At, Reach, Sites, has_id, key_columns, model_of, moved, references, rows_of, target_of
from site_rows import Undone

_KEY = "site_access"
_EVERY_SITE = "every_site"

# The rows that a route drops all at once (method, route path), past the gate:
# of its own site or network, which it has looked at.
DROPS: dict[tuple[str, str], frozenset[type]] = {
    ("POST", "/api/sites/{site_id}/agent/report"): frozenset({SiteSpeedtest}),
    ("POST", "/api/sites/{site_id}/agent/scan"): frozenset({NetworkScan, NetworkScanAnswer}),
    ("DELETE", "/api/networks/{network_id}/scan"): frozenset({NetworkScan, NetworkScanAnswer}),
}


@dataclass(frozen=True)
class SiteAccess:
    """What a member or a service token is kept to. With no site left they see
    nothing."""
    site_ids: Sites
    # Whether they read the passwords of the Wi-Fis they see.
    wifi_passwords: bool = False


def access_of(session: Session, who: Any) -> Optional[SiteAccess]:
    """What this membership or service token is kept to, None = everything.
    Read on every request."""
    from site_choice import limit_of

    limit = limit_of(session, who)
    return None if limit is None else SiteAccess(frozenset(limit.site_ids), limit.wifi_passwords)


@dataclass
class Limited:
    """A request held to some sites: what its session reads, and what may go
    out in its answer (`site_answers.py`). What they see is worked out when it
    is asked, table by table or record by record."""
    tenant_id: UUID
    access: SiteAccess
    # None until there is something to ask: no query passes.
    criteria: Optional[dict[type, Any]] = field(default=None)
    reach: Optional[Reach] = None
    postgresql: bool = False
    # From the start of a request that writes to its commit.
    writing: bool = False
    # The tables it may delete from in bulk (`DROPS`).
    drops: frozenset[type] = frozenset()
    # What the save touched, (table, key) -> "new", "changed" or "deleted";
    # what its deletions change; and each of those rows as it was before.
    touched: dict[At, str] = field(default_factory=dict)
    dependents: set[At] = field(default_factory=set)
    originals: dict[type, dict[Any, Any]] = field(default_factory=lambda: defaultdict(dict))
    # The records the session holds that may stay in it after the commit.
    kept: set[At] = field(default_factory=set)
    _visible: dict[type, frozenset] = field(default_factory=dict)

    def look(self, session: Session, reach: Optional[Reach] = None) -> None:
        """From here on they see what the database says now, or what `reach`
        found. While it writes: what it said before the save."""
        self.postgresql = session.get_bind().dialect.name == "postgresql"
        self.reach = reach or Reach(Undone(rows_of(session.connection, self.tenant_id), self.originals))
        self._visible = {}
        if self.criteria is None:
            self.criteria = {model: _criterion(self, model, lambda m=_seen_by(model): self.visible(m)) for model in KINDS}

    def visible(self, model: type) -> frozenset:
        """The ids of what they see in this table."""
        if model not in self._visible:
            self._visible.update(self.reach.visible(self.access.site_ids, (model,)))
        return self._visible[model]

    def known(self) -> frozenset:
        """The ids already found to be seen, whatever the table."""
        return frozenset().union(*self._visible.values())

    def among(self, model: type, column: str, values: list[UUID]) -> Iterable[UUID]:
        """`visible`, of the rows that have one of these values there: enough
        for a query that asks for no other."""
        target, by = _seen_by(model), KINDS[model].of or "id"
        if target in self._visible:
            return self._visible[target]
        rows, sites = self.reach.rows, self.access.site_ids

        def seen(value: UUID) -> list[UUID]:
            ids = [value] if column == by else [getattr(row, by) for row in rows.by(model, column, value)]
            judged = rows.every(lambda i: self.reach.sees(target, i, sites), ids)
            return [i for i, yes in zip(ids, judged) if yes]

        return {i for ids in rows.answers(seen, values).values() for i in ids}

    def sees(self, model: type, key: Any) -> bool:
        return self.touched.get((model, key)) == "new" or self.reach.sees(model, key, self.access.site_ids)


def everywhere(statement: Any) -> Any:
    """This SELECT counts the hidden records too: whether an address is taken
    doesn't depend on who asks. Columns only, never a record: `session.get`
    would hand it out later. Every use is listed in `tests/test_site_access.py`."""
    return statement.execution_options(**{_EVERY_SITE: True})


def limit_session(
    session: Session, tenant_id: Optional[UUID], access: Optional[SiteAccess],
    *, writing: bool = False, drops: frozenset[type] = frozenset(),
) -> Optional[Limited]:
    """From here on this session sees only what is at the sites of `access`, or
    (`writing`) saves only what is wholly at them."""
    if access is None:
        return None
    if tenant_id is None:
        raise RuntimeError("an access to some sites without a workspace")
    limited = Limited(tenant_id, access, writing=writing, drops=drops)
    session.info[_KEY] = limited
    limited.look(session)
    return limited


def sees_id(session: Optional[Session], model: type, key: Any) -> bool:
    """Whether a caller kept to some sites sees this record."""
    limited: Optional[Limited] = session.info.get(_KEY) if session is not None else None
    if limited is None:
        raise RuntimeError("a session that isn't held to its sites")
    return limited.sees(model, key)


def sees_record(record: Any) -> bool:
    return sees_id(object_session(record), type(record), record.id)


def read_only_ids(session: Session) -> list[UUID]:
    """The records they see and can't change, whatever the table."""
    limited: Limited = session.info[_KEY]
    reach, sites = limited.reach, limited.access.site_ids
    # Where only what is wholly theirs is seen, all that is seen can be changed.
    partly = [model for model, kind in KINDS.items() if kind.of is None and (kind.fixed or not kind.whole)]
    seen = [(model, key) for model, keys in reach.visible(sites, partly).items() for key in keys]
    theirs = reach.rows.answers(lambda at: reach.changes(*at, sites), seen)
    return sorted((key for (_, key), yes in theirs.items() if not yes), key=str)


# ---- the filter on what is read ----


def _seen_by(model: type) -> type:
    """The table whose ids say what is seen of this one: a row that belongs to
    a record goes with it."""
    of = KINDS[model].of
    return model if of is None else target_of(model, of)


def _criterion(limited: Limited, model: type, ids: Callable[[], Iterable[UUID]]) -> Any:
    """Only these rows of `model`, wherever a statement names it. `ids` is
    asked when a statement that does is run. They are ONE parameter whatever
    their number: one each stops at 65,535 on PostgreSQL and at 32,766 on
    SQLite."""
    column = getattr(model, KINDS[model].of or "id")
    if limited.postgresql:
        listed = bindparam(None, callable_=lambda: list(ids()), type_=ARRAY(Uuid()), unique=True)
        within = column == any_(listed)
    else:  # SQLite keeps a UUID as its 32 hexadecimal digits
        listed = bindparam(None, callable_=lambda: json.dumps([i.hex for i in ids()]), type_=String(), unique=True)
        within = type_coerce(column, String).in_(select(func.json_each(listed).table_valued("value").c.value))
    return with_loader_criteria(model, within, include_aliases=True)


def _asked(state: ORMExecuteState) -> dict[type, tuple[str, list[UUID]]]:
    """The tables this SELECT reads by id or by reference, `WHERE host_id = x`:
    the column and the values. To find one there where it isn't would hide
    rows, never show one: what is asked is judged all the same. So only a plain
    SELECT is looked at, where a table is there once."""
    statement = state.statement
    if not isinstance(statement, Select):
        return {}
    for part in visitors.iterate(statement):
        if part is not statement and isinstance(part, (SelectBase, AliasedReturnsRows)):
            return {}
        if isinstance(part, ColumnClause) and part.table is not None and not isinstance(part.table, Table):
            return {}
    given = state.parameters if isinstance(state.parameters, dict) else {}
    found: dict[type, tuple[str, list[UUID]]] = {}
    left = list(statement._where_criteria)
    while left:
        part = left.pop()
        if isinstance(part, BooleanClauseList) and part.operator is operators.and_:
            left += part.clauses
            continue
        if not isinstance(part, BinaryExpression) or part.operator not in (operators.eq, operators.in_op):
            continue
        column, value = part.left, part.right
        if not isinstance(column, ColumnClause) or not isinstance(value, BindParameter):
            continue
        model = model_of(column.table)
        if model is None or column.name not in SHAPES[model].ids or (model in found and column.name != "id"):
            continue
        values = given[value.key] if value.key in given else value.effective_value
        values = list(values) if part.operator is operators.in_op else [values]
        if all(isinstance(v, UUID) for v in values):
            found[model] = column.name, values
    return found


@event.listens_for(Session, "do_orm_execute")
def _only_their_sites(state: ORMExecuteState) -> None:
    limited: Optional[Limited] = state.session.info.get(_KEY)
    if limited is None:
        return
    if limited.criteria is None:
        raise RuntimeError("a query before the sites of this access are known")
    if not state.is_orm_statement or state.is_from_statement:
        raise RuntimeError("a statement the filter on sites can't reach")
    if state.execution_options.get(_EVERY_SITE):
        if not state.is_select or any(d["expr"] is d["entity"] for d in state.statement.column_descriptions):
            raise RuntimeError("`everywhere` is for a SELECT of columns")
        return
    if not state.is_select and not state.execution_options.get(CHANGES_NOTHING):
        # Past the unit of work, so past `_touch`. A few are known (`DROPS`).
        if limited.writing and _model(state) in KINDS and not (state.is_delete and _model(state) in limited.drops):
            raise RuntimeError("a bulk change the gate on sites can't judge")
    if limited.writing:
        return
    if state.is_select or state.is_update or state.is_delete:
        criteria = limited.criteria
        if state.is_select and (asked := _asked(state)):
            criteria = criteria | {
                model: _criterion(limited, model, lambda of=(model, *of): limited.among(*of)) for model, of in asked.items()
            }
        state.statement = state.statement.options(*criteria.values())


def _model(state: ORMExecuteState) -> Optional[type]:
    return state.bind_mapper.class_ if state.bind_mapper is not None else None


# ---- the gate on a save ----


def _key(model: type, record: Any) -> Any:
    keys = tuple(getattr(record, c.name) for c in key_columns(model))
    return keys[0] if len(keys) == 1 else keys


def _records(session: Session) -> Iterable[tuple[Any, At, str]]:
    """What a flush is about to write, or has just written."""
    changed = [r for r in session.dirty if session.is_modified(r)]
    for records, how in ((session.new, "new"), (changed, "changed"), (session.deleted, "deleted")):
        for record in records:
            if type(record) in KINDS:
                yield record, (type(record), _key(type(record), record)), how


@event.listens_for(Session, "before_flush")
def _as_it_was(session: Session, *_: Any) -> None:
    """Keeps every row this flush will change, as the database still has it:
    the ones it writes, and the ones that point at what it deletes."""
    limited: Optional[Limited] = session.info.get(_KEY)
    if limited is None or not limited.writing:
        return
    touched = [(at, how) for _, at, how in _records(session)]
    if not touched:
        return
    before = Undone(rows_of(session.connection, limited.tenant_id), limited.originals)
    dependents = _dependents(before, [at for at, how in touched if how == "deleted"])
    limited.dependents |= dependents
    # A new id is nobody's yet; the row of a link may be there already.
    made = {at for at, how in touched if how == "new" and has_id(at[0])}
    were = before.answers(lambda at: None if at in made else before.get(*at), {at for at, _ in touched} | dependents)
    for (model, key), row in were.items():
        limited.originals[model].setdefault(key, row)


def _dependents(before: Undone, deleted: Iterable[At]) -> set[At]:
    """The records that point at these, and at the ones the database drops with
    them, this save having pointed them there or not. Read off the foreign
    keys, so a new table is in."""
    found: dict[At, bool] = {}  # whether it goes too
    left = set(deleted)
    while left:
        pointing = before.answers(lambda ask: before.ever(ask[1], ask[2].parent.name, ask[0][1]), [
            (at, model, fk) for at in left for model in KINDS for fk, target in references(model) if target is at[0]
        ])
        left = set()
        for (_, model, fk), rows in pointing.items():
            goes = fk.ondelete == "CASCADE"
            for row in rows:
                at = model, SHAPES[model].key(row)
                if goes and not found.get(at):
                    left.add(at)
                found[at] = goes or found.get(at, False)
    return set(found)


def _password_moved(wifi: Wifi, how: str) -> bool:
    if how == "new":
        return wifi.password is not None
    return how == "changed" and inspect(wifi).attrs.password.history.has_changes()


@event.listens_for(Session, "after_flush")
def _touch(session: Session, _: Any) -> None:
    limited: Optional[Limited] = session.info.get(_KEY)
    if limited is None:
        return
    for record, at, how in _records(session):
        if not limited.writing:
            raise RuntimeError("a change to a workspace's data in a request that only reads, or after its commit")
        if type(record) is Wifi and not limited.access.wifi_passwords and _password_moved(record, how):
            raise RuntimeError("a Wi-Fi password written by an access that doesn't read them")
        if at[1] not in limited.originals[at[0]]:
            raise RuntimeError("a save nobody looked at before it began")
        if how == "changed" and at in limited.touched:
            continue  # new, and changed since: still new
        if how == "deleted" and limited.touched.get(at) == "new":
            del limited.touched[at]  # made and dropped by this save
            continue
        limited.touched[at] = how


@event.listens_for(Session, "before_commit")
def _gate(session: Session) -> None:
    limited: Optional[Limited] = session.info.get(_KEY)
    if limited is None:
        return
    session.flush()
    if not limited.writing:
        return
    if limited.touched:
        # Read again, whatever was read on the way here: another request may
        # have moved something meanwhile.
        rows = rows_of(session.connection, limited.tenant_id)
        after = Reach(rows)
        _check(session, limited, Reach(Undone(rows, limited.originals)), after)
        limited.look(session, after)
    # `after_commit` can't ask the database.
    held = [(key[0], key[1][0] if len(key[1]) == 1 else key[1]) for key in session.identity_map.keys() if key[0] in KINDS]
    reach, sites = limited.reach, limited.access.site_ids
    limited.kept = {at for at, seen in reach.rows.answers(lambda at: reach.sees(*at, sites), held).items() if seen}


@event.listens_for(Session, "after_commit")
def _filter_again(session: Session) -> None:
    limited: Optional[Limited] = session.info.get(_KEY)
    if limited is None or not limited.writing:
        return
    limited.writing = False
    _forget(limited)
    # What the rules loaded and they don't see: `session.get` would find it.
    for key, record in list(session.identity_map.items()):
        if key[0] in KINDS and (key[0], key[1][0] if len(key[1]) == 1 else key[1]) not in limited.kept:
            session.expunge(record)


@event.listens_for(Session, "after_soft_rollback")
def _start_again(session: Session, _: Any) -> None:
    limited: Optional[Limited] = session.info.get(_KEY)
    if limited is not None and limited.criteria is not None:
        _forget(limited)
        limited.look(session)


def _forget(limited: Limited) -> None:
    limited.touched.clear()
    limited.dependents.clear()
    limited.originals.clear()


# What has no site of its own and may be left with none: it would vanish.
_VANISH = {Host: ("hostname", True), Wifi: ("ssid", False), Cluster: ("name", False)}


def _check(session: Session, limited: Limited, before: Reach, after: Reach) -> None:
    """Refuses the whole save unless everything it touched was, and is, only
    at their sites."""
    sites, touched, dependents = limited.access.site_ids, limited.touched, limited.dependents

    def theirs(reach: Reach, at: At) -> bool:
        return reach.changes(*at, sites)

    def left_theirs(at: At) -> bool:
        row = after.rows.get(*at)
        return row is None or all(after.rows.every(lambda ask: ask(at, row), (
            lambda at, _: theirs(after, at), points_at_theirs,
        )))

    def points_at_theirs(at: At, row: Any) -> bool:
        # What it now points at is seen, or made by this save: not every
        # reference says where a record is (a label, a cluster).
        old = before.rows.get(*at)
        named = [(target, getattr(row, fk.parent.name)) for fk, target in references(at[0])
                 if getattr(row, fk.parent.name) not in (None, getattr(old, fk.parent.name, None))]
        return all(after.rows.every(lambda to: touched.get(to) == "new" or before.sees(*to, sites), named))

    def may_vanish(at: At) -> bool:
        seen, still = after.rows.every(lambda reach: reach.sees(*at, sites), (before, after))
        if not seen or still or after.rows.get(*at) is None:
            return False
        # A Wi-Fi or a cluster of other sites too may lose their part.
        return _VANISH[at[0]][1] or not after.at(*at)

    if any(KINDS[at[0]].stays and how != "changed" for at, how in touched.items()):
        raise api_error("outside_your_sites")
    # One this save made, and dropped with what it points at, was nobody's.
    there = after.rows.answers(lambda at: before.rows.get(*at) is not None, dependents)
    dependents = {at for at, yes in there.items() if yes}
    was = {at for at, how in touched.items() if how != "new"} | dependents
    kept = {at for at, yes in after.rows.answers(lambda at: theirs(before, at), was).items() if yes}
    if any(how == "deleted" and at not in kept for at, how in touched.items()):
        raise api_error("outside_your_sites")
    # What a deletion changes: a route does some of it, the database the rest.
    if not dependents <= kept:
        raise api_error("used_outside_your_sites")
    if not was <= kept:
        raise api_error("outside_your_sites")
    written = {*touched, *limited.dependents}
    vanish = after.rows.answers(may_vanish, moved(before, after, written))
    for (model, key), gone in vanish.items():
        if gone:
            raise api_error("leaves_your_sites", name=getattr(session.get(model, key), _VANISH[model][0]))
    if not all(after.rows.answers(left_theirs, written).values()):
        raise api_error("outside_your_sites")
