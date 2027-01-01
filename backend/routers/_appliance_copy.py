"""What a duplicate of an appliance (#758) takes from the original: the device
as it is made and set up, never what ties it to its place in the network.

Every column of the two tables is in exactly one of the sets below, and so is
every table that points at them (`tests/test_duplicate_appliance.py`): a new
one has to be decided here. What is copied is read and written, so a limited
token needs all of it (`token_writes.py`)."""

from __future__ import annotations

from uuid import UUID

from sqlmodel import Session, select

from dependencies import RequestContext
from models import AP_UPLINK_PORT_LABEL, AP_UPLINK_PORT_NUMBER, AppliancePort, ApplianceWifi, NetworkAppliance
from routers._scope import owner_fields

APPLIANCE_COPIED = frozenset({
    "kind", "model", "description", "managed", "poe_needed", "integrated_ap", "virtual", "panel_layout",
})
APPLIANCE_NOT_COPIED = frozenset({
    "id", "name", "site_id", "user_id", "tenant_id", "created_by_token_id", "created_at", "updated_at",
    "management_ip", "management_mac", "management_network_id", "wireless_uplink_id", "parent_host_id",
    "external_source", "external_id",
    # A cloud component's, and those are not duplicated.
    "ranges", "cloud_network_id",
})
PORT_COPIED = frozenset({
    "number", "printed_number", "number_prefix", "label", "speed", "media", "poe", "poe_standard", "poe_needed", "role",
    "untagged_vlan", "tagged_vlans", "disabled",
})
PORT_NOT_COPIED = frozenset({
    "id", "appliance_id", "user_id", "tenant_id", "created_by_token_id", "created_at", "updated_at",
    "mac", "bond_id", "bond_order",
})
# The tables that point at an appliance or at a port.
TABLES_COPIED = frozenset({"appliance_port", "appliance_wifi"})
TABLES_NOT_COPIED = frozenset({
    "appliance_address", "appliance_link", "appliance_parent", "appliance_port_bridge", "bond", "interface_wifi_ap",
    "network", "network_appliance", "overlay_member", "public_address", "uplink", "vip_appliance",
})


def copy_appliance(
    session: Session, ctx: RequestContext, original: NetworkAppliance, *, name: str, site_id: UUID, labels: bool
) -> NetworkAppliance:
    """The copy, uncommitted. The original and the site are held. What is
    stored is copied as it is, like an import does: a port from before a rule
    is not judged by it."""
    owner = {"tenant_id": ctx.tenant_id, **owner_fields(ctx)}
    db = NetworkAppliance(name=name, site_id=site_id, **owner, **{f: getattr(original, f) for f in APPLIANCE_COPIED})
    session.add(db)
    session.flush()
    # An access point's uplink (port 0) is one of them.
    for port in session.exec(select(AppliancePort).where(AppliancePort.appliance_id == original.id)).all():
        values = {f: getattr(port, f) for f in PORT_COPIED}
        if not labels:
            uplink = db.kind == "ap" and port.number == AP_UPLINK_PORT_NUMBER
            values["label"] = AP_UPLINK_PORT_LABEL if uplink else None
        session.add(AppliancePort(appliance_id=db.id, **owner, **values))
    # All of them: somebody kept to some sites who doesn't see one is refused
    # at the commit (`site_access.py`), never given a copy without it.
    for wifi_id in session.exec(select(ApplianceWifi.wifi_id).where(ApplianceWifi.appliance_id == original.id)).all():
        session.add(ApplianceWifi(appliance_id=db.id, wifi_id=wifi_id))
    return db
