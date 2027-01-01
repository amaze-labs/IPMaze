"""End-to-end encrypted Wi-Fi passwords (#351): the scope's vault.

The browser derives a key from a passphrase (Argon2id) the server never
receives, encrypts every Wi-Fi password of the scope with it (AES-GCM) and
sends the envelopes. These routes store the derivation parameters and the
verifier, and swap a scope's passwords in ONE transaction: switching
encryption on, changing the passphrase, switching it off. Only the scope's
admin, only from a browser session (`workspace_admin_session`): a token
reaches the data, never the key that guards it.

Every swap names, per Wi-Fi, the value the browser read (`old`) and the one
to store (`new`). The server refuses (409 `wifi_vault_stale`) unless the
body covers exactly the scope's Wi-Fis that have a password and every `old`
is still what is stored — so a concurrent edit is never overwritten and the
scope is never half under one key and half under another.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from api_errors import api_error, from_value_error
from audit import actor_from_ctx, record_audit, request_fields
from dependencies import (
    RequestContext,
    get_context,
    get_session,
    require_admin,
    workspace_admin_session,
)
from models import (
    WIFI_PASSWORD_STORED_MAX,
    Wifi,
    WifiVaultParams,
    _check_wifi_password,
    is_wifi_secret,
)
from routers._scope import scope_list
from routers._wifi_vault import get_vault, require_wifi_passwords, set_vault

router = APIRouter(dependencies=[Depends(get_context)], tags=["wifis"])

# Far above any real inventory; bounds what one body can make us compare.
_SWAPS_MAX = 10_000


class WifiVaultState(BaseModel):
    enabled: bool
    vault: Optional[WifiVaultParams] = None


class WifiPasswordSwap(BaseModel):
    wifi_id: UUID
    old: str = Field(max_length=WIFI_PASSWORD_STORED_MAX)
    new: str = Field(max_length=WIFI_PASSWORD_STORED_MAX)


class WifiVaultSet(BaseModel):
    vault: WifiVaultParams
    passwords: list[WifiPasswordSwap] = Field(default_factory=list, max_length=_SWAPS_MAX, fail_fast=True)


class WifiVaultDisable(BaseModel):
    passwords: list[WifiPasswordSwap] = Field(default_factory=list, max_length=_SWAPS_MAX, fail_fast=True)


def _require_vault_admin(ctx: RequestContext) -> None:
    """Personal scope: its owner. A workspace: its admin."""
    if ctx.tenant_id is not None:
        require_admin(ctx)


def _apply_swaps(
    session: Session, ctx: RequestContext, swaps: list[WifiPasswordSwap], *, encrypt: bool
) -> None:
    rows = {
        w.id: w
        for w in session.exec(scope_list(select(Wifi), Wifi, ctx)).all()
        if w.password
    }
    ids = [s.wifi_id for s in swaps]
    if len(set(ids)) != len(ids) or set(ids) != set(rows):
        raise api_error("wifi_vault_stale")
    for s in swaps:
        row = rows[s.wifi_id]
        if row.password != s.old:
            raise api_error("wifi_vault_stale")
        if encrypt != is_wifi_secret(s.new):
            raise api_error(
                "wifi_password_must_be_encrypted" if encrypt else "wifi_password_must_be_plain"
            )
        try:
            _check_wifi_password(s.new)
        except ValueError as exc:
            raise from_value_error(exc) from exc
        row.password = s.new
        session.add(row)


def _audit(session: Session, request: Request, ctx: RequestContext, action: str) -> None:
    # Workspace scope only, like every workspace-admin event; personal scope
    # has nobody else to tell.
    if ctx.tenant_id is None:
        return
    actor_user_id, actor_token_id, actor_label = actor_from_ctx(ctx)
    record_audit(
        session,
        category="security",
        action=action,
        tenant_id=ctx.tenant_id,
        actor_user_id=actor_user_id,
        actor_token_id=actor_token_id,
        actor_label=actor_label,
        **request_fields(request),
    )
    request.state.audit_handled = True


@router.get("/api/wifi-vault", response_model=WifiVaultState)
def read_wifi_vault(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Whether this scope's Wi-Fi passwords are encrypted, and what a browser
    needs to derive the key and check a passphrase (salt, Argon2id
    parameters, verifier). Readable by every caller of the scope: it is
    useless without the passphrase. Except an access kept to some sites (#742)
    that doesn't read the passwords."""
    require_wifi_passwords(ctx)
    vault = get_vault(session, ctx)
    return WifiVaultState(enabled=bool(vault), vault=vault)


@router.put(
    "/api/wifi-vault",
    response_model=WifiVaultState,
    dependencies=[Depends(workspace_admin_session)],
)
def set_wifi_vault(
    body: WifiVaultSet,
    request: Request,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Switch encryption on, or change the passphrase: store the new vault
    and every password of the scope re-encrypted under it, in one
    transaction. `old` is what the browser read (plain text when switching
    on, the previous envelope when changing), `new` the envelope."""
    _require_vault_admin(ctx)
    was_enabled = bool(get_vault(session, ctx))
    _apply_swaps(session, ctx, body.passwords, encrypt=True)
    vault = body.vault.model_dump()
    set_vault(session, ctx, vault)
    _audit(
        session, request, ctx,
        "wifi_vault.passphrase_change" if was_enabled else "wifi_vault.enable",
    )
    session.commit()
    return WifiVaultState(enabled=True, vault=vault)


@router.post(
    "/api/wifi-vault/disable",
    response_model=WifiVaultState,
    dependencies=[Depends(workspace_admin_session)],
)
def disable_wifi_vault(
    body: WifiVaultDisable,
    request: Request,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Switch encryption off: every password of the scope back in plain text
    (decrypted in the browser, `new`), the vault dropped, in one
    transaction."""
    _require_vault_admin(ctx)
    if not get_vault(session, ctx):
        raise api_error("wifi_vault_not_enabled")
    _apply_swaps(session, ctx, body.passwords, encrypt=False)
    set_vault(session, ctx, None)
    _audit(session, request, ctx, "wifi_vault.disable")
    session.commit()
    return WifiVaultState(enabled=False)


@router.post(
    "/api/wifi-vault/reset",
    response_model=WifiVaultState,
    dependencies=[Depends(workspace_admin_session)],
)
def reset_wifi_vault(
    request: Request,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """The way out of a lost passphrase: clear every Wi-Fi password of the
    scope and drop the vault. The Wi-Fis themselves stay, each with its
    security type: its password is only no longer recorded (#706)."""
    _require_vault_admin(ctx)
    if not get_vault(session, ctx):
        raise api_error("wifi_vault_not_enabled")
    for w in session.exec(scope_list(select(Wifi), Wifi, ctx)).all():
        if w.password:
            w.password = None
            session.add(w)
    set_vault(session, ctx, None)
    _audit(session, request, ctx, "wifi_vault.reset")
    session.commit()
    return WifiVaultState(enabled=False)
