"""One address, one local account (#612). `User.email_key` carries a unique
index; an account that already shared its address with an older one when the
rule arrived has none, and is still counted here. An SSO account is left out:
its provider owns the address, and it has no password to recover."""

from typing import Optional
from uuid import UUID

import idna
from sqlalchemy import func, or_, update
from sqlmodel import Session, select

from models import User, email_key, normalize_email_address


def _spellings(key: str) -> set[str]:
    """How a row with no key may carry this address: the domain in its `xn--`
    form or, from before #434, in Unicode."""
    local, _, domain = key.rpartition("@")
    try:
        return {key, f"{local}@{idna.decode(domain)}"}
    except idna.IDNAError:
        return {key}


def accounts_with_email(
    session: Session, email: str, *, except_user_id: Optional[UUID] = None
) -> list[User]:
    """The local accounts that carry this address, whatever its case: the one
    that holds it first, then the others from the oldest."""
    key = email_key(email)
    statement = (
        select(User)
        .where(
            User.password_hash.is_not(None),
            # The key too, never the address alone: it is what the unique
            # index compares.
            or_(
                User.email_key == key,
                func.lower(func.trim(User.email)).in_(_spellings(key)),
            ),
        )
        .order_by(User.email_key.is_(None), User.created_at, User.id)
    )
    if except_user_id is not None:
        statement = statement.where(User.id != except_user_id)
    return list(session.exec(statement).all())


def typed_address(identifier: str) -> Optional[str]:
    """The `email_key` of what was typed where an email or a username goes, or
    None when it isn't an address."""
    if "@" not in identifier:
        return None
    try:
        return email_key(normalize_email_address(identifier))
    except ValueError:
        return None


def email_taken(
    session: Session, email: str, *, except_user_id: Optional[UUID] = None
) -> bool:
    return bool(accounts_with_email(session, email, except_user_id=except_user_id))


def email_shared(user: User) -> bool:
    """An older account holds this account's address: recovery by email goes
    there, so this one needs another."""
    return bool(user.password_hash and user.email and user.email_key is None)


def claim_own_email(session: Session, user: User) -> bool:
    """Give a sharing account its own address, if the account that held it
    has since moved on. False: it is still held."""
    key = email_key(user.email)
    if session.exec(select(User.id).where(User.email_key == key)).first() is not None:
        return False
    # Only while the row still has the address read above: a change of email
    # saved meanwhile must not be left with the key of the old one.
    return session.exec(
        update(User)
        .where(User.id == user.id, User.email == user.email)
        .values(email_key=key)
        .execution_options(synchronize_session=False)
    ).rowcount == 1
