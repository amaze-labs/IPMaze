"""Deleting your own account (#681): what goes with it, and which
confirmations it takes. The routes are in `routers/account_deletion.py`."""

from dataclasses import dataclass
from uuid import UUID

from sqlmodel import Session, select

import mailer
from models import DeletionStep as Step
from models import ROLE_ADMIN, Tenant, TenantMembership, User, UserPasskey


@dataclass(frozen=True)
class WorkspaceFate:
    tenant: Tenant
    # Nobody else is an admin of it: it goes with the account.
    deleted: bool
    other_members: int


def workspaces_of(session: Session, user_id: UUID) -> list[WorkspaceFate]:
    """The shared workspaces the user is in, by name."""
    mine = select(TenantMembership.tenant_id).where(TenantMembership.user_id == user_id)
    members: dict[UUID, list[TenantMembership]] = {}
    for row in session.exec(
        select(TenantMembership).where(TenantMembership.tenant_id.in_(mine))
    ):
        members.setdefault(row.tenant_id, []).append(row)
    tenants = session.exec(select(Tenant).where(Tenant.id.in_(mine))).all()
    return [
        WorkspaceFate(
            tenant=tenant,
            deleted=[m.user_id for m in members[tenant.id] if m.role == ROLE_ADMIN] == [user_id],
            other_members=len(members[tenant.id]) - 1,
        )
        for tenant in sorted(tenants, key=lambda t: (t.name.casefold(), t.name))
    ]


def required_steps(session: Session, user: User) -> list[Step]:
    """The confirmations, in the order they are asked: only what the account
    has. One without a password (an identity provider's) types its username,
    and has no second factor here: the provider checks it."""
    steps: list[Step] = ["password" if user.password_hash else "username"]
    if user.password_hash:
        if user.mfa_enabled:
            steps.append("code")
        elif session.exec(select(UserPasskey.id).where(UserPasskey.user_id == user.id)).first():
            steps.append("passkey")
    # An address nobody proved could be anybody's; the provider vouches for its own.
    if mailer.configured() and user.email and (user.email_verified_at or not user.password_hash):
        steps.append("email")
    return steps
