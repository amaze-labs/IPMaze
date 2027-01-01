"""A scope's Wi-Fi vault (#351): where it lives and the all-or-nothing rule.

The vault is a JSON column on the scope's owner — `Tenant.wifi_vault` for a
workspace, `User.wifi_vault` for personal scope — so it dies with the scope
and never with whoever switched it on. While a scope has one, every Wi-Fi
password in it is an envelope encrypted in the browser; while it has none,
none is. The server checks only the prefix: it never sees the passphrase.
"""

from typing import Optional

from sqlmodel import Session

from api_errors import api_error
from dependencies import RequestContext
from models import Tenant, User, is_wifi_secret


def _scope_owner(session: Session, ctx: RequestContext):
    if ctx.tenant_id is not None:
        return session.get(Tenant, ctx.tenant_id)
    return session.get(User, ctx.user_id)


def get_vault(session: Session, ctx: RequestContext) -> Optional[dict]:
    owner = _scope_owner(session, ctx)
    return owner.wifi_vault if owner is not None else None


def require_wifi_passwords(ctx: RequestContext) -> None:
    """403 for an access kept to some sites (#742) that doesn't read the Wi-Fi
    passwords: it doesn't write one either, not even the one in place, or
    saving would tell a right guess from a wrong one."""
    if ctx.sites is not None and not ctx.sites.wifi_passwords:
        raise api_error("wifi_passwords_hidden")


def set_vault(session: Session, ctx: RequestContext, vault: Optional[dict]) -> None:
    owner = _scope_owner(session, ctx)
    owner.wifi_vault = vault
    session.add(owner)


def assert_password_fits_scope(password: Optional[str], vault: Optional[dict]) -> None:
    """422 unless a (non-empty) password matches the scope: an envelope
    where the scope is encrypted, plain text where it is not."""
    if not password:
        return
    if vault and not is_wifi_secret(password):
        raise api_error("wifi_password_must_be_encrypted")
    if not vault and is_wifi_secret(password):
        raise api_error("wifi_password_must_be_plain")
