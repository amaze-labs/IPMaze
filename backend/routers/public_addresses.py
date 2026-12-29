"""CRUD on PublicAddress (#610): an address or a subnet that comes in at a
site or on one of its Internet lines, and the interface, the VIP, the appliance's port
or the cloud component that has it. The rules are in `_public_addresses.py`, shared with the lists written on a
line, an interface and a VIP."""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session

from api_errors import api_error, from_value_error
from db_lock import lock_row
from dependencies import RequestContext, get_context, get_session, require_write
from models import (
    CLOUD_ADDRESS_KINDS,
    AppliancePort,
    Interface,
    NetworkAppliance,
    PublicAddress,
    PublicAddressCreate,
    PublicAddressRead,
    PublicAddressUpdate,
    Site,
    Uplink,
    Vip,
    validate_public_address_links,
)
from routers._public_addresses import Recorded, hold_places, line_of, load_recorded, store_address
from routers._scope import owner_fields, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])

_HOLDERS = {
    "interface_id": (Interface, "interface_not_found"),
    "vip_id": (Vip, "vip_not_found"),
    "port_id": (AppliancePort, "port_not_found"),
    "appliance_id": (NetworkAppliance, "appliance_not_found"),
}
_PLACES = ("site_id", "uplink_id")


def _read(r: Recorded) -> PublicAddressRead:
    return PublicAddressRead.model_validate(r.row, from_attributes=True, update={"derived_site_id": r.site_id})


def _place(session, ctx, values: dict):
    """The site or the line, in the caller's scope, and the site it is at."""
    if values["site_id"] is not None:
        return None, scoped_get(session, Site, values["site_id"], ctx, "site_not_found").id
    line = line_of(session, scoped_get(session, Uplink, values["uplink_id"], ctx, "uplink_not_found"))
    return line, line.site_id


def _hold(session, ctx, values: dict, *site_ids):
    """The place held, then who gets the address: a machine can't go away, nor
    an interface join a bond, while it is written."""
    _, site_id = _place(session, ctx, values)
    hold_places(session, [site_id, *site_ids], [values["address"]], [values["uplink_id"]])
    for field, (model, code) in _HOLDERS.items():
        if values[field] is not None:
            scoped_get(session, model, values[field], ctx, code)
            lock_row(session, model, values[field], key_share=True)
    session.expire_all()
    return _place(session, ctx, values)


def _check_holder(session, ctx, values: dict) -> None:
    for field, (model, code) in _HOLDERS.items():
        if values[field] is not None:
            holder = scoped_get(session, model, values[field], ctx, code)
            if field == "interface_id" and holder.bond_id is not None:
                raise api_error("public_address_on_bond_member")
            if field == "appliance_id" and holder.kind not in CLOUD_ADDRESS_KINDS:
                raise api_error("appliance_cloud_field", field="public_addresses", kind=holder.kind)


@router.get("/api/public-addresses", response_model=list[PublicAddressRead], tags=["public-addresses"])
def read_public_addresses(
    site_id: Optional[UUID] = Query(None),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """The recorded public addresses, the main line's first. `site_id`: the
    ones that come in at that site, on its Internet lines included."""
    if site_id is not None:
        scoped_get(session, Site, site_id, ctx, "site_not_found")
    return [_read(r) for r in load_recorded(session, ctx) if site_id is None or r.site_id == site_id]


@router.get("/api/public-addresses/{address_id}", response_model=PublicAddressRead, tags=["public-addresses"])
def read_public_address(
    address_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    scoped_get(session, PublicAddress, address_id, ctx, "public_address_not_found")
    return _read(load_recorded(session, ctx, PublicAddress.id == address_id)[0])


@router.post(
    "/api/public-addresses", status_code=201, response_model=PublicAddressRead, tags=["public-addresses"]
)
def create_public_address(
    body: PublicAddressCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Record an address or a subnet at a site (`site_id`) or on one of its
    Internet lines (`uplink_id`), and on the interface, the VIP, the port of
    an appliance or the NAT gateway, VPN gateway or load balancer
    (`appliance_id`) that has it, if any. Once per site, its lines included."""
    require_write(ctx)
    values = body.model_dump()
    line, site_id = _hold(session, ctx, values)
    _check_holder(session, ctx, values)
    row = PublicAddress(**values, tenant_id=ctx.tenant_id, **owner_fields(ctx))
    store_address(session, ctx, Recorded(row, line, site_id))
    session.commit()
    return _read(load_recorded(session, ctx, PublicAddress.id == row.id)[0])


@router.put("/api/public-addresses/{address_id}", response_model=PublicAddressRead, tags=["public-addresses"])
def update_public_address(
    address_id: UUID,
    body: PublicAddressUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """What is omitted stays. A `site_id` takes the address off its line and
    an `uplink_id` puts it on one. An `interface_id`, a `vip_id`, a `port_id`
    or an `appliance_id` moves it there from whoever has it; null = nobody."""
    require_write(ctx)
    sent = body.model_dump(exclude_unset=True)

    def merged(row: PublicAddress) -> dict:
        values = {f: getattr(row, f) for f in ("address", "description", *_PLACES, *_HOLDERS)}
        for choice in (_PLACES, _HOLDERS):
            if any(sent.get(f) is not None for f in choice):
                values.update(dict.fromkeys(choice))
        values.update(sent)
        try:
            validate_public_address_links(*(values[f] for f in (*_PLACES, *_HOLDERS)))
        except ValueError as exc:
            raise from_value_error(exc) from exc
        return values

    def current() -> Recorded:
        scoped_get(session, PublicAddress, address_id, ctx, "public_address_not_found")
        return load_recorded(session, ctx, PublicAddress.id == address_id)[0]

    while True:
        before = current()
        values = merged(before.row)
        _hold(session, ctx, values, before.site_id)
        lock_row(session, PublicAddress, address_id)
        before = current()
        if merged(before.row) == values:
            break
        # Changed by another edit meanwhile, what is held may be the wrong
        # place: nothing is written yet, start again (like `hold_interface`).
        session.rollback()

    line, site_id = _place(session, ctx, values)
    row = before.row
    changed = {f for f, v in values.items() if v != getattr(row, f)}
    if changed & _HOLDERS.keys():
        _check_holder(session, ctx, values)
    for field in changed:
        setattr(row, field, values[field])
    if changed:
        store_address(
            session, ctx, Recorded(row, line, site_id),
            moved=bool(changed & {"address", "site_id", "uplink_id"}), judged=changed != {"description"},
        )
    session.commit()
    return _read(current())


@router.delete("/api/public-addresses/{address_id}", tags=["public-addresses"])
def delete_public_address(
    address_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    session.delete(scoped_get(session, PublicAddress, address_id, ctx, "public_address_not_found"))
    session.commit()
    return {"message": "Public address deleted"}
