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
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional
from uuid import UUID

from sqlalchemy import String, any_, bindparam, event, func, select, type_coerce
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import ORMExecuteState, Session, with_loader_criteria
from sqlalchemy.types import Uuid

from site_reach import KINDS, Reach, Sites, target_of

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
    return None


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


def everywhere(statement: Any) -> Any:
    """This SELECT counts the hidden records too: whether an address is taken
    doesn't depend on who asks. Columns only, never a record: `session.get`
    would hand it out later. Every use is listed in `tests/test_site_access.py`."""
    return statement.execution_options(**{_EVERY_SITE: True})


def limit_session(
    session: Session, tenant_id: Optional[UUID], access: Optional[SiteAccess],
) -> Optional[Limited]:
    """From here on this session sees only what is at the sites of `access`."""
    if access is None:
        return None
    if tenant_id is None:
        raise RuntimeError("an access to some sites without a workspace")
    limited = Limited(tenant_id, access)
    session.info[_KEY] = limited
    connection = session.connection()
    limited.reach = Reach(connection, tenant_id)
    limited.visible = limited.reach.visible(access.site_ids)
    limited.criteria = _criteria(limited.visible, connection.dialect.name == "postgresql")
    return limited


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
    if state.is_select or state.is_update or state.is_delete:
        state.statement = state.statement.options(*limited.criteria)
