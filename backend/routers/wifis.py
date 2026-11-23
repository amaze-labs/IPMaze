from uuid import UUID

from fastapi import APIRouter, Depends
from api_errors import from_value_error
from sqlmodel import Session, select

from models import (
    Interface,
    Wifi,
    WifiCreate,
    WifiRead,
    WifiUpdate,
    validate_wifi_password_security,
)
from dependencies import get_session, get_context, require_write, RequestContext
from routers._iface_wifi import set_interface_aps
from routers._scope import owner_fields, scope_list, scoped_get
from routers._wifi_vault import assert_password_fits_scope, get_vault

router = APIRouter(dependencies=[Depends(get_context)])


@router.post("/api/wifis", status_code=201, response_model=WifiRead, tags=["wifis"])
def create_wifi(
    wifi: WifiCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    # All or nothing (#351): an encrypted scope takes only envelopes, a
    # plain one only plain text — whatever client sends it.
    assert_password_fits_scope(wifi.password, get_vault(session, ctx))
    db_wifi = Wifi(
        **wifi.model_dump(), tenant_id=ctx.tenant_id, **owner_fields(ctx)
    )
    session.add(db_wifi)
    session.commit()
    session.refresh(db_wifi)
    return db_wifi


@router.put("/api/wifis/{wifi_id:uuid}", response_model=WifiRead, tags=["wifis"])
def update_wifi(
    wifi_id: UUID,
    wifi: WifiUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    wifi_db = scoped_get(session, Wifi, wifi_id, ctx, "wifi_not_found")
    changes = wifi.model_dump(exclude_unset=True)
    if "password" in changes:
        assert_password_fits_scope(changes["password"], get_vault(session, ctx))

    for key, value in changes.items():
        setattr(wifi_db, key, value)

    # Password/security coherence has to be checked on the MERGED row:
    # `WifiUpdate` is partial, so clearing one of the two arrives as a
    # request that says nothing about the other. A row already stored in
    # the contradictory state therefore fails on its next edit — that is
    # deliberate, it is the only prompt to fix it (the scheme cannot be
    # inferred from a stored passphrase).
    try:
        validate_wifi_password_security(wifi_db.password, wifi_db.security)
    except ValueError as exc:
        session.rollback()
        raise from_value_error(exc) from exc

    session.add(wifi_db)
    session.commit()
    session.refresh(wifi_db)
    return wifi_db


@router.get("/api/wifis", response_model=list[WifiRead], tags=["wifis"])
def read_wifis(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    statement = scope_list(select(Wifi), Wifi, ctx)
    return session.exec(statement).all()


@router.get("/api/wifis/{wifi_id:uuid}", response_model=WifiRead, tags=["wifis"])
def read_wifi(
    wifi_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return scoped_get(session, Wifi, wifi_id, ctx, "wifi_not_found")


@router.delete("/api/wifis/{wifi_id:uuid}", tags=["wifis"])
def delete_wifi(
    wifi_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level FK action: any Network referencing this Wifi has its
    `wifi_id` reset to NULL. No 409 anymore. The interfaces on it lose their
    wireless connection (#204): the FK clears `wifi_id`, the AP
    set goes with it here so no row is left joining an AP of no Wi-Fi."""
    require_write(ctx)
    wifi_db = scoped_get(session, Wifi, wifi_id, ctx, "wifi_not_found")
    for iface in session.exec(select(Interface).where(Interface.wifi_id == wifi_db.id)).all():
        iface.wifi_id = None
        set_interface_aps(session, iface.id, [])
        session.add(iface)

    session.delete(wifi_db)
    session.commit()
    return {"detail": "Wifi deleted successfully"}
