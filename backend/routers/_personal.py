"""The personal workspace's one question asked from several routers (#294)."""

from uuid import UUID

from sqlalchemy import exists, or_
from sqlmodel import Session, select

from models import OWNED_MODELS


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
