"""The far end of a cable as the overviews give it: an appliance's port or a
host's interface, in one shape."""

from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel

from models import AppliancePort, Bond, Host, Interface, Network, NetworkAppliance
from routers._iface_label import interface_label
from routers._poe import port_poe_needed


class PortPeer(BaseModel):
    """The far end of a port's cable: another appliance's port (the
    `appliance_*` / `port_*` keys set) or a host interface (`host_*` /
    `interface_*` / `bond_*`). One shape so the frontend schema stays a
    single object."""

    kind: Literal["appliance", "host"]
    appliance_id: Optional[UUID]
    appliance_name: Optional[str]
    appliance_kind: Optional[str]
    port_id: Optional[UUID]
    port_number: Optional[int]
    port_label: Optional[str]
    port_role: Optional[str]
    # What the far port's name needs (#519): its printed number, else its
    # media and its rank among the unnumbered ports of that media.
    port_printed_number: Optional[int]
    port_number_prefix: Optional[str]
    port_media: Optional[str]
    port_unnumbered_index: Optional[int]
    # The PoE the far port supplies (#583); null for a host interface.
    port_poe: Optional[bool]
    port_poe_standard: Optional[str]
    # The PoE the device at the far end takes over this cable: a host
    # interface's, an access point's when the cable is in its uplink, or the
    # one a switch or a router takes through that port (#634).
    poe_needed: Optional[str]
    # The far end's own type and speed (#726), the port's or the interface's.
    media: Optional[str]
    speed: Optional[str]
    host_id: Optional[UUID]
    hostname: Optional[str]
    host_kind: Optional[str]
    interface_id: Optional[UUID]
    interface: Optional[str]
    interface_ip: Optional[str]
    # `static` / `dhcp` / `none` (#134): a NULL `interface_ip` alone can't
    # tell a DHCP lease from no address at all.
    interface_addressing: Optional[str]
    # The interface is a member of this host bond; its address lives on the
    # bond's device row (`bond_ip` / `bond_addressing`), not on the member.
    bond_name: Optional[str]
    bond_ip: Optional[str]
    bond_addressing: Optional[str]


_EMPTY = dict.fromkeys(PortPeer.model_fields, None)


def port_peer(appliance: NetworkAppliance, port: AppliancePort, unnumbered_index: Optional[int]) -> PortPeer:
    return PortPeer(**{
        **_EMPTY,
        "kind": "appliance",
        "appliance_id": appliance.id,
        "appliance_name": appliance.name,
        "appliance_kind": appliance.kind,
        "port_id": port.id,
        "port_number": port.number,
        "port_label": port.label,
        "port_role": port.role,
        "port_printed_number": port.printed_number,
        "port_number_prefix": port.number_prefix,
        "port_media": port.media,
        "port_unnumbered_index": unnumbered_index,
        "port_poe": port.poe,
        "port_poe_standard": port.poe_standard,
        "poe_needed": port_poe_needed(appliance, port),
        "media": port.media,
        "speed": port.speed,
    })


def interface_peer(
    interface: Interface, host: Host, network: Optional[Network], bond: Optional[Bond], device: Optional[Interface],
) -> PortPeer:
    """`bond` and its `device` row, when the interface is a member of one."""
    return PortPeer(**{
        **_EMPTY,
        "kind": "host",
        "host_id": host.id,
        "hostname": host.hostname,
        "host_kind": host.kind,
        "interface_id": interface.id,
        "interface": interface_label(interface, network),
        "interface_ip": interface.ip,
        "interface_addressing": interface.addressing,
        "poe_needed": interface.poe_needed,
        "media": interface.media,
        "speed": interface.speed,
        "bond_name": bond.name if bond else None,
        "bond_ip": device.ip if device else None,
        "bond_addressing": device.addressing if device else None,
    })
