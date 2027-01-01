"""In-line devices (#749): patch panels, wall sockets, PoE injectors, surge
protectors, modems and ONTs, in the middle of a cable or of an Internet line.
What goes through one is written on the cable (`…/link/path`) or on the line
(`…/uplink`); here are the devices, and what each has going through it.
"""

from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlmodel import Session, select

from api_errors import api_error, from_value_error
from db_lock import hold_and_refresh
from db_types import ids_in
from dependencies import RequestContext, get_context, get_session, require_write
from models import (
    ApplianceLink, AppliancePort, Bond, Host, HostLink, InLineDevice, InLineDeviceCreate, InLineDeviceRead,
    InLineDeviceUpdate, InLineStep, Interface, Network, NetworkAppliance, PathStep, Site, Uplink, validate_in_line_poe,
)
from routers._in_line import COLUMN, Path, load_paths, load_used, read_path, supply
from routers._port_name import load_unnumbered_indexes
from routers._port_peer import PortPeer, interface_peer, port_peer
from routers._scope import owner_fields, scope_list, scoped_get
from site_access import everywhere

router = APIRouter(dependencies=[Depends(get_context)])


class PassLine(BaseModel):
    id: UUID
    kind: str
    carrier: Optional[str]


class InLinePass(BaseModel):
    """What goes through one position: a cable, read from `a` to `b`, or an
    Internet line, read from its port or interface (`a`) to the provider."""
    position: int
    a: PortPeer
    # Null on a line, and for an end at a site this access doesn't see (#742).
    b: Optional[PortPeer]
    uplink: Optional[PassLine]
    path: list[PathStep]
    # The end this injector powers: it takes PoE, and this is the nearest
    # supply to it.
    powers: Optional[Literal["a", "b"]]


class InLineOverview(InLineDeviceRead):
    # A position in `used` with no pass is taken by something this access
    # doesn't see.
    passes: list[InLinePass]


def _read(device: InLineDevice, used: list[int]) -> dict:
    return {**device.model_dump(), "used": used}


def _read_one(session: Session, device: InLineDevice) -> InLineDeviceRead:
    return InLineDeviceRead.model_validate(_read(device, load_used(session, [device.id])[device.id]))


@router.get("/api/in-line-devices", response_model=list[InLineDeviceRead], tags=["in-line-devices"])
def read_in_line_devices(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Every in-line device, by name, with the positions in use."""
    rows = session.exec(
        scope_list(select(InLineDevice), InLineDevice, ctx).order_by(InLineDevice.name, InLineDevice.id)
    ).all()
    used = load_used(session, [d.id for d in rows]) if rows else {}
    return [_read(d, used[d.id]) for d in rows]


@router.get("/api/in-line-devices/overview", response_model=list[InLineOverview], tags=["in-line-devices"])
def read_in_line_overview(
    device_id: Optional[UUID] = Query(None),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Every in-line device with what goes through each position in use: the
    two ends of the cable, or the Internet line and its port, and the whole
    path. `device_id` narrows it to one."""
    stmt = scope_list(select(InLineDevice), InLineDevice, ctx).order_by(InLineDevice.name, InLineDevice.id)
    if device_id is not None:
        stmt = stmt.where(InLineDevice.id == device_id)
    devices = session.exec(stmt).all()
    if device_id is not None and not devices:
        raise api_error("in_line_device_not_found")
    if not devices:
        return []

    columns = [getattr(InLineStep, name) for name in COLUMN.values()]
    steps = session.exec(everywhere(
        select(InLineStep.device_id, InLineStep.position, *columns)
        .where(ids_in(session, InLineStep.device_id, [d.id for d in devices])).order_by(InLineStep.position)
    )).all()
    passes = _Passes(session, ctx, steps) if steps else None
    used: dict[UUID, list[int]] = {d.id: [] for d in devices}
    through: dict[UUID, list[InLinePass]] = {d.id: [] for d in devices}
    for device, position, *cables in steps:
        used[device].append(position)
        if found := passes.read(device, position, *cables):
            through[device].append(found)
    return [{**_read(d, used[d.id]), "passes": through[d.id]} for d in devices]


class _Passes:
    """The cables and the lines of these steps, with their ends and their
    whole paths, in a fixed number of queries."""

    def __init__(self, session: Session, ctx: RequestContext, steps: list):
        def rows(model, *where) -> dict:
            return {x.id: x for x in session.exec(scope_list(select(model), model, ctx).where(*where)).all()}

        def named(model, ids) -> dict:
            ids = {i for i in ids if i is not None}
            return rows(model, ids_in(session, model.id, ids)) if ids else {}

        self.cables = named(ApplianceLink, (s[2] for s in steps))
        self.host_cables = named(HostLink, (s[3] for s in steps))
        self.lines = named(Uplink, (s[4] for s in steps))
        self.paths: dict[UUID, Path] = {}
        for model, found in ((ApplianceLink, self.cables), (HostLink, self.host_cables), (Uplink, self.lines)):
            self.paths |= load_paths(session, model, found)
        self.ports = named(AppliancePort, (
            *(i for c in self.cables.values() for i in (c.port_id, c.peer_port_id)),
            *(u.port_id for u in self.lines.values()),
        ))
        self.interfaces = named(Interface, (
            *(c.peer_interface_id for c in self.cables.values()),
            *(i for c in self.host_cables.values() for i in (c.interface_a_id, c.interface_b_id)),
            *(u.interface_id for u in self.lines.values()),
        ))
        self.appliances = named(NetworkAppliance, (p.appliance_id for p in self.ports.values()))
        self.rank = load_unnumbered_indexes(session, set(self.appliances)) if self.appliances else {}
        nics = self.interfaces.values()
        self.hosts = named(Host, (i.host_id for i in nics))
        self.networks = named(Network, (i.network_id for i in nics))
        self.bonds = named(Bond, (i.bond_id for i in nics))
        self.bond_devices = {
            i.represents_bond_id: i
            for i in rows(Interface, ids_in(session, Interface.represents_bond_id, self.bonds)).values()
        } if self.bonds else {}

    def _port(self, port_id: Optional[UUID]) -> Optional[PortPeer]:
        port = self.ports.get(port_id)
        appliance = self.appliances.get(port.appliance_id) if port is not None else None
        return None if appliance is None else port_peer(appliance, port, self.rank.get(port.id))

    def _interface(self, interface_id: Optional[UUID]) -> Optional[PortPeer]:
        nic = self.interfaces.get(interface_id)
        host = self.hosts.get(nic.host_id) if nic is not None else None
        if host is None:
            return None
        return interface_peer(
            nic, host, self.networks.get(nic.network_id), self.bonds.get(nic.bond_id), self.bond_devices.get(nic.bond_id),
        )

    def read(
        self, device_id: UUID, position: int, cable_id: Optional[UUID], host_cable_id: Optional[UUID],
        line_id: Optional[UUID],
    ) -> Optional[InLinePass]:
        line, b = self.lines.get(line_id), None
        if line is not None:
            a = self._port(line.port_id) or self._interface(line.interface_id)
        elif (cable := self.cables.get(cable_id)) is not None:
            a, b = self._port(cable.port_id), self._port(cable.peer_port_id) or self._interface(cable.peer_interface_id)
        elif (cable := self.host_cables.get(host_cable_id)) is not None:
            a, b = self._interface(cable.interface_a_id), self._interface(cable.interface_b_id)
        else:
            return None
        path = self.paths.get(line_id or cable_id or host_cable_id, [])
        if a is None:  # from the end that is seen
            a, b, path = b, None, path[::-1]
        if a is None:
            return None
        powers = None
        for end, peer, way in (("a", a, path), ("b", b, path[::-1])):
            if powers is None and peer is not None and peer.poe_needed is not None:
                nearest = supply(way).injector
                powers = end if nearest is not None and nearest.id == device_id else None
        return InLinePass(
            position=position, a=a, b=b, path=read_path(path), powers=powers,
            uplink=PassLine(id=line.id, kind=line.kind, carrier=line.carrier) if line is not None else None,
        )


@router.get("/api/in-line-devices/{device_id:uuid}", response_model=InLineDeviceRead, tags=["in-line-devices"])
def read_in_line_device(
    device_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return _read_one(session, scoped_get(session, InLineDevice, device_id, ctx, "in_line_device_not_found"))


@router.post("/api/in-line-devices", status_code=201, response_model=InLineDeviceRead, tags=["in-line-devices"])
def create_in_line_device(
    device: InLineDeviceCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Record a device that sits in the middle of a cable or of an Internet
    line. What passes through it is said on the cable or on the line (`path`)."""
    require_write(ctx)
    scoped_get(session, Site, device.site_id, ctx, "site_not_found")
    row = InLineDevice(**device.model_dump(), tenant_id=ctx.tenant_id, **owner_fields(ctx))
    session.add(row)
    session.commit()
    session.refresh(row)
    return _read_one(session, row)


@router.put("/api/in-line-devices/{device_id:uuid}", response_model=InLineDeviceRead, tags=["in-line-devices"])
def update_in_line_device(
    device_id: UUID,
    device: InLineDeviceUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """While something goes through it, its kind and its site stay, and it
    can't have fewer positions than the highest in use."""
    require_write(ctx)
    row = scoped_get(session, InLineDevice, device_id, ctx, "in_line_device_not_found")
    hold_and_refresh(session, row)
    changed = {k: v for k, v in device.model_dump(exclude_unset=True).items() if getattr(row, k) != v}
    if "site_id" in changed:
        scoped_get(session, Site, changed["site_id"], ctx, "site_not_found")
    used = session.exec(select(InLineStep.position).where(InLineStep.device_id == row.id)).all()
    if used and changed.keys() & {"kind", "site_id"}:
        raise api_error("in_line_in_use", name=row.name)
    if used and changed.get("positions", row.positions) < max(used):
        raise api_error("in_line_position_used", name=row.name, position=max(used))
    try:
        validate_in_line_poe(changed.get("kind", row.kind), changed.get("poe_standard", row.poe_standard))
    except ValueError as exc:
        raise from_value_error(exc)
    for key, value in changed.items():
        setattr(row, key, value)
    session.add(row)
    session.commit()
    session.refresh(row)
    return _read_one(session, row)


@router.delete("/api/in-line-devices/{device_id:uuid}", tags=["in-line-devices"])
def delete_in_line_device(
    device_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """The cables and the lines that went through it stay, without this step."""
    require_write(ctx)
    session.delete(scoped_get(session, InLineDevice, device_id, ctx, "in_line_device_not_found"))
    session.commit()
    return {"message": "In-line device deleted"}
