"""The wait before an account is deleted (#681): how long it is, who is
suspended meanwhile, and which workspaces are closing.

Two dates on `User` are all that is stored. Nothing is on the workspace: an
admin who cancels, or a new one, opens it again with nothing to undo."""

import os
import re
from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import TYPE_CHECKING
from uuid import UUID

from sqlmodel import Session, func, select

import dependencies  # noqa: F401 — loads .env, where the setting below may be
from api_errors import api_error
from db_lock import lock_row

if TYPE_CHECKING:
    from models import Tenant, TenantRead, User

_GRACE_DAYS_MAX = 365


def parse_grace_days(value: str | None) -> int:
    """`ACCOUNT_DELETION_GRACE_DAYS`. Anything that isn't a number of days
    stops the start: a typo must not delete accounts at once."""
    text = (value or "").strip()
    if not text:
        return 0
    if not re.fullmatch(r"[0-9]{1,3}", text) or int(text) > _GRACE_DAYS_MAX:
        raise RuntimeError(
            f"ACCOUNT_DELETION_GRACE_DAYS must be a whole number from 0 to {_GRACE_DAYS_MAX}, "
            f"not {text[:20]!r}."
        )
    return int(text)


GRACE_DAYS = parse_grace_days(os.getenv("ACCOUNT_DELETION_GRACE_DAYS"))


def _now() -> datetime:
    return datetime.now(timezone.utc)


def is_suspended(user: "User") -> bool:
    return user.suspended_from is not None and user.suspended_from <= _now()


@dataclass(frozen=True)
class Closing:
    """A workspace all of whose admins are going."""
    read_only_from: datetime
    delete_after: datetime

    @property
    def read_only(self) -> bool:
        return self.read_only_from <= _now()


def closing_workspaces(session: Session, tenant_ids: Collection[UUID]) -> dict[UUID, Closing]:
    """Those of `tenant_ids` where every admin's account is scheduled for
    deletion: each date is the last of its admins'."""
    from models import ROLE_ADMIN, TenantMembership, User

    if not tenant_ids:
        return {}
    rows = session.exec(
        select(TenantMembership.tenant_id, func.max(User.suspended_from), func.max(User.delete_after))
        .join(User, User.id == TenantMembership.user_id)
        .where(TenantMembership.tenant_id.in_(tenant_ids), TenantMembership.role == ROLE_ADMIN)
        .group_by(TenantMembership.tenant_id)
        # `count(column)` leaves the NULLs out: the admins who stay.
        .having(func.count() == func.count(User.delete_after))
    )
    return {tenant_id: Closing(read_only, gone) for tenant_id, read_only, gone in rows}


def closing_fields(closing: Closing | None) -> dict:
    """The fields of `TenantRead` that say it."""
    if closing is None:
        return {}
    return {
        "read_only_from": closing.read_only_from,
        "delete_after": closing.delete_after,
        "read_only": closing.read_only,
    }


def tenant_read(session: Session, tenant: "Tenant") -> "TenantRead":
    """A workspace as every route answers with it."""
    from models import TenantRead

    closing = closing_workspaces(session, [tenant.id]).get(tenant.id)
    return TenantRead.model_validate(tenant, update=closing_fields(closing))


def refuse_if_read_only(session: Session, tenant_id: UUID) -> None:
    """Before a write in a workspace: nobody is left to administer it, and what
    is written would go with it."""
    closing = closing_workspaces(session, [tenant_id]).get(tenant_id)
    if closing is not None and closing.read_only:
        raise api_error("workspace_closing")


def other_admins(session: Session, tenant_id: UUID, user_id: UUID) -> int:
    """How many admins a workspace keeps without this one, for the last-admin
    guard: one whose account is scheduled for deletion doesn't count.

    The tenant row is locked first (`db_lock.lock_row`), so two admins leaving
    at once can't both see the other and leave none (#452, #542): the second
    waits, then sees nobody."""
    from models import ROLE_ADMIN, Tenant, TenantMembership, User

    lock_row(session, Tenant, tenant_id, key_share=True)
    return session.exec(
        select(func.count())
        .select_from(TenantMembership)
        .join(User, User.id == TenantMembership.user_id)
        .where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.role == ROLE_ADMIN,
            TenantMembership.user_id != user_id,
            User.delete_after.is_(None),
        )
    ).one()
