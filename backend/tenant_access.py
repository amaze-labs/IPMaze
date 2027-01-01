"""An access to a tenant that ends on a date (#742).

Who is a member is asked on every request (`current`, `models.py`), so nothing
waits for the job here: it takes away the row of an access that has ended, and
writes it in the tenant's audit log."""

from __future__ import annotations

from datetime import datetime
from typing import Optional
from uuid import UUID

from sqlmodel import Session, select

from audit import record_audit
from db_lock import lock_row
from dependencies import engine
from logging_config import get_logger, log_failure
from models import Tenant, TenantMembership, User, access_end, current
from routers._personal import next_default_tenant_id

log = get_logger("tenant_access")


def access_fields(ends_at: Optional[datetime]) -> dict:
    """For the audit's metadata: said only when there is one."""
    return {} if ends_at is None else {"access_ends_at": ends_at.isoformat()}


def access_change(new: Optional[datetime], old: Optional[datetime]) -> dict:
    """The audit's metadata of a moved date; null = never."""
    if new == old:
        return {}
    return {
        "access_ends_at": new and new.isoformat(),
        "previous_access_ends_at": old and old.isoformat(),
    }


def remove_membership(session: Session, membership: TenantMembership, user: Optional[User]) -> None:
    """Out of the tenant, and on another default workspace if this was theirs.
    The caller holds the tenant, then the user, and commits."""
    tenant_id = membership.tenant_id
    session.delete(membership)
    session.flush()
    if user is not None and user.default_tenant_id == tenant_id:
        user.default_tenant_id = next_default_tenant_id(session, user)
        session.add(user)


def end_access(session: Session, membership: TenantMembership, user: User) -> None:
    """`remove_membership` of an access that has ended, and the audit entry:
    nobody did it, so the actor is the app."""
    record_audit(
        session, category="security", action="member.access_end",
        tenant_id=membership.tenant_id, actor_label="IPMaze",
        target_type="user", target_id=str(user.id), target_label=user.username,
        metadata={"role": membership.role, **access_fields(access_end(membership))},
    )
    remove_membership(session, membership, user)


def end_if_over(session: Session, tenant_id: UUID, user_id: UUID) -> bool:
    """`end_access` if the date of this person's access has gone by, as it is
    once the tenant, which the caller holds, and the user are held. Whether it
    did. The caller commits."""
    ended = (
        select(TenantMembership)
        .where(TenantMembership.tenant_id == tenant_id, TenantMembership.user_id == user_id, ~current())
        .execution_options(populate_existing=True)
    )
    if session.exec(ended).first() is None:
        return False
    # Deleting the account takes the two in this order too.
    lock_row(session, User, user_id, key_share=True)
    user = session.get(User, user_id, populate_existing=True)
    membership = session.exec(ended).first()
    if user is None or membership is None:
        return False
    end_access(session, membership, user)
    return True


def remove_ended_members() -> int:
    """Take away every access whose date has gone by, each in its own
    transaction: one that fails is logged, stays for the next run and stops
    nobody else. Two processes doing it at once is fine, the second finds
    nobody."""
    with Session(engine) as session:
        ended = session.exec(
            select(TenantMembership.tenant_id, TenantMembership.user_id)
            .where(~current())
            .order_by(TenantMembership.access_ends_at, TenantMembership.id)
        ).all()
    removed = 0
    for tenant_id, user_id in ended:
        try:
            with Session(engine) as session:
                lock_row(session, Tenant, tenant_id, key_share=True)
                if not end_if_over(session, tenant_id, user_id):
                    continue
                session.commit()
        except Exception as exc:  # noqa: BLE001 — the others still go
            log_failure(log, exc, f"Could not remove an access that ended: tenant_id={tenant_id} user_id={user_id}")
            continue
        removed += 1
        log.info("An access ended: tenant_id=%s user_id=%s", tenant_id, user_id)
    return removed
