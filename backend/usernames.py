"""Is a username free? (#472) Unique regardless of case: `User.username_key`
carries a unique index, and the accounts that predate the rule without a key
(a name that differed only in case from an older one) are compared here too,
so renaming the older one away never frees the look-alike."""

from typing import Optional
from uuid import UUID

from sqlmodel import Session, select

from models import User, username_key


def username_taken(session: Session, name: str, *, except_user_id: Optional[UUID] = None) -> bool:
    key = username_key(name)
    for user_id in session.exec(select(User.id).where(User.username_key == key)):
        if user_id != except_user_id:
            return True
    legacy = session.exec(select(User.id, User.username).where(User.username_key.is_(None)))
    return any(uid != except_user_id and username_key(uname) == key for uid, uname in legacy)
