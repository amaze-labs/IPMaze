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
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional
from uuid import UUID

from sqlalchemy import String, any_, bindparam, event, func, inspect, select, type_coerce
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import ORMExecuteState, Session, object_session, with_loader_criteria
from sqlalchemy.types import Uuid

from api_errors import api_error
from db_lock import CHANGES_NOTHING
from models import Cluster, Host, Site, SiteSpeedtest, Wifi
from site_reach import KINDS, Reach, Sites, key_columns, references, target_of

_KEY = "site_access"
_EVERY_SITE = "every_site"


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
    out in its answer (`site_answers.py`)."""
    tenant_id: UUID
    access: SiteAccess
    # None while the sites are being worked out: no query passes.
    criteria: Optional[list] = field(default=None)
    reach: Optional[Reach] = None
    visible: dict[type, frozenset] = field(default_factory=dict)
    # From the start of a request that writes to its commit.
    writing: bool = False
    # A site's agent: what it reports changes the site itself.
    reports: bool = False
    # What the save found, taken at its first change, and what it touched:
    # (table, key) -> "new", "changed" or "deleted".
    before: Optional[Reach] = None
    touched: dict[tuple[type, Any], str] = field(default_factory=dict)

    def look(self, session: Session, reach: Optional[Reach] = None) -> None:
        """Works out what they see: now, or as `reach` found it."""
        connection = session.connection()
        self.reach = reach or Reach(connection, self.tenant_id)
        self.visible = self.reach.visible(self.access.site_ids)
        self.criteria = _criteria(self.visible, connection.dialect.name == "postgresql")

    def sees(self, model: type, key: Any) -> bool:
        return key in self.visible[model] or self.touched.get((model, key)) == "new"


def everywhere(statement: Any) -> Any:
    """This SELECT counts the hidden records too: whether an address is taken
    doesn't depend on who asks. Columns only, never a record: `session.get`
    would hand it out later. Every use is listed in `tests/test_site_access.py`."""
    return statement.execution_options(**{_EVERY_SITE: True})


def limit_session(
    session: Session, tenant_id: Optional[UUID], access: Optional[SiteAccess],
    *, writing: bool = False, reports: bool = False,
) -> Optional[Limited]:
    """From here on this session sees only what is at the sites of `access`, or
    (`writing`) saves only what is wholly at them."""
    if access is None:
        return None
    if tenant_id is None:
        raise RuntimeError("an access to some sites without a workspace")
    limited = Limited(tenant_id, access, writing=writing, reports=reports)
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
    return sorted(
        (key for model, keys in limited.visible.items() for key in keys
         if not limited.reach.changes(model, key, limited.access.site_ids)),
        key=str,
    )


def _within(column: Any, ids: Iterable[UUID], postgresql: bool) -> Any:
    """`column IN ids`, with ONE parameter whatever their number: a parameter
    each stops at 65,535 on PostgreSQL and at 32,766 on SQLite."""
    if postgresql:
        return column == any_(bindparam(None, list(ids), type_=ARRAY(Uuid()), unique=True))
    # SQLite keeps a UUID as its 32 hexadecimal digits.
    listed = bindparam(None, json.dumps([i.hex for i in ids]), type_=String(), unique=True)
    return type_coerce(column, String).in_(select(func.json_each(listed).table_valued("value").c.value))


def _criteria(visible: dict, postgresql: bool) -> list:
    out = []
    for model, kind in KINDS.items():
        # A row of a link table goes with the record it belongs to.
        column, ids = ("id", visible[model]) if kind.of is None else (kind.of, visible[target_of(model, kind.of)])
        out.append(with_loader_criteria(
            model, _within(getattr(model, column), ids, postgresql), include_aliases=True,
        ))
    return out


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
        # Past the unit of work, so past `_touch`. One is known: the agent's
        # report drops the old speed tests of its own site.
        if limited.writing and _model(state) in KINDS and not (limited.reports and _model(state) is SiteSpeedtest):
            raise RuntimeError("a bulk change the gate on sites can't judge")
    if limited.writing:
        return
    if state.is_select or state.is_update or state.is_delete:
        state.statement = state.statement.options(*limited.criteria)


def _model(state: ORMExecuteState) -> Optional[type]:
    return state.bind_mapper.class_ if state.bind_mapper is not None else None


# ---- the gate on a save ----


def _key(model: type, record: Any) -> Any:
    keys = tuple(getattr(record, c.name) for c in key_columns(model))
    return keys[0] if len(keys) == 1 else keys


@event.listens_for(Session, "before_flush")
def _as_it_was(session: Session, *_: Any) -> None:
    limited: Optional[Limited] = session.info.get(_KEY)
    if limited is not None and limited.writing and limited.before is None:
        limited.before = Reach(session.connection(), limited.tenant_id)


def _password_moved(wifi: Wifi, how: str) -> bool:
    if how == "new":
        return wifi.password is not None
    return how == "changed" and inspect(wifi).attrs.password.history.has_changes()


@event.listens_for(Session, "after_flush")
def _touch(session: Session, _: Any) -> None:
    limited: Optional[Limited] = session.info.get(_KEY)
    if limited is None:
        return
    changed = [r for r in session.dirty if session.is_modified(r)]
    for records, how in ((session.new, "new"), (changed, "changed"), (session.deleted, "deleted")):
        for record in records:
            if type(record) not in KINDS:
                continue
            if not limited.writing:
                raise RuntimeError("a change to a workspace's data in a request that only reads, or after its commit")
            if type(record) is Wifi and not limited.access.wifi_passwords and _password_moved(record, how):
                raise RuntimeError("a Wi-Fi password written by an access that doesn't read them")
            at = type(record), _key(type(record), record)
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
    if limited.touched:
        after = Reach(session.connection(), limited.tenant_id)
        _check(session, limited, after)
        limited.look(session, after)


@event.listens_for(Session, "after_commit")
def _filter_again(session: Session) -> None:
    limited: Optional[Limited] = session.info.get(_KEY)
    if limited is None:
        return
    limited.writing, limited.before = False, None
    limited.touched.clear()
    # What the rules loaded and they don't see: `session.get` would find it.
    for key, record in list(session.identity_map.items()):
        kind = KINDS.get(key[0])
        if kind is None:
            continue
        if kind.of is None:
            seen = key[1][0] in limited.visible[key[0]]
        else:
            names = [c.name for c in key_columns(key[0])]
            seen = key[1][names.index(kind.of)] in limited.visible[target_of(key[0], kind.of)]
        if not seen:
            session.expunge(record)


@event.listens_for(Session, "after_soft_rollback")
def _start_again(session: Session, _: Any) -> None:
    limited: Optional[Limited] = session.info.get(_KEY)
    if limited is not None:
        limited.before = None
        limited.touched.clear()


def _dependents(before: Reach, deleted: Iterable[tuple[type, Any]]) -> dict[tuple[type, Any], bool]:
    """The records that point at these, as the database will treat them:
    whether each goes too. Read off the foreign keys, so a new table is in."""
    found: dict[tuple[type, Any], bool] = {}
    left = list(deleted)
    while left:
        target, key = left.pop()
        for model in KINDS:
            for fk, pointed in references(model):
                if pointed is not target:
                    continue
                goes = fk.ondelete == "CASCADE"
                for row in before.by(model, fk.parent.name, key):
                    at = model, _key(model, row)
                    if goes and not found.get(at):
                        left.append(at)
                    found[at] = goes or found.get(at, False)
    return found


# What has no site of its own and may be left with none: it would vanish.
_VANISH = ((Host, "hostname", True), (Wifi, "ssid", False), (Cluster, "name", False))


def _check(session: Session, limited: Limited, after: Reach) -> None:
    """Refuses the whole save unless everything it touched was, and is, only
    at their sites."""
    before, sites, touched = limited.before, limited.access.site_ids, limited.touched
    if before is None:
        raise RuntimeError("a save nobody looked at before it began")

    def theirs(reach: Reach, model: type, key: Any) -> bool:
        if limited.reports and model is Site:
            return key in sites
        return reach.changes(model, key, sites)

    deleted = [at for at, how in touched.items() if how == "deleted"]
    if not all(theirs(before, *at) for at in deleted):
        raise api_error("outside_your_sites")
    # What a deletion changes: a route does some of it, the database the rest.
    dependents = _dependents(before, deleted)
    if not all(theirs(before, *at) for at in dependents):
        raise api_error("used_outside_your_sites")
    if not all(theirs(before, *at) for at, how in touched.items() if how == "changed"):
        raise api_error("outside_your_sites")

    for model, name, leaves in _VANISH:
        for key in before.rows[model]:
            if key not in after.rows[model] or not before.sees(model, key, sites):
                continue
            # A Wi-Fi or a cluster of other sites too may lose their part.
            if not after.sees(model, key, sites) and (leaves or not after.at(model, key)):
                raise api_error("leaves_your_sites", name=getattr(session.get(model, key), name))

    for model, key in {*touched, *dependents}:
        row = after.rows[model].get(key)
        if row is None:
            continue
        if not theirs(after, model, key):
            raise api_error("outside_your_sites")
        # What it now points at is seen, or made by this save: not every
        # reference says where a record is (a label, a cluster).
        old = before.rows[model].get(key)
        for fk, target in references(model):
            value = getattr(row, fk.parent.name)
            if value is None or value == getattr(old, fk.parent.name, None):
                continue
            if not before.sees(target, value, sites) and touched.get((target, value)) != "new":
                raise api_error("outside_your_sites")
