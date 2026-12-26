"""An access point uplinked to another one over the air (#580), or to a
router with an integrated one (#630): `NetworkAppliance.wireless_uplink_id`,
instead of a cable in its intrinsic uplink (port 0). The rules, once: only an
access point has one, never both a cable and the air, never a loop. A router
has none of its own, so it ends the chain."""

from typing import Mapping, Optional
from uuid import UUID

from sqlalchemy import func, or_
from sqlmodel import Session, select

from api_errors import api_error
from db_lock import hold_and_refresh, lock_row, lock_rows
from dependencies import RequestContext
from models import AP_UPLINK_PORT_NUMBER, ApplianceLink, AppliancePort, NetworkAppliance, broadcasts
from routers._scope import scoped_get


def upstream(start: Optional[UUID], uplink_of: Mapping[UUID, Optional[UUID]]) -> list[UUID]:
    """`start`, then the access points it goes through, the nearest first."""
    path: list[UUID] = []
    seen: set[UUID] = set()
    while start is not None and start not in seen:
        seen.add(start)
        path.append(start)
        start = uplink_of.get(start)
    return path


def _owner(ap: NetworkAppliance) -> dict:
    return {"tenant_id": ap.tenant_id} if ap.tenant_id is not None else {"tenant_id": None, "user_id": ap.user_id}


def hold_access_points(session: Session, ap: NetworkAppliance, uplink_id: UUID) -> None:
    """Two uplinks saved at once could close a loop neither sees: hold every
    access point of the scope before reading. An edit does it INSTEAD of
    holding its own row first, or each of the two waits for the other's.
    `uplink_id`, which may be a router with a radio (#630), is held among
    them: after them it would break the order, by id, that whatever else
    holds several appliances takes them in."""
    lock_rows(
        session, NetworkAppliance, or_(NetworkAppliance.kind == "ap", NetworkAppliance.id == uplink_id), **_owner(ap)
    )


def check_wireless_uplink(
    session: Session, ctx: RequestContext, uplink_id: Optional[UUID], *, kind: str, ap_id: Optional[UUID] = None
) -> None:
    """Refuse a wireless uplink that can't be. `ap_id` is the access point it
    is for; None = one being created, with no cable and nothing behind it.
    What it goes through is held, among the access points, and read again: a
    router's radio may be on its way off."""
    if uplink_id is None:
        return
    if uplink_id == ap_id:
        raise api_error("wireless_uplink_to_self")
    up = scoped_get(session, NetworkAppliance, uplink_id, ctx, "wireless_uplink_not_found")
    if ap_id is not None:
        hold_access_points(session, up, uplink_id)
    hold_and_refresh(session, up)
    if kind != "ap" or not broadcasts(up):
        raise api_error("wireless_uplink_ap_only")
    if ap_id is None:
        return
    uplink_of = dict(
        session.exec(
            select(NetworkAppliance.id, NetworkAppliance.wireless_uplink_id).filter_by(kind="ap", **_owner(up))
        ).all()
    )
    if ap_id in upstream(uplink_id, uplink_of):
        raise api_error("wireless_uplink_loop", name=up.name)
    if _uplink_cabled(session, ap_id):
        raise api_error("uplink_cabled")


def uplinked_to(session: Session, appliance_id: UUID) -> int:
    """How many access points are uplinked to this appliance over the air."""
    return session.exec(
        select(func.count()).select_from(NetworkAppliance).where(NetworkAppliance.wireless_uplink_id == appliance_id)
    ).one()


def _uplink_cabled(session: Session, ap_id: UUID) -> bool:
    port = select(AppliancePort.id).where(
        AppliancePort.appliance_id == ap_id, AppliancePort.number == AP_UPLINK_PORT_NUMBER
    )
    link = select(ApplianceLink.id).where(or_(ApplianceLink.port_id.in_(port), ApplianceLink.peer_port_id.in_(port)))
    return session.exec(link).first() is not None


def over_air(session: Session, *ports: AppliancePort) -> Optional[str]:
    """The name of the access point whose uplink is one of `ports` and is
    already over the air, so it takes no cable. Holds the access points it
    reads: the wireless uplink may be on its way in."""
    ids = sorted({p.appliance_id for p in ports if p.number == AP_UPLINK_PORT_NUMBER})
    for appliance_id in ids:
        lock_row(session, NetworkAppliance, appliance_id, key_share=True)
        name = session.exec(
            select(NetworkAppliance.name).where(
                NetworkAppliance.id == appliance_id,
                NetworkAppliance.kind == "ap",
                NetworkAppliance.wireless_uplink_id.is_not(None),
            )
        ).first()
        if name is not None:
            return name
    return None
