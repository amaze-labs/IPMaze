"""What a limited token may change (#688).

The table of every route that writes, and what each field of its body belongs
to. It is checked when the token is resolved, before the route runs, so a
refused request changes nothing. A route, a field or a query parameter that
isn't here is closed (`tests/test_token_writes.py` names what is missing).
Spec: `docs/superpowers/specs/2026-12-28-limited-write-tokens-design.md`.

A field counts because it was sent, not because it differs: "nothing would
change" would tell the value.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Any, Callable, Iterable, Iterator, Mapping, Optional
from uuid import UUID

from pydantic import TypeAdapter, ValidationError
from sqlmodel import Session, select

from token_limits import ROUTES, SHAPES, Limits, alias_of, apply_shape, apply_shaped, is_public

PUBLIC_ADDRESSES = "lines.public_addresses"
# In a refusal, a name the caller sent.
_NAME_MAX = 64


@dataclass(frozen=True)
class Field:
    needs: tuple[str, ...]  # what the token must write
    # What it must read: the route copies it where the token may read it.
    reads: tuple[str, ...] = ()
    # What an answer shows this field with, when that isn't `needs[0]`.
    seen_with: tuple[str, ...] = ()
    address: bool = False  # a public one is a public address
    flag: bool = False  # false takes away what true says
    fields: Optional[dict[str, "Field"]] = None  # of the object, or of a list's objects

    def hidden(self, limits: Limits) -> bool:
        return bool(limits.missing(self.seen_with or self.needs[:1]))


@dataclass(frozen=True)
class Write:
    # A property to write ("ports.links"), or "ports:create" / "ports:delete".
    needs: tuple[str, ...] = ()
    fields: dict[str, Field] = field(default_factory=dict)
    reads: tuple[str, ...] = ()
    # Of the record the route answers with; None = a fixed sentence, or nothing.
    shape: Optional[str] = None
    # What the token must read to be told more than the id.
    shown: tuple[str, ...] = ()
    # Fields that are emptied when they are left out.
    whole: tuple[str, ...] = ()
    # The property that names the record, and its id in the path.
    named: Optional[tuple[str, str]] = None
    query: tuple[str, ...] = ()  # says how, never what

    @property
    def creates(self) -> bool:
        return self.named is None and not self.whole


def w(*needs: str, **more: Any) -> Field:
    return Field(needs, **more)


def ip(*needs: str) -> Field:
    return Field(needs, address=True)


FREE = Field(())  # an id the caller knows, or a flag that tells nothing


def own(area: str, fields: str) -> dict[str, Field]:
    """Fields called like their property."""
    return {f: w(f"{area}.{f}") for f in fields.split()}


def _also(fields: dict[str, Field], **needs: str) -> dict[str, Field]:
    """`fields`, where changing one also drops something of the same record."""
    return {**fields, **{f: replace(fields[f], needs=(*fields[f].needs, *also.split())) for f, also in needs.items()}}


def _drop(fields: dict[str, Field], *names: str) -> dict[str, Field]:
    return {f: spec for f, spec in fields.items() if f not in names}


# ------------------------------------------------------------------- fields

_EXTERNAL = "external_source external_id"
_GATEWAY = "networks.gateway"

_SITE = {
    **own("sites", "name description latitude longitude image_base64 icon_emoji download_mbps"
          " upload_mbps speedtest_expected cloud region zone color"),
    "public_subnet": w(PUBLIC_ADDRESSES),
}
_NETWORK = {
    **own("networks", f"kind description vlan site_id wifi_ids {_EXTERNAL}"),
    **{f: ip(f"networks.{f}") for f in ("subnet", "gateway", "dhcp_start", "dhcp_end", "dhcp_dns")},
    "wifi_id": w("networks.wifi_ids"),
    "cloud_network_id": w("networks.cloud_network_id"),
    "way_out_id": w("networks.way_out_id"),
    "no_way_out": w("networks.way_out_id", flag=True),
    "scan_ignores_pool": w("scans.ignored"),
}
_BRIDGES = "interfaces.bridged_to_interface_id"
# A node that changes cluster leaves the placements it no longer fits, and
# whatever leaves a placement leaves its bridges (`routers/_ha.py`).
_NODE_MOVES = f"hosts.parent_host_id hosts.parent_host_ids appliances.parent_host_ids {_BRIDGES}"
_HOST = {
    **own("hosts", "hostname description ssh_options kind role cluster_id parent_host_id parent_host_ids"
          f" {_EXTERNAL}"),
    # Alone, it is the whole placement.
    "parent_host_id": w("hosts.parent_host_id", "hosts.parent_host_ids"),
    "label_ids": w("hosts.labels"),
}
_INTERFACE = {
    **own("interfaces", "mac name tagged addressing poe_needed media speed network_id host_id"
          " bridged_to_interface_id wifi_id wifi_ap_ids"),
    "ip": ip("interfaces.ip"),
    "wifi_ap_id": w("interfaces.wifi_ap_ids"),
    "public_addresses": w(PUBLIC_ADDRESSES, "lines.interface_id"),
}
# A host's first one, saved with it (#742).
_FIRST_INTERFACE = _drop(_INTERFACE, "host_id", "bridged_to_interface_id")
_APPLIANCE = {
    **own("appliances", "kind name model description management_mac managed poe_needed"
          f" wireless_uplink_id virtual integrated_ap site_id wifi_ids parent_host_ids {_EXTERNAL} panel_layout"
          " cloud_network_id"),
    "ranges": ip("appliances.ranges"),
    "public_addresses": w(PUBLIC_ADDRESSES, "lines.appliance_id", seen_with=(PUBLIC_ADDRESSES, "lines.appliance_id")),
    "way_out_network_ids": w("networks.way_out_id"),
    "subnet_ids": w("networks.cloud_network_id"),
    "management_ip": ip("appliances.management_ip"),
    "management_network_id": w("appliances.network_ids"),
    "management_record_as_gateway": w(_GATEWAY),
    "parent_host_id": w("appliances.parent_host_ids"),
    "addresses": w("appliances.addresses", fields={
        "network_id": w("appliances.network_ids"),
        "ip": ip("appliances.addresses"),
        "port_id": w("appliances.addresses", seen_with=("ports",)),
        "record_as_gateway": w(_GATEWAY),
    }),
}
_PORT_DEFAULTS = own("ports", "speed media poe poe_standard")
_PORT = {
    # One property with the number (#636): clearing that clears it too.
    "number_prefix": w("ports.printed_number"),
    **own("ports", "number printed_number label poe_needed role mac untagged_vlan tagged_vlans"),
    **_PORT_DEFAULTS,
    "bridge_interface_ids": w("interfaces.bridged_to_interface_id"),
}
# `routers/_appliance_copy.py`, the site and the Wi-Fis with it.
_DUPLICATED = tuple(f"{area}.{p}" for area, props in (
    ("appliances", "kind model description managed poe_needed integrated_ap virtual panel_layout site_id wifi_ids"),
    ("ports", "number printed_number label speed media poe poe_standard poe_needed role untagged_vlan tagged_vlans"),
) for p in props.split())
_LINE = {
    **own("lines", "kind role carrier download_mbps upload_mbps public_addresses"),
    "public_address": w(PUBLIC_ADDRESSES),
}
# A path replaces the one there, which the token must see (#749).
_STEP = {"device_id": FREE, "position": FREE}
_SEES_PATH = ("in_line", "in_line.positions")
_CABLE_PATH = {"path": w("ports.links", reads=_SEES_PATH, fields=_STEP)}
_PATH = Write(
    ("ports.links",), _CABLE_PATH, reads=("ports.links",), shape="PathRead", shown=("ports.links", "in_line"),
    whole=("path",),
)
_IN_LINE = own("in_line", "kind name site_id model description positions poe_standard")
_LINE_WHOLE = ("role", "carrier", "download_mbps", "upload_mbps")
_BONDS = ("interfaces.bond", "ports.bond")
_BOND = {
    "name": w("interfaces.name", *_BONDS, seen_with=("interfaces.name", *_BONDS)),
    "mode": w(*_BONDS, seen_with=_BONDS),
    "member_ids": w(*_BONDS, seen_with=_BONDS),
    "network_id": w("interfaces.network_id"),
    "ip": ip("interfaces.ip"),
}
_LABEL = own("groups", "name description")
_CLUSTER = {
    **_LABEL,
    "host_ids": w("hosts.cluster_id", *_NODE_MOVES.split()),
    "vip_ids": w("vips.cluster_id"),
}
_WIFI = own("wifis", "ssid description password band security network_ids")
_VIP = {
    **own("vips", f"hostname description mac cluster_id network_id appliance_ids {_EXTERNAL}"),
    "ip": ip("vips.ip"),
    "public_addresses": w(PUBLIC_ADDRESSES, "lines.interface_id"),
}
_RESERVATION = {**own("reservations", "note network_id"), "ip": ip("reservations.ip")}
_PUBLIC_ADDRESS = {
    "address": w(PUBLIC_ADDRESSES),
    "description": w("lines.description"),
    "site_id": w(PUBLIC_ADDRESSES, seen_with=("lines.site_id",)),
    "uplink_id": w(PUBLIC_ADDRESSES),
    "interface_id": w("lines.interface_id"),
    "vip_id": w("lines.interface_id"),
    "port_id": w("lines.port_id"),
    "appliance_id": w("lines.appliance_id"),
}
_PAGE = own("pages", "title body")
_OVERLAY = {
    **own("overlays", f"name provider topology description {_EXTERNAL}"),
    # The range of a mesh is a network of its own.
    "subnet": ip("overlays.subnet", "networks.subnet", "networks:create"),
    # The overlay takes the network's subnet as its own.
    "network_id": w("overlays.network_id", reads=("networks.subnet",)),
}
_MEMBER = {
    **own("overlays", f"connected last_seen client_version {_EXTERNAL}"),
    "name": w("overlays.member_name"),
    "kind": w("overlays.member_kind"),
    "overlay_ip": ip("overlays.overlay_ip"),
    "is_router": w("overlays.routes"),
    "host_id": w("overlays.members"),
    "appliance_id": w("overlays.members"),
}
# Matched with the networks of the site, and the answer says which one it is.
_ROUTE_SUBNET = Field(
    ("overlays.routes",), reads=("networks.subnet",), seen_with=("overlays.routes", "networks.subnet"), address=True,
)
_ROUTE = {
    **own("overlays", _EXTERNAL),
    "name": w("overlays.route_name"),
    "subnet": _ROUTE_SUBNET,
    **dict.fromkeys(("site_id", "metric", "masquerade", "enabled"), w("overlays.routes")),
    "network_id": w("overlays.routes", reads=("networks.subnet",)),
    "router_member_id": w("overlays.routes", "overlays.members", seen_with=("overlays.members",)),
}
_MESH_ADDRESS = ("overlays.overlay_ip", "interfaces.ip")
_MESH_SITE = {
    "routers": w("overlays.members", fields={
        **dict.fromkeys(("host_id", "appliance_id", "interface_id"), w("overlays.members")),
        "ip": ip(*_MESH_ADDRESS),
        "interface": w("interfaces:create", "interfaces.host_id", "interfaces.network_id",
                       seen_with=("interfaces",), fields={
            "name": w("interfaces.name"), "ip": ip("interfaces.ip"),
        }),
    }),
    "entries": w("overlays.routes", fields={
        "name": w("overlays.route_name"),
        "subnet": _ROUTE_SUBNET,
    }),
}
_SITE_VPN = {
    **dict.fromkeys(("site_a_id", "site_b_id"), w("overlays.site_vpns")),
    **dict.fromkeys(("ip_a", "ip_b"), ip("overlays.tunnel_ip")),
}

# What was seen, not what is recorded: a public address is no
# `lines.public_addresses` here.
_SEEN = w("scans.report")
_SCAN = {
    **dict.fromkeys(("subnet", "method", "interval_seconds", "excluded"), _SEEN),
    "answers": w("scans.report", fields={
        **dict.fromkeys(("ip", "name", "port"), _SEEN),
        "macs": w("scans.report", fields=dict.fromkeys(("mac", "vendor"), _SEEN)),
    }),
}

_SCANS = "/api/networks/{network_id}/scan"

# ------------------------------------------------------------------- routes

_PORTS = "/api/appliances/{appliance_id}/ports"
_MESH = "/api/overlays/{overlay_id}"


def _crud(
    path: str, record: str, area: str, shape: str, new: dict[str, Field], change: dict[str, Field],
    named: str, *, needs: tuple[str, ...] = (), shown: tuple[str, ...] = (),
) -> dict[tuple[str, str], Write]:
    """The three routes of a record. `needs` is for all of them: what the
    record is, when it isn't an area of its own."""
    one = f"{path}/{{{record}}}"
    return {
        ("POST", path): Write((f"{area}:create", *needs), new, shape=shape, shown=shown),
        ("PUT", one): Write(needs, change, shape=shape, shown=shown, named=(named, record)),
        ("DELETE", one): Write((f"{area}:delete",)),
    }


WRITES: dict[tuple[str, str], Write] = {
    **_crud("/api/sites", "site_id", "sites", "SiteRead", _SITE, _SITE, "sites.name"),
    **_crud("/api/networks", "network_id", "networks", "NetworkRead", _NETWORK, _drop(_NETWORK, "kind"),
            "networks.subnet"),
    ("POST", "/api/sites/{site_id}/agent/scan"): Write(("scans.report",), _SCAN),
    ("DELETE", _SCANS): Write(("scans.ignored",)),
    # The answer says where the device was seen: for who reads the scan.
    ("POST", f"{_SCANS}-ignores"): Write(
        ("scans.ignored",), dict.fromkeys(("mac", "ip", "note"), w("scans.ignored")), shape="ScanIgnoreRead",
        shown=ROUTES[_SCANS].needs,
    ),
    ("DELETE", f"{_SCANS}-ignores/{{ignore_id}}"): Write(("scans.ignored",)),
    **_crud("/api/hosts", "host_id", "hosts", "HostRead",
            {**_HOST, "interface": w("interfaces:create", "interfaces.host_id", seen_with=("interfaces",),
                                     fields=_FIRST_INTERFACE)},
            _also(_HOST, kind=f"hosts.parent_host_id hosts.parent_host_ids {_BRIDGES}", cluster_id=_NODE_MOVES,
                  parent_host_id=_BRIDGES, parent_host_ids=f"hosts.parent_host_id {_BRIDGES}"), "hosts.hostname"),
    ("PUT", "/api/hosts/{host_id}/interfaces/order"): Write(
        fields={"interface_ids": w("interfaces.host_id")}, shape="InterfaceRead", named=("hosts.hostname", "host_id"),
    ),
    # -- interfaces
    **_crud("/api/interfaces", "interface_id", "interfaces", "InterfaceRead",
            _drop(_INTERFACE, "bridged_to_interface_id"),
            _also(_INTERFACE, host_id="interfaces.bridged_to_interface_id", wifi_id="interfaces.wifi_ap_ids"),
            "interfaces.name"),
    ("POST", "/api/interfaces/{interface_id}/link"): Write(
        ("ports.links",), {"peer_interface_id": FREE, **_CABLE_PATH}, shape="HostLinkRead", shown=("ports.links", "interfaces"),
    ),
    ("PUT", "/api/interfaces/{interface_id}/link/path"): _PATH,
    ("DELETE", "/api/interfaces/{interface_id}/link"): Write(("ports.links",)),
    ("PUT", "/api/interfaces/{interface_id}/uplink"): Write(
        ("lines:create", "lines.interface_id"),
        {**_LINE, "path": w("lines.interface_id", reads=(*_SEES_PATH, "lines.interface_id"), fields=_STEP)}, shape="UplinkRead", whole=_LINE_WHOLE,
    ),
    ("DELETE", "/api/interfaces/{interface_id}/uplink"): Write(("lines:delete",), query=("keep_addresses",)),
    ("POST", "/api/interfaces/{vm_interface_id}/bridge"): Write(
        ("interfaces.bridged_to_interface_id",), {"bridge_interface_id": FREE},
        shape="InterfaceBridgeRead", shown=("interfaces.bridged_to_interface_id",),
    ),
    ("DELETE", "/api/interfaces/{vm_interface_id}/bridge/{bridge_interface_id}"): Write(
        ("interfaces.bridged_to_interface_id",),
    ),
    # -- appliances and their ports
    **_crud("/api/appliances", "appliance_id", "appliances", "ApplianceRead",
            {**_APPLIANCE,
             "port_count": w("ports.number", "ports:create"),
             "port_defaults": w("ports:create", fields=_PORT_DEFAULTS, seen_with=("ports",))},
            {**_also(_drop(_APPLIANCE, "kind"), integrated_ap="appliances.wifi_ids",
                     parent_host_id=_BRIDGES, parent_host_ids=_BRIDGES,
                     virtual="appliances.panel_layout appliances.parent_host_ids ports.speed ports.media ports.poe"
                             f" ports.poe_standard ports.poe_needed ports.mac ports.untagged_vlan ports.tagged_vlans {_BRIDGES}"),
             # A cloud component keeps its kind, and the refusal says so.
             "kind": w("appliances.kind"),
             # The address it copies may be the stored one.
             "management_record_as_gateway": w(
                 _GATEWAY, reads=("appliances.management_ip", "appliances.network_ids"))},
            "appliances.name"),
    # What is copied is read and written, whatever the original holds: a copy
    # that lacks some of it, or a refusal only then, would tell.
    ("POST", "/api/appliances/{appliance_id}/duplicate"): Write(
        ("appliances:create", "ports:create", *_DUPLICATED),
        {"name": w("appliances.name"), "site_id": w("appliances.site_id"), "copy_labels": FREE},
        reads=_DUPLICATED, shape="ApplianceRead",
    ),
    # The ports outside the new drawing go, the missing ones are made.
    ("PUT", "/api/appliances/{appliance_id}/panel"): Write(
        ("ports:create", "ports:delete"),
        {
            "panel_layout": w("appliances.panel_layout"),
            "port_defaults": w("ports:create", fields=_PORT_DEFAULTS, seen_with=("ports",)),
            "range_defaults": w("ports:create", seen_with=("ports",),
                                fields={"first": FREE, "last": FREE, **_PORT_DEFAULTS}),
            "port_numbers": w("ports.number", fields={"port_id": FREE, "number": w("ports.number")}),
            "printed_numbers": w("ports.printed_number", fields={
                "number": FREE, "printed_number": w("ports.printed_number"),
                "number_prefix": w("ports.printed_number"),
            }),
        },
        shape="ApplianceRead", named=("appliances.name", "appliance_id"),
    ),
    ("PUT", "/api/appliances/{appliance_id}/ports-poe"): Write(
        fields={"port_ids": FREE, **own("ports", "poe poe_standard")},
        shape="ApplianceRead", named=("appliances.name", "appliance_id"),
    ),
    ("PUT", "/api/appliances/{appliance_id}/ports-vlans"): Write(
        fields={
            "port_ids": FREE,
            **own("ports", "untagged_vlan tagged_vlans"),
            "add_tagged": w("ports.tagged_vlans", reads=("ports.tagged_vlans",)),
            "remove_tagged": w("ports.tagged_vlans", reads=("ports.tagged_vlans",)),
        },
        shape="ApplianceRead", named=("appliances.name", "appliance_id"),
    ),
    **_crud(_PORTS, "port_id", "ports", "AppliancePortRead", _PORT,
            {**_PORT, "remove_uplink": w("lines:delete"), "whole_bond": w(reads=("ports.bond",))}, "ports.label"),
    ("POST", f"{_PORTS}/{{port_id}}/link"): Write(
        ("ports.links",), {"peer_port_id": FREE, "peer_interface_id": FREE, **_CABLE_PATH},
        shape="ApplianceLinkRead", shown=("ports.links",),
    ),
    ("PUT", f"{_PORTS}/{{port_id}}/link/path"): _PATH,
    ("DELETE", f"{_PORTS}/{{port_id}}/link"): Write(("ports.links",)),
    ("PUT", f"{_PORTS}/{{port_id}}/uplink"): Write(
        ("lines:create", "lines.port_id"), {
            **_LINE, "make_wan": w("ports.role"),
            "path": w("lines.port_id", reads=(*_SEES_PATH, "lines.port_id"), fields=_STEP),
        },
        shape="UplinkRead", whole=_LINE_WHOLE,
    ),
    ("DELETE", f"{_PORTS}/{{port_id}}/uplink"): Write(("lines:delete",), query=("keep_addresses",)),
    # -- in-line devices: one that goes is taken off every cable and line
    **_crud("/api/in-line-devices", "device_id", "in_line", "InLineDeviceRead", _IN_LINE,
            {**_IN_LINE, "kind": w("in_line.kind", reads=("in_line.poe_standard",))}, "in_line.name"),
    ("DELETE", "/api/in-line-devices/{device_id}"): Write(
        ("in_line:delete", "ports.links", "lines.port_id", "lines.interface_id"),
    ),
    # -- bonds: of a host's interfaces or of a device's ports, said by the row
    ("POST", "/api/bonds"): Write(
        _BONDS, {**_BOND, "appliance_id": FREE, "host_id": w("interfaces:create", "interfaces.host_id")},
        shape="BondRead", shown=_BONDS,
    ),
    ("PUT", "/api/bonds/{bond_id}"): Write(
        _BONDS, _BOND, shape="BondRead", shown=_BONDS, named=("interfaces.name", "bond_id"),
    ),
    ("DELETE", "/api/bonds/{bond_id}"): Write((*_BONDS, "interfaces:delete")),
    ("POST", "/api/bonds/{bond_id}/connect"): Write(
        ("ports.links",), {"peer_bond_id": FREE}, shape="BondConnect", shown=("ports.links", *_BONDS),
    ),
    # -- groups
    **_crud("/api/clusters", "cluster_id", "groups", "ClusterRead", _CLUSTER, _CLUSTER, "groups.name"),
    **_crud("/api/labels", "label_id", "groups", "LabelRead", _LABEL, _LABEL, "groups.name"),
    # -- the rest
    **_crud("/api/wifis", "wifi_id", "wifis", "WifiRead", _WIFI, _WIFI, "wifis.ssid"),
    **_crud("/api/vips", "vip_id", "vips", "VipRead", _VIP, _VIP, "vips.hostname"),
    **_crud("/api/reservations", "reservation_id", "reservations", "IpReservationRead", _RESERVATION,
            _drop(_RESERVATION, "ip", "network_id"), "reservations.ip"),
    **_crud("/api/public-addresses", "address_id", "lines", "PublicAddressRead", _PUBLIC_ADDRESS, _PUBLIC_ADDRESS,
            PUBLIC_ADDRESSES, needs=(PUBLIC_ADDRESSES,), shown=(PUBLIC_ADDRESSES,)),
    **_crud("/api/pages", "page_id", "pages", "PageRead", _PAGE, {**_PAGE, "revision": FREE}, "pages.title"),
    # -- overlays
    **_crud("/api/overlays", "overlay_id", "overlays", "OverlayRead", _OVERLAY, _OVERLAY, "overlays.name"),
    **_crud(f"{_MESH}/members", "member_id", "overlays", "OverlayMemberRead", _MEMBER, _MEMBER,
            "overlays.member_name"),
    **_crud(f"{_MESH}/routes", "route_id", "overlays", "OverlayRouteRead", _ROUTE, _ROUTE, "overlays.route_name",
            needs=("overlays.routes",), shown=("overlays.routes",)),
    # A site's whole part of a mesh: what is left out goes. A new member is
    # called like its host or its appliance.
    ("PUT", f"{_MESH}/sites/{{site_id}}"): Write(
        ("overlays:create", "overlays:delete", "overlays.members", "overlays.routes", "overlays.member_name"),
        _MESH_SITE, reads=("hosts.hostname", "appliances.name"),
        shape="MeshSiteOut", shown=("overlays.members", "overlays.routes"),
        whole=("routers", "entries"),
    ),
    ("DELETE", f"{_MESH}/sites/{{site_id}}"): Write(("overlays:delete",)),
    **_crud("/api/site-vpns", "vpn_id", "overlays", "SiteVpnRead", _SITE_VPN, _SITE_VPN, "overlays.site_vpns",
            needs=("overlays.site_vpns",), shown=("overlays.site_vpns",)),
}

SHAPES["BondConnect"] = {}  # its lists are written by `write_answer`


# -------------------------------------------------------------------- check

def _allowed(need: str, limits: Limits) -> bool:
    area, _, verb = need.partition(":")
    if verb:
        return area in (limits.create if verb == "create" else limits.delete)
    return need in limits.write


def _needs_of(fields: dict[str, Field]) -> Iterator[str]:
    """What any of the fields needs, those inside them included."""
    for known in fields.values():
        yield from known.needs
        yield from _needs_of(known.fields or {})


def _public(value: Any) -> bool:
    return is_public([v for v in value if v]) if isinstance(value, list) else bool(value) and is_public(value)


def _sent(
    body: dict, fields: dict[str, Field], whole: Iterable[str] = (), path: str = "",
) -> Iterator[tuple[str, Optional[Field], Any]]:
    """Every field of the body, those inside it included: its name, what it
    is, its value. A field left out that would be emptied was sent as null."""
    for name, value in {**dict.fromkeys(whole), **body}.items():
        known = fields.get(name)
        yield f"{path}{name}"[:_NAME_MAX], known, value
        if known is not None and known.fields is not None:
            for item in value if isinstance(value, list) else [value]:
                if isinstance(item, dict):
                    yield from _sent(item, known.fields, path=f"{path}{name}.")


def _empty(value: Any) -> bool:
    return value is None or value == [] or (isinstance(value, str) and not value.strip())


def check_write(
    method: str, path: Optional[str], query: Iterable[str], ids: dict[str, Any], body: Any, limits: Limits,
) -> None:
    """403 for a write a limited token can't make, 422 for one that would
    empty what it doesn't read. A body that isn't an object is the route's to
    refuse."""
    from api_errors import api_error

    write = WRITES.get((method, path or ""))
    if write is None or set(query) - set(write.query):
        raise api_error("limited_token_route")
    sent = list(_sent(body if isinstance(body, dict) else {}, write.fields, write.whole))

    needs = list(write.needs)
    reads = list(write.reads)
    for name, known, value in sent:
        if known is None:
            needs.append(name)
            continue
        needs.extend(known.needs)
        reads.extend(known.reads)
        if known.address and _public(value):
            needs.append(PUBLIC_ADDRESSES)
    if missing := [n for n in dict.fromkeys(needs) if not _allowed(n, limits)]:
        raise api_error("limited_token_write", needs=", ".join(missing))
    # A body with none of its fields needed nothing, and the answer would still
    # tell that the record is there.
    if not write.needs and not any(_allowed(n, limits) for n in _needs_of(write.fields)):
        raise api_error("limited_token_route")
    if missing := limits.missing(dict.fromkeys(reads)):
        raise api_error("limited_token_needs", needs=", ".join(missing))

    if write.creates:  # nothing there yet to lose
        return
    for name, known, value in sent:
        if known.needs and (_empty(value) or known.flag and _false(value)) and known.hidden(limits):
            raise api_error("limited_token_empties", name=name)
        # A record's own alias, sent back as its name.
        named = write.named and known.needs[:1] == (write.named[0],) and known.needs[0] in limits.alias
        if named and isinstance(value, str):
            if value.strip().casefold() == alias_of(known.needs[0], ids.get(write.named[1])):
                raise api_error("limited_token_own_alias", name=name)


def _stored_addresses(session: Session, ctx: Any, name: str, param: str, record_id: Any) -> list[Optional[str]]:
    """What the address field `name` holds now, in the record of the path."""
    import models as m
    from routers._scope import ctx_owns

    model = {
        "network_id": m.Network, "interface_id": m.Interface, "appliance_id": m.NetworkAppliance, "vip_id": m.Vip,
        "bond_id": m.Bond, "overlay_id": m.Overlay, "member_id": m.OverlayMember, "vpn_id": m.SiteVpn,
    }[param]
    try:
        row = session.get(model, UUID(str(record_id)))
    except ValueError:
        return []
    if row is None or not ctx_owns(row, ctx):
        return []  # the route's 404
    if model is m.Bond:
        return list(session.exec(select(m.Interface.ip).where(m.Interface.represents_bond_id == row.id)).all())
    if name == "addresses":
        return list(session.exec(select(m.ApplianceAddress.ip).where(m.ApplianceAddress.appliance_id == row.id)).all())
    return [getattr(row, name)]


def check_public(session: Session, ctx: Any, method: str, path: str, ids: dict[str, Any], body: Any) -> None:
    """The rest of `check_write`, which needs the record as it is: 422 for a
    write that would drop a public address the token isn't shown, 403 for one
    that copies a public address it can't write."""
    from api_errors import api_error

    write = WRITES[method, path]
    if write.named is None or not isinstance(body, dict):
        return
    param = write.named[1]

    def stored(name: str) -> list[Optional[str]]:
        return [a for a in _stored_addresses(session, ctx, name, param, ids.get(param)) if a and is_public(a)]

    if body.get("management_record_as_gateway") and "management_ip" not in body:
        if PUBLIC_ADDRESSES not in ctx.limits.write and stored("management_ip"):
            raise api_error("limited_token_write", needs=PUBLIC_ADDRESSES)
    if ctx.limits.has(PUBLIC_ADDRESSES):
        return
    for name, value in body.items():
        if name == "addresses" and isinstance(value, list):
            # The list replaces the stored one, and saying which of them it
            # leaves out would tell what they are.
            drops = stored(name)
        else:
            drops = write.fields[name].address and _empty(value) and stored(name)
        if drops:
            raise api_error("limited_token_empties", name=name)


def check_drops(
    session: Session, ctx: Any, method: str, path: str, ids: dict[str, Any], body: Any, query: Mapping[str, str],
) -> None:
    """422 for a write that would drop a recorded value the token isn't shown:
    a list or a value that takes its place, a holder that takes it from
    another, a line removed with its addresses. Whether what was sent is what is
    recorded makes no difference: the answer would tell the value."""
    from api_errors import api_error

    drops = _DROPS.get((method, path))
    if drops is None or method == "PUT" and not isinstance(body, dict):
        return
    if name := next(drops(session, ctx, ids, body if method == "PUT" else query), None):
        raise api_error("limited_token_empties", name=name)


def _record(session: Session, ctx: Any, model: Any, record_id: Any) -> Any:
    """The record of the path; None = the route's 404."""
    from routers._scope import ctx_owns

    try:
        row = session.get(model, UUID(str(record_id)))
    except ValueError:
        return None
    return row if row is not None and ctx_owns(row, ctx) else None


def _site_drops(session: Session, ctx: Any, ids: dict, body: dict) -> Iterator[str]:
    """The icon and the photo replace each other; the subnet of before #610
    replaces the one recorded at the site."""
    import models as m

    if (row := _record(session, ctx, m.Site, ids["site_id"])) is None:
        return
    for name, other in (("icon_emoji", "image_base64"), ("image_base64", "icon_emoji")):
        if _empty(body.get(name)) or getattr(row, other) is None:
            continue
        if f"sites.{other}" not in ctx.limits.write or not ctx.limits.has(f"sites.{other}"):
            yield other
    at_site = (m.PublicAddress.site_id == row.id, m.PublicAddress.uplink_id.is_(None))
    if _replaces(session, ctx, body.get("public_subnet"), PUBLIC_ADDRESSES, *at_site):
        yield "public_subnet"


def _recorded(session: Session, *where: Any) -> set[str]:
    import models as m

    return set(session.exec(select(m.PublicAddress.address).where(*where)).all())


def _replaces(session: Session, ctx: Any, value: Any, holder: str, *where: Any) -> bool:
    """A list of public addresses, or the single one of before #610, takes the
    place of what is recorded."""
    return value is not None and bool(
        ctx.limits.missing((PUBLIC_ADDRESSES, holder)) and _recorded(session, *where)
    )


def _interface_drops(session: Session, ctx: Any, ids: dict, body: dict) -> Iterator[str]:
    import models as m

    row = _record(session, ctx, m.Interface, ids["interface_id"])
    if row is not None and _replaces(
        session, ctx, body.get("public_addresses"), "lines.interface_id", m.PublicAddress.interface_id == row.id
    ):
        yield "public_addresses"


def _vip_drops(session: Session, ctx: Any, ids: dict, body: dict) -> Iterator[str]:
    import models as m

    row = _record(session, ctx, m.Vip, ids["vip_id"])
    if row is not None and _replaces(
        session, ctx, body.get("public_addresses"), "lines.interface_id", m.PublicAddress.vip_id == row.id
    ):
        yield "public_addresses"
    if row is not None and body.get("appliance_ids") is not None and not ctx.limits.has("vips.appliance_ids"):
        if session.exec(select(m.VipAppliance.vip_id).where(m.VipAppliance.vip_id == row.id)).first():
            yield "appliance_ids"


def _line(session: Session, ctx: Any, ids: dict) -> Any:
    """The Internet line of the path, a port's or an interface's."""
    import models as m

    if "port_id" not in ids:
        nic = _record(session, ctx, m.Interface, ids["interface_id"])
        return nic and session.exec(select(m.Uplink).where(m.Uplink.interface_id == nic.id)).first()
    box = _record(session, ctx, m.NetworkAppliance, ids["appliance_id"])
    try:
        port_id = UUID(str(ids["port_id"]))
    except ValueError:
        return None
    return box and session.exec(
        select(m.Uplink).join(m.AppliancePort, m.AppliancePort.id == m.Uplink.port_id)
        .where(m.AppliancePort.id == port_id, m.AppliancePort.appliance_id == box.id)
    ).first()


def _line_drops(session: Session, ctx: Any, ids: dict, body: dict) -> Iterator[str]:
    import models as m

    if (line := _line(session, ctx, ids)) is None:
        return
    on_line = m.PublicAddress.uplink_id == line.id
    if _replaces(session, ctx, body.get("public_addresses"), PUBLIC_ADDRESSES, on_line):
        yield "public_addresses"
    # The route reads it only without the list.
    if body.get("public_addresses") is None and _replaces(session, ctx, body.get("public_address"), PUBLIC_ADDRESSES, on_line):
        yield "public_address"


def _takes_addresses(session: Session, ctx: Any, ids: dict) -> bool:
    """Removing a line takes its public addresses with it."""
    import models as m

    if ctx.limits.has(PUBLIC_ADDRESSES) or (line := _line(session, ctx, ids)) is None:
        return False
    return bool(_recorded(session, m.PublicAddress.uplink_id == line.id))


def _removed_line_drops(session: Session, ctx: Any, ids: dict, query: Mapping[str, str]) -> Iterator[str]:
    if not _true(query.get("keep_addresses")) and _takes_addresses(session, ctx, ids):
        yield "public_addresses"


def _port_drops(session: Session, ctx: Any, ids: dict, body: dict) -> Iterator[str]:
    if _true(body.get("remove_uplink")) and _takes_addresses(session, ctx, ids):
        yield "public_addresses"


def _flag(value: Any) -> Optional[bool]:
    """As the route reads a flag. What it can't read is its own to refuse."""
    try:
        return _FLAG.validate_python(value)
    except ValidationError:
        return None


def _true(value: Any) -> bool:
    return _flag(value) is True


def _false(value: Any) -> bool:
    return _flag(value) is False


_FLAG = TypeAdapter(bool)


def _appliance_drops(session: Session, ctx: Any, ids: dict, body: dict) -> Iterator[str]:
    """The lists of a cloud component (#717)."""
    import models as m

    networks = {"way_out_network_ids": "way_out_id", "subnet_ids": "cloud_network_id"}
    lists = {f for f in ("ranges", "public_addresses", *networks) if body.get(f) is not None}
    if not lists or (row := _record(session, ctx, m.NetworkAppliance, ids["appliance_id"])) is None:
        return
    limits = ctx.limits
    if "ranges" in lists:
        if any(not limits.has("appliances.ranges") or is_public(r) and not limits.has(PUBLIC_ADDRESSES)
               for r in row.ranges or ()):
            yield "ranges"
    on_it = m.PublicAddress.appliance_id == row.id
    if _replaces(session, ctx, body.get("public_addresses"), "lines.appliance_id", on_it):
        yield "public_addresses"
    for field, column in networks.items():
        if field in lists and not limits.has(f"networks.{column}"):
            if session.exec(select(m.Network.id).where(getattr(m.Network, column) == row.id)).first():
                yield field


_HOLDERS = {f: _PUBLIC_ADDRESS[f].needs[0] for f in ("interface_id", "vip_id", "port_id", "appliance_id")}


def _holder_drops(session: Session, ctx: Any, ids: dict, body: dict) -> Iterator[str]:
    """A public address has one holder: the one sent takes it from the one
    recorded, whichever that is."""
    import models as m

    to = next((f for f in _HOLDERS if body.get(f) is not None), None)
    if to is None or (row := _record(session, ctx, m.PublicAddress, ids["address_id"])) is None:
        return
    has = next((f for f in _HOLDERS if getattr(row, f) is not None), None)
    if has is None:
        return
    if _HOLDERS[has] not in ctx.limits.write or not ctx.limits.has(_HOLDERS[has]):
        yield to


_DROPS: dict[tuple[str, str], Callable[..., Iterator[str]]] = {
    ("PUT", "/api/sites/{site_id}"): _site_drops,
    ("PUT", "/api/interfaces/{interface_id}"): _interface_drops,
    ("PUT", "/api/vips/{vip_id}"): _vip_drops,
    ("PUT", "/api/appliances/{appliance_id}"): _appliance_drops,
    ("PUT", "/api/public-addresses/{address_id}"): _holder_drops,
    ("PUT", f"{_PORTS}/{{port_id}}"): _port_drops,
    ("PUT", f"{_PORTS}/{{port_id}}/uplink"): _line_drops,
    ("PUT", "/api/interfaces/{interface_id}/uplink"): _line_drops,
    ("DELETE", f"{_PORTS}/{{port_id}}/uplink"): _removed_line_drops,
    ("DELETE", "/api/interfaces/{interface_id}/uplink"): _removed_line_drops,
}


def write_answer(method: str, path: str, answer: Any, limits: Limits) -> Any:
    """What a write answered, as this token may see it: like a read."""
    write = WRITES[method, path]
    if write.shape is None:
        return answer
    if limits.missing(write.shown):
        return _only_ids(answer)
    if write.shape == "BondConnect":
        return {
            "created": [apply_shape("ApplianceLinkRead", link, limits) for link in answer["created"]],
            "skipped": answer["skipped"],
        }
    return apply_shaped(write.shape, answer, limits)


def _only_ids(answer: dict) -> dict:
    kept = {k: answer[k] for k in ("id", "created_at", "updated_at") if k in answer}
    return {**kept, "_withheld": sorted(answer.keys() - kept.keys() - {"_withheld"})}
