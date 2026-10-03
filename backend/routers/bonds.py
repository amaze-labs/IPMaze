"""
CRUD for bonds (link aggregation / LAG) and a bond-to-bond wiring helper.

A bond groups members that are EITHER appliance ports (of ONE appliance) OR
host interfaces (of ONE host). Membership is the nullable `bond_id` FK on the
member rows; cabling stays per-member (ApplianceLink is unchanged).

Scope/ownership follow the shared rules (routers/_scope.py): reads via
`scope_list`, single rows via `scoped_get` / `ctx_owns`, writes call
`require_write` and stamp `owner_fields(ctx)` + `tenant_id`.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import or_
from sqlmodel import Session, select

from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    ApplianceLink,
    ApplianceLinkRead,
    AppliancePort,
    Bond,
    BondCreate,
    BondRead,
    BondUpdate,
    Host,
    Interface,
    NetworkAppliance,
)
from routers._iface_wifi import interface_on_wifi
from routers._ip_validation import validate_interface_placement
from routers._scope import ctx_owns, owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


# ---------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------

def _members(session: Session, bond: Bond) -> list:
    """Member rows of a bond in BOND ORDER: the `bond_order` position stamped
    at create/update (0 = first; for active-backup that's the primary, the
    rest is the failover order). Rows bonded before the column existed have
    NULL and sort last, by port number / (name, ip) as before. The order
    drives the member_ids in BondRead and deterministic pairing in /connect."""
    if bond.appliance_id is not None:
        return list(
            session.exec(
                select(AppliancePort)
                .where(AppliancePort.bond_id == bond.id)
                .order_by(
                    AppliancePort.bond_order.asc().nulls_last(),
                    AppliancePort.number,
                )
            ).all()
        )
    return list(
        session.exec(
            select(Interface)
            .where(Interface.bond_id == bond.id)
            .order_by(
                Interface.bond_order.asc().nulls_last(),
                Interface.name,
                Interface.ip,
            )
        ).all()
    )


def _set_members(session: Session, bond: Bond, members: list) -> None:
    """Attach `members` to `bond` in list order (position = bond_order)."""
    for i, m in enumerate(members):
        m.bond_id = bond.id
        m.bond_order = i
        session.add(m)


def _unset_member(session: Session, m) -> None:
    """Detach a member: clear both the FK and its position."""
    m.bond_id = None
    m.bond_order = None
    session.add(m)


def _device(session: Session, bond: Bond) -> Optional[Interface]:
    """The bond's device interface (`bond0`) — the Interface row with
    `represents_bond_id == bond.id`. None for appliance bonds and for host
    bonds created before the device row existed (materialised on their
    next update, see `_ensure_device`)."""
    if bond.host_id is None:
        return None
    return session.exec(
        select(Interface).where(Interface.represents_bond_id == bond.id)
    ).first()


def _ensure_device(
    session: Session,
    ctx: RequestContext,
    bond: Bond,
    network_id: Optional[UUID],
    ip: Optional[str],
) -> Interface:
    """Create-or-update the device interface of a HOST bond so it carries
    `(network_id, ip)` and the bond's name. Placement rules are the same
    as for any interface (no network ⇒ no IP, subnet/reserved checks,
    cross-table uniqueness) via the shared helper — the device is excluded
    from the collision check so an unchanged IP never collides with
    itself. Validation runs BEFORE any row is touched."""
    dev = _device(session, bond)
    # A bond's addressing follows its IP: the bond endpoints expose
    # `(network_id, ip)` and nothing else, so there is no third state to
    # express here — an IP-less bond device is addressless, not "static with
    # a missing address".
    addressing = "static" if ip is not None else "none"
    validate_interface_placement(
        session, ctx, network_id, ip,
        exclude_interface_id=dev.id if dev is not None else None,
        addressing=addressing,
    )
    if dev is None:
        dev = Interface(
            name=bond.name,
            host_id=bond.host_id,
            network_id=network_id,
            ip=ip,
            addressing=addressing,
            represents_bond_id=bond.id,
            tenant_id=ctx.tenant_id,
            **owner_fields(ctx),
        )
    else:
        dev.name = bond.name
        dev.network_id = network_id
        dev.ip = ip
        dev.addressing = addressing
    session.add(dev)
    return dev


def backfill_bond_devices(session: Session) -> int:
    """Give every HOST bond that has no device interface one (IP-less, named
    after the bond, owned like the bond). Runs at startup, after migrations,
    so bonds created before device interfaces existed become bridge targets
    (vmbr1 → bond0) immediately — not on their next edit. Idempotent;
    returns how many rows were created."""
    with_device = select(Interface.represents_bond_id).where(
        Interface.represents_bond_id.is_not(None)
    )
    orphans = session.exec(
        select(Bond).where(
            Bond.host_id.is_not(None), Bond.id.not_in(with_device)
        )
    ).all()
    for bond in orphans:
        session.add(
            Interface(
                name=bond.name,
                host_id=bond.host_id,
                represents_bond_id=bond.id,
                user_id=bond.user_id,
                tenant_id=bond.tenant_id,
                created_by_token_id=bond.created_by_token_id,
            )
        )
    if orphans:
        session.commit()
    return len(orphans)


def _reject_ip_on_appliance_bond(bond_or_payload, data: dict) -> None:
    if bond_or_payload.appliance_id is not None and (
        data.get("network_id") is not None or data.get("ip") is not None
    ):
        raise HTTPException(
            status_code=422,
            detail="Only host bonds carry a network / IP (appliance ports have none)",
        )


def _serialize_bond(session: Session, bond: Bond) -> dict:
    dev = _device(session, bond)
    return {
        "id": bond.id,
        "name": bond.name,
        "mode": bond.mode,
        "appliance_id": bond.appliance_id,
        "host_id": bond.host_id,
        "user_id": bond.user_id,
        "tenant_id": bond.tenant_id,
        "created_by_token_id": bond.created_by_token_id,
        "member_ids": [m.id for m in _members(session, bond)],
        "interface_id": dev.id if dev is not None else None,
        "network_id": dev.network_id if dev is not None else None,
        "ip": dev.ip if dev is not None else None,
        "created_at": bond.created_at,
        "updated_at": bond.updated_at,
    }


def _collect_members(
    session: Session, ctx: RequestContext, bond: Bond, member_ids: list[UUID]
) -> list:
    """Resolve + validate member ids against the bond's parent. Every member
    must belong to THAT appliance/host and be in scope; mixed types or
    foreign-parent members are 422. Deduplicated, order preserved."""
    objs = []
    for mid in dict.fromkeys(member_ids):  # dedup, keep order
        if bond.appliance_id is not None:
            m = session.get(AppliancePort, mid)
            if m is None or m.appliance_id != bond.appliance_id:
                raise HTTPException(
                    status_code=422,
                    detail=f"Member {mid} is not a port of this appliance",
                )
        else:
            m = session.get(Interface, mid)
            if m is None or m.host_id != bond.host_id:
                raise HTTPException(
                    status_code=422,
                    detail=f"Member {mid} is not an interface of this host",
                )
        if not ctx_owns(m, ctx):
            raise HTTPException(
                status_code=422, detail=f"Member {mid} is not in scope"
            )
        if getattr(m, "represents_bond_id", None) is not None:
            raise HTTPException(
                status_code=422,
                detail=f"Member {mid} is a bond's own interface and can't be bonded",
            )
        if getattr(m, "wifi_id", None) is not None:
            raise HTTPException(
                status_code=422,
                detail=f"Member {mid} is on a Wi-Fi: a bond's members are cabled",
            )
        objs.append(m)
    return objs


def _port_is_linked(session: Session, port_id: UUID) -> bool:
    return (
        session.exec(
            select(ApplianceLink).where(
                or_(
                    ApplianceLink.port_id == port_id,
                    ApplianceLink.peer_port_id == port_id,
                )
            )
        ).first()
        is not None
    )


def _interface_is_linked(session: Session, interface_id: UUID) -> bool:
    if interface_on_wifi(session, interface_id):
        return True
    return (
        session.exec(
            select(ApplianceLink).where(
                ApplianceLink.peer_interface_id == interface_id
            )
        ).first()
        is not None
    )


def _member_is_linked(session: Session, member, kind: str) -> bool:
    return (
        _port_is_linked(session, member.id)
        if kind == "appliance"
        else _interface_is_linked(session, member.id)
    )


# ---------------------------------------------------------------------
# Bond CRUD
# ---------------------------------------------------------------------

@router.post("/api/bonds", status_code=201, response_model=BondRead, tags=["bonds"])
def create_bond(
    payload: BondCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    # Exactly-one parent is enforced by the model; here we check scope.
    if payload.appliance_id is not None:
        scoped_get(session, NetworkAppliance, payload.appliance_id, ctx, "Appliance not found")
    else:
        scoped_get(session, Host, payload.host_id, ctx, "Host not found")
    _reject_ip_on_appliance_bond(payload, {"network_id": payload.network_id, "ip": payload.ip})
    # Fail on a bad / taken IP before anything is written.
    if payload.host_id is not None:
        validate_interface_placement(
            session, ctx, payload.network_id, payload.ip,
            addressing="static" if payload.ip is not None else "none",
        )

    bond = Bond(
        name=payload.name,
        mode=payload.mode,
        appliance_id=payload.appliance_id,
        host_id=payload.host_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
    )
    session.add(bond)
    session.flush()  # populate bond.id

    # A host bond always gets its device interface — even with no IP, so it
    # can be the target of a bridge (vmbr0 → bond0) straight away.
    if bond.host_id is not None:
        _ensure_device(session, ctx, bond, payload.network_id, payload.ip)

    members = _collect_members(session, ctx, bond, payload.member_ids)
    _set_members(session, bond, members)

    session.commit()
    session.refresh(bond)
    return _serialize_bond(session, bond)


@router.get("/api/bonds", response_model=list[BondRead], tags=["bonds"])
def read_bonds(
    appliance_id: Optional[UUID] = Query(default=None),
    host_id: Optional[UUID] = Query(default=None),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    stmt = scope_list(select(Bond), Bond, ctx)
    if appliance_id is not None:
        stmt = stmt.where(Bond.appliance_id == appliance_id)
    if host_id is not None:
        stmt = stmt.where(Bond.host_id == host_id)
    bonds = session.exec(stmt).all()
    return [_serialize_bond(session, b) for b in bonds]


@router.get("/api/bonds/{bond_id}", response_model=BondRead, tags=["bonds"])
def read_bond(
    bond_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    bond = scoped_get(session, Bond, bond_id, ctx, "Bond not found")
    return _serialize_bond(session, bond)


@router.put("/api/bonds/{bond_id}", response_model=BondRead, tags=["bonds"])
def update_bond(
    bond_id: UUID,
    payload: BondUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    bond = scoped_get(session, Bond, bond_id, ctx, "Bond not found")

    data = payload.model_dump(exclude_unset=True)
    new_member_ids = data.pop("member_ids", None)
    _reject_ip_on_appliance_bond(bond, data)

    if "name" in data:
        bond.name = data["name"]
    if "mode" in data:
        bond.mode = data["mode"]

    # Host bonds: keep the device interface in step. Touching network/ip
    # rewrites it; a rename propagates; and a bond from before the device
    # row existed gets one on its first update (with whatever was sent).
    if bond.host_id is not None:
        dev = _device(session, bond)
        touches_device = dev is None or "name" in data or "network_id" in data or "ip" in data
        if touches_device:
            final_network_id = data.get(
                "network_id", dev.network_id if dev is not None else None
            )
            final_ip = data.get("ip", dev.ip if dev is not None else None)
            _ensure_device(session, ctx, bond, final_network_id, final_ip)

    # Replace membership: detach the removed, (re)attach the new list in the
    # given order — a PUT with member_ids is also how a bond is reordered.
    if new_member_ids is not None:
        new_objs = _collect_members(session, ctx, bond, new_member_ids)
        keep = {m.id for m in new_objs}
        for m in _members(session, bond):
            if m.id not in keep:
                _unset_member(session, m)
        _set_members(session, bond, new_objs)

    session.add(bond)
    session.commit()
    session.refresh(bond)
    return _serialize_bond(session, bond)


@router.delete("/api/bonds/{bond_id}", tags=["bonds"])
def delete_bond(
    bond_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Ungroup members (clear bond_id), drop the bond's device interface
    (host bonds), then delete the bond. Physical links on the members are
    untouched."""
    require_write(ctx)
    bond = scoped_get(session, Bond, bond_id, ctx, "Bond not found")
    for m in _members(session, bond):
        _unset_member(session, m)
    dev = _device(session, bond)
    if dev is not None:
        session.delete(dev)
        # Flush now so the device DELETE runs before the bond's — otherwise
        # the FK cascade removes the row first and SQLAlchemy's own DELETE
        # matches nothing (SAWarning "expected to delete 1 row").
        session.flush()
    session.delete(bond)
    session.commit()
    return {"message": "Bond deleted"}


# ---------------------------------------------------------------------
# Bond-to-bond wiring helper
# ---------------------------------------------------------------------

class BondConnectRequest(BaseModel):
    """Body of POST /api/bonds/{id}/connect. A typed model (instead of a
    raw dict) so FastAPI documents and validates the field — unknown keys
    are rejected at the schema layer, a malformed UUID 422s before the
    handler runs."""
    peer_bond_id: UUID


@router.post("/api/bonds/{bond_id}/connect", tags=["bonds"])
def connect_bonds(
    bond_id: UUID,
    payload: BondConnectRequest,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Cable the members of two bonds pairwise (deterministic order). At least
    one bond must be an appliance bond (a link always needs a port).

    Pairs are skipped when either endpoint is already cabled; if the bonds have
    different member counts, the surplus members are reported as unpaired.
    Returns { created: [ApplianceLinkRead], skipped: [...] }."""
    require_write(ctx)

    peer_id = payload.peer_bond_id
    if peer_id == bond_id:
        raise HTTPException(status_code=422, detail="A bond can't connect to itself")

    bond = scoped_get(session, Bond, bond_id, ctx, "Bond not found")
    peer = scoped_get(session, Bond, peer_id, ctx, "Peer bond not found")

    a_kind = "appliance" if bond.appliance_id is not None else "host"
    b_kind = "appliance" if peer.appliance_id is not None else "host"
    if a_kind == "host" and b_kind == "host":
        raise HTTPException(
            status_code=422, detail="A connection must involve an appliance"
        )

    a_members = _members(session, bond)
    b_members = _members(session, peer)
    n = min(len(a_members), len(b_members))

    created = []
    skipped = []

    for i in range(n):
        a, b = a_members[i], b_members[i]
        a_busy = _member_is_linked(session, a, a_kind)
        b_busy = _member_is_linked(session, b, b_kind)
        if a_busy or b_busy:
            skipped.append(
                {
                    "reason": "endpoint already connected",
                    "a_member_id": str(a.id),
                    "b_member_id": str(b.id),
                }
            )
            continue

        # Build the link. The appliance side is always `port_id`.
        if a_kind == "appliance" and b_kind == "appliance":
            link = ApplianceLink(port_id=a.id, peer_port_id=b.id)
        elif a_kind == "appliance":  # b is host
            link = ApplianceLink(port_id=a.id, peer_interface_id=b.id)
        else:  # a is host, b is appliance
            link = ApplianceLink(port_id=b.id, peer_interface_id=a.id)
        link.tenant_id = ctx.tenant_id
        for k, v in owner_fields(ctx).items():
            setattr(link, k, v)
        session.add(link)
        created.append(link)

    # Surplus members on the longer side have no peer.
    for m in a_members[n:]:
        skipped.append({"reason": "no peer", "a_member_id": str(m.id)})
    for m in b_members[n:]:
        skipped.append({"reason": "no peer", "b_member_id": str(m.id)})

    session.commit()
    for link in created:
        session.refresh(link)

    return {
        "created": [
            ApplianceLinkRead.model_validate(link, from_attributes=True)
            for link in created
        ],
        "skipped": skipped,
    }
