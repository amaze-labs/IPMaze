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
from db_lock import lock_row
from routers._iface_wifi import network_wifi_links, set_interface_aps, set_wifi_networks, wifi_network_ids
from routers._scope import owner_fields, scope_list, scoped_get
from routers._wifi_vault import assert_password_fits_scope, get_vault, require_wifi_passwords

router = APIRouter(dependencies=[Depends(get_context)])


def _read(wifi: Wifi, network_ids: list[UUID]) -> WifiRead:
    """The row as the API reads it, with the networks it is on (#576)."""
    return WifiRead.model_validate(wifi, update={"network_ids": network_ids})


@router.post("/api/wifis", status_code=201, response_model=WifiRead, tags=["wifis"])
def create_wifi(
    wifi: WifiCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    if wifi.password is not None:
        require_wifi_passwords(ctx)
    # All or nothing (#351): an encrypted scope takes only envelopes, a
    # plain one only plain text — whatever client sends it.
    assert_password_fits_scope(wifi.password, get_vault(session, ctx))
    db_wifi = Wifi(
        **wifi.model_dump(exclude={"network_ids"}), tenant_id=ctx.tenant_id, **owner_fields(ctx)
    )
    session.add(db_wifi)
    session.flush()
    if wifi.network_ids:
        set_wifi_networks(session, ctx, db_wifi, wifi.network_ids)
    session.commit()
    session.refresh(db_wifi)
    return _read(db_wifi, wifi_network_ids(session, db_wifi.id))


@router.put("/api/wifis/{wifi_id:uuid}", response_model=WifiRead, tags=["wifis"])
def update_wifi(
    wifi_id: UUID,
    wifi: WifiUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """`network_ids` replaces the networks it is on, omitted keeps them. A
    network can't be taken away while an interface is on this Wi-Fi through
    it (409 `wifi_network_interface`)."""
    require_write(ctx)
    wifi_db = scoped_get(session, Wifi, wifi_id, ctx, "wifi_not_found")
    changes = wifi.model_dump(exclude_unset=True)
    network_ids = changes.pop("network_ids", None)
    if "password" in changes:
        require_wifi_passwords(ctx)
        assert_password_fits_scope(changes["password"], get_vault(session, ctx))

    for key, value in changes.items():
        setattr(wifi_db, key, value)

    # Password/security coherence has to be checked on the MERGED row:
    # `WifiUpdate` is partial, so clearing the security type arrives as a
    # request that says nothing about the password. A row already stored in
    # the contradictory state therefore fails on its next edit — that is
    # deliberate, it is the only prompt to fix it (the scheme cannot be
    # inferred from a stored passphrase).
    try:
        validate_wifi_password_security(wifi_db.password, wifi_db.security)
    except ValueError as exc:
        session.rollback()
        raise from_value_error(exc) from exc

    session.add(wifi_db)
    if network_ids is not None:
        set_wifi_networks(session, ctx, wifi_db, network_ids)
    session.commit()
    session.refresh(wifi_db)
    return _read(wifi_db, wifi_network_ids(session, wifi_db.id))


@router.get("/api/wifis", response_model=list[WifiRead], tags=["wifis"])
def read_wifis(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    statement = scope_list(select(Wifi), Wifi, ctx)
    _, networks_of = network_wifi_links(session, ctx)
    return [_read(w, networks_of[w.id]) for w in session.exec(statement).all()]


@router.get("/api/wifis/{wifi_id:uuid}", response_model=WifiRead, tags=["wifis"])
def read_wifi(
    wifi_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    wifi = scoped_get(session, Wifi, wifi_id, ctx, "wifi_not_found")
    return _read(wifi, wifi_network_ids(session, wifi.id))


@router.delete("/api/wifis/{wifi_id:uuid}", tags=["wifis"])
def delete_wifi(
    wifi_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Never a 409: its links to networks go with it (FK cascade), the
    networks stay. The interfaces on it lose their
    wireless connection (#204): the FK clears `wifi_id`, the AP
    set goes with it here so no row is left joining an AP of no Wi-Fi."""
    require_write(ctx)
    wifi_db = scoped_get(session, Wifi, wifi_id, ctx, "wifi_not_found")
    lock_row(session, Wifi, wifi_id)  # an interface joining it is either done or refused
    for iface in session.exec(select(Interface).where(Interface.wifi_id == wifi_db.id)).all():
        iface.wifi_id = None
        set_interface_aps(session, iface.id, [])
        session.add(iface)

    session.delete(wifi_db)
    session.commit()
    return {"detail": "Wifi deleted successfully"}
