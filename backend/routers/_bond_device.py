"""A host bond's device interface (`bond0`) lives and dies with its bond, not
with the network it is on: `interface.network_id` cascades, so a delete that
takes networks away calls this first (#557)."""

from typing import Iterable
from uuid import UUID

from sqlmodel import Session, select

from db_types import ids_in
from models import Interface


def keep_bond_devices(session: Session, network_ids: Iterable[UUID]) -> None:
    """Take the bond devices off these networks, address included."""
    for dev in session.exec(
        select(Interface).where(
            ids_in(session, Interface.network_id, network_ids),
            Interface.represents_bond_id.is_not(None),
        )
    ).all():
        dev.network_id = None
        dev.ip = None
        dev.addressing = "none"
        session.add(dev)
    session.flush()
