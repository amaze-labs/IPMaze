"""Whether an account has a personal workspace (#735): the rule, once."""

from typing import Optional
from uuid import UUID

from sqlalchemy import exists, or_
from sqlmodel import Session, select

from models import OWNED_MODELS, TenantMembership, User, current


def personal_workspace_is_empty(session: Session, user_id: UUID) -> bool:
    """True when the user owns no personal row (`tenant_id IS NULL`) in any
    owned table. One round trip: an OR of one EXISTS per table."""
    any_row = or_(
        *(
            exists().where(model.user_id == user_id, model.tenant_id.is_(None))
            for model in OWNED_MODELS
        )
    )
    return not session.exec(select(any_row)).one()


def personal_workspace_exists(session: Session, user: User) -> bool:
    """Unless the account has none, and always while it holds data: rows
    nobody could reach any more would be lost without having been deleted."""
    if user.personal_workspace is not False:
        return True
    return not personal_workspace_is_empty(session, user.id)


def oldest_tenant_id(session: Session, user_id: UUID) -> Optional[UUID]:
    """Where someone lands who has no Personal and lost their default."""
    return session.exec(
        select(TenantMembership.tenant_id)
        .where(TenantMembership.user_id == user_id, current())
        .order_by(TenantMembership.created_at, TenantMembership.id)
        .limit(1)
    ).first()


def next_default_tenant_id(session: Session, user: User) -> Optional[UUID]:
    """The default of somebody who is out of theirs: Personal (None), or who
    has none another tenant (#735). In no tenant either, they have no
    workspace: valid, and nothing is opened behind them."""
    return None if personal_workspace_exists(session, user) else oldest_tenant_id(session, user.id)


def default_tenant_id(session: Session, user: User) -> Optional[UUID]:
    """The default workspace, None = Personal. When the access to it has ended
    (#742) and its row is still there, already the one that will follow."""
    if user.default_tenant_id is None:
        return None
    member = exists().where(
        TenantMembership.user_id == user.id,
        TenantMembership.tenant_id == user.default_tenant_id,
        current(),
    )
    if session.exec(select(member)).one():
        return user.default_tenant_id
    return next_default_tenant_id(session, user)


def needs_workspace_choice(session: Session, user: User) -> bool:
    """A new account that has not said how it starts: Personal, a tenant or
    neither. One already in a tenant, or with data, has started."""
    if user.personal_workspace is not None:
        return False
    member = exists().where(TenantMembership.user_id == user.id, current())
    return not session.exec(select(member)).one() and personal_workspace_is_empty(session, user.id)
