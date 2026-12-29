"""Whether an account has a personal workspace (#735): the rule, once."""

from uuid import UUID

from sqlalchemy import exists, or_
from sqlmodel import Session, select

from models import OWNED_MODELS, TenantMembership, User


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


def needs_workspace_choice(session: Session, user: User) -> bool:
    """A new account that has not said how it starts: Personal, a tenant or
    neither. One already in a tenant, or with data, has started."""
    if user.personal_workspace is not None:
        return False
    member = exists().where(TenantMembership.user_id == user.id)
    return not session.exec(select(member)).one() and personal_workspace_is_empty(session, user.id)
