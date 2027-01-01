"""What a limited token may see (#688); what it may change is in `token_writes.py`.

The table of every field a covered route returns, and the one pass that applies
it on the way out. A field, a route or a query parameter that isn't here is
closed: a new one is hidden from a limited token until somebody classifies it
(`tests/test_token_limits.py` names what is missing). Spec:
`docs/superpowers/specs/2026-12-28-limited-read-tokens-design.md`.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from ipaddress import ip_network
from typing import Any, Callable, Iterable, Optional

VERSION = 1
LIMITED_EXPORT_SCHEMA = "ipmaze-limited-export-v1"
WITHHELD = "_withheld"

# ---------------------------------------------------------------- catalogue

NAMES, NOTES, LOCATION, IDS, PUBLIC, SECRETS, PRIVATE, DETAILS, LINKS = KINDS = (
    "names", "notes", "location", "ids", "public", "secrets", "private", "details", "links",
)


def _kinds(**by_kind: str) -> dict[str, str]:
    return {prop: kind for kind, props in by_kind.items() for prop in props.split()}


_EXTERNAL = " external_source external_id"

# area -> property -> its kind. What a person chooses from.
AREAS: dict[str, dict[str, str]] = {
    "sites": _kinds(
        names="name", notes="description",
        location="latitude longitude region zone image_base64 speedtest_server",
        public="current_public_ip public_ip_updated_at",
        details="icon_emoji color cloud download_mbps upload_mbps speedtest_expected speedtest",
    ),
    "networks": _kinds(
        private="subnet gateway dhcp_start dhcp_end dhcp_dns addresses", notes="description",
        details="vlan kind usage", links="site_id wifi_ids cloud_network_id way_out_id", ids=_EXTERNAL,
    ),
    "hosts": _kinds(
        names="hostname", notes="description ssh_options", details="kind role",
        links="site_id labels cluster_id parent_host_id parent_host_ids", ids=_EXTERNAL,
    ),
    "interfaces": _kinds(
        private="ip", ids="mac", details="name addressing tagged poe_needed media speed bond",
        links="host_id network_id wifi_id wifi_ap_ids bridged_to_interface_id",
    ),
    "appliances": _kinds(
        names="name", notes="description", private="management_ip addresses ranges",
        ids="model management_mac" + _EXTERNAL,
        details="kind managed virtual integrated_ap poe_needed panel_layout",
        links="site_id network_ids wifi_ids wireless_uplink_id parent_host_ids cloud_network_id",
    ),
    "ports": _kinds(
        names="label", ids="mac",
        details="number printed_number media speed role poe poe_standard poe_needed bond untagged_vlan tagged_vlans",
        links="links",
    ),
    "lines": _kinds(
        public="public_addresses", notes="description",
        details="kind role carrier download_mbps upload_mbps",
        links="site_id port_id interface_id appliance_id",
    ),
    "in_line": _kinds(
        names="name", notes="description", ids="model", details="kind positions poe_standard", links="site_id",
    ),
    "wifis": _kinds(
        names="ssid", notes="description", secrets="password", details="band security",
        links="network_ids",
    ),
    "vips": _kinds(
        names="hostname", notes="description", private="ip", ids="mac" + _EXTERNAL,
        links="cluster_id network_id appliance_ids",
    ),
    "reservations": _kinds(private="ip", notes="note", links="network_id"),
    "groups": _kinds(names="name", notes="description"),
    "overlays": _kinds(
        names="name member_name route_name", notes="description",
        private="subnet overlay_ip tunnel_ip", ids=_EXTERNAL,
        details="provider topology member_kind connected last_seen client_version",
        links="network_id members routes site_vpns",
    ),
    "pages": _kinds(names="title", notes="body"),
    "scans": _kinds(details="report findings ignored"),
}

PROPERTIES: dict[str, str] = {
    f"{area}.{prop}": kind for area, props in AREAS.items() for prop, kind in props.items()
}

# Worked out by IPMaze or reported by an agent: nobody writes them.
READ_ONLY = frozenset((
    "sites.current_public_ip", "sites.public_ip_updated_at", "sites.speedtest", "sites.speedtest_server",
    "networks.addresses", "networks.usage", "hosts.site_id", "lines.site_id", "scans.findings",
))
# Sent by an integration and shown nowhere as it came: nobody reads them.
WRITE_ONLY = frozenset({"scans.report"})
# Areas whose rows are nobody's to create or delete.
NO_RECORDS = frozenset({"scans"})

# What a new record of each area can't be without. None of `NO_RECORDS`.
CREATE_NEEDS: dict[str, tuple[str, ...]] = {
    "sites": ("sites.name",),
    "networks": ("networks.subnet", "networks.site_id"),
    "hosts": ("hosts.hostname",),
    "interfaces": ("interfaces.host_id",),
    "appliances": ("appliances.kind", "appliances.name", "appliances.site_id"),
    "ports": (),
    "lines": ("lines.kind", "lines.role", "lines.carrier", "lines.download_mbps", "lines.upload_mbps"),
    "in_line": ("in_line.kind", "in_line.name", "in_line.site_id"),
    "wifis": ("wifis.ssid",),
    "vips": ("vips.hostname", "vips.ip", "vips.network_id"),
    "reservations": ("reservations.ip", "reservations.note", "reservations.network_id"),
    "groups": ("groups.name",),
    "overlays": ("overlays.name", "overlays.provider"),
    "pages": ("pages.title",),
}

# What an alias starts with. Every name can have one.
ALIASES = {
    "sites.name": "site", "hosts.hostname": "host", "appliances.name": "appliance",
    "ports.label": "port", "in_line.name": "in-line", "wifis.ssid": "wifi", "vips.hostname": "vip", "groups.name": "group",
    "overlays.name": "vpn", "overlays.member_name": "member", "overlays.route_name": "route",
    "pages.title": "page",
}


@dataclass(frozen=True)
class Limits:
    areas: frozenset[str] = frozenset()
    show: frozenset[str] = frozenset()
    alias: frozenset[str] = frozenset()
    write: frozenset[str] = frozenset()  # properties
    create: frozenset[str] = frozenset()  # areas
    delete: frozenset[str] = frozenset()

    @property
    def writes(self) -> bool:
        return bool(self.write or self.create or self.delete)

    def read_part(self) -> "Limits":
        return Limits(self.areas, self.show, self.alias)

    def has(self, need: str) -> bool:
        """`need` is a property ("hosts.role") or a whole area ("hosts")."""
        return need in self.show or need in self.areas

    def missing(self, needs: Iterable[str]) -> list[str]:
        return [n for n in needs if not self.has(n)]

    def stored(self) -> dict:
        def props(area: str, chosen: frozenset[str]) -> list[str]:
            return [p for p in AREAS[area] if f"{area}.{p}" in chosen]

        areas = {}
        for area in AREAS:
            if area in self.areas:
                areas[area] = {"show": props(area, self.show)}
                if alias := props(area, self.alias):
                    areas[area]["alias"] = alias
                if write := props(area, self.write):
                    areas[area]["write"] = write
                if area in self.create:
                    areas[area]["create"] = True
                if area in self.delete:
                    areas[area]["delete"] = True
        return {"version": VERSION, "areas": areas}


NOTHING = Limits()


def read_limits(stored: Any) -> Optional[Limits]:
    """The limits of a token's row; None = it has none. What can't be read, and
    a property this version doesn't know, shows and changes nothing."""
    if stored is None:
        return None
    try:
        if stored["version"] != VERSION:
            return NOTHING
        areas, show, alias, write, create, delete = set(), set(), set(), set(), set(), set()
        for area, chosen in stored["areas"].items():
            if area not in AREAS or chosen is None:
                continue
            areas.add(area)
            show.update(f"{area}.{p}" for p in chosen.get("show", ()))
            alias.update(f"{area}.{p}" for p in chosen.get("alias", ()))
            write.update(f"{area}.{p}" for p in chosen.get("write", ()))
            if chosen.get("create") is True:
                create.add(area)
            if chosen.get("delete") is True:
                delete.add(area)
        return Limits(
            frozenset(areas), frozenset((show & PROPERTIES.keys()) - WRITE_ONLY),
            frozenset((alias & ALIASES.keys()) - show),
            frozenset((write & PROPERTIES.keys()) - READ_ONLY),
            frozenset(create - NO_RECORDS), frozenset(delete - NO_RECORDS),
        )
    except (AttributeError, KeyError, TypeError):
        return NOTHING


def purpose_limits(
    areas: Iterable[str], hidden: set[str], alias: bool = False, write: bool = False,
    but: Iterable[str] = (),
) -> Limits:
    """`write`: it also changes what it reads, and creates. `but`: the
    properties that go the other way than their kind."""
    areas = frozenset(areas)
    props = {p: k for p, k in PROPERTIES.items() if p.split(".")[0] in areas}
    names = frozenset(p for p, k in props.items() if k == NAMES) if alias else frozenset()
    show = frozenset(p for p, k in props.items() if (k not in hidden) != (p in but)) - names - WRITE_ONLY
    if write:
        # Those whose first fields it doesn't read (an address) it can't create.
        create = frozenset(a for a in areas - NO_RECORDS if not set(CREATE_NEEDS[a]) - show)
        return Limits(areas, show, names, show - READ_ONLY, create)
    return Limits(areas, show, names)


# None = no limits. A purpose is a starting point: the token stores the limits.
PURPOSES: dict[str, Optional[Limits]] = {
    "agent": purpose_limits(set(AREAS) - {"scans"}, {NOTES, LOCATION, IDS, PUBLIC, SECRETS}, alias=True),
    "free": purpose_limits(
        ("networks", "interfaces", "vips", "reservations"),
        {NAMES, NOTES, LOCATION, IDS, PUBLIC, SECRETS, LINKS},
    ),
    "inventory": purpose_limits(
        ("sites", "networks", "hosts", "interfaces", "vips", "groups"),
        {NOTES, LOCATION, IDS, PUBLIC, SECRETS}, but=("hosts.ssh_options",),
    ),
    "monitoring": purpose_limits(set(AREAS) - {"pages"}, {NOTES, LOCATION, SECRETS}),
    # A jump host decides where a connection goes: only a person hands that over.
    "sync": purpose_limits(
        set(AREAS) - {"pages", "scans"}, {LOCATION, PUBLIC, SECRETS, PRIVATE}, write=True, but=("hosts.ssh_options",),
    ),
    # It says what answered and is told nothing.
    "scanner": Limits(areas=frozenset({"scans"}), write=frozenset({"scans.report"})),
    "everything": None,
}

# -------------------------------------------------------------------- rules

HIDDEN: Any = object()
# rule(value, row, limits) -> the value to send, or HIDDEN
Apply = Callable[[Any, dict, Limits], Any]


@dataclass(frozen=True)
class Rule:
    apply: Apply
    needs: tuple[str, ...] = ()
    shape: Optional[str] = None  # of the object, or of a list's objects
    options: tuple["Rule", ...] = ()


def is_public(value: Any) -> bool:
    """An address or a subnet that isn't a private one, alone or in a list."""
    from routers._public_address_rows import is_private_address

    if isinstance(value, list):
        return any(is_public(v) for v in value)
    if not isinstance(value, str):
        return False
    try:
        return not is_private_address(value)
    except ValueError:
        return True


def _sort_key(item: Any) -> tuple[str, str]:
    if isinstance(item, dict) and item.get("depth") is not None:  # an address inside its subnet
        net = ip_network(item["address"])
        return f"{net.version} {int(net.network_address):039d} {net.prefixlen:03d}", ""
    own = next(filter(None, map(item.get, ("id", "network_id", "site_id"))), None) if isinstance(item, dict) else None
    return str(own or ""), json.dumps(item, sort_keys=True, ensure_ascii=False)


def _nested(value: Any, limits: Limits, shape: Optional[str], order: Optional[tuple[str, ...]]) -> Any:
    if isinstance(value, dict):
        if shape is None:
            return HIDDEN
        return value if shape == "raw" else apply_shape(shape, value, limits)
    if isinstance(value, list):
        items = [_nested(v, limits, shape, order) for v in value]
        if any(v is HIDDEN for v in items):
            return HIDDEN
        # Most lists are sorted by a name: their order would tell it.
        if order is None or limits.missing(order):
            items.sort(key=_sort_key)
        return items
    return value


def p(*needs: str, shape: Optional[str] = None, order: Optional[tuple[str, ...]] = None) -> Rule:
    """Shown when the token reads every one of `needs`. A list keeps its order
    only when it reads what the order is made of (`order`)."""
    def apply(value: Any, _row: dict, limits: Limits) -> Any:
        return HIDDEN if limits.missing(needs) else _nested(value, limits, shape, order)

    return Rule(apply, needs, shape)


def addr(*needs: str, order: Optional[tuple[str, ...]] = None) -> Rule:
    """An address: a public one is a public address wherever it is recorded."""
    def apply(value: Any, _row: dict, limits: Limits) -> Any:
        if limits.missing(needs) or (is_public(value) and not limits.has("lines.public_addresses")):
            return HIDDEN
        return _nested(value, limits, None, order)

    return Rule(apply, needs)


def _ssh(value: Any, row: dict, limits: Limits) -> Any:
    """The command that opens a host has its options and its address in it."""
    address = (value["command"] or "").rpartition(" ")[2].rpartition("@")[2]
    if limits.missing(_SSH) or (address and is_public(address) and not limits.has("lines.public_addresses")):
        return HIDDEN
    return _nested(value, limits, "SshConnect", None)


_SSH = (
    "hosts.ssh_options", "interfaces.host_id", "interfaces.ip", "interfaces.addressing",
    "interfaces.network_id",
)


def alias_of(prop: str, record_id: Any) -> str:
    return f"{ALIASES[prop]}-{hashlib.sha256(str(record_id).encode()).hexdigest()[:8]}"


def name(prop: str, id_field: str, *needs: str) -> Rule:
    """A name, or its alias, made from the id in `id_field` of the same row."""
    def apply(value: Any, row: dict, limits: Limits) -> Any:
        if limits.missing(needs):
            return HIDDEN
        if prop in limits.show:
            return value
        if prop not in limits.alias:
            return HIDDEN
        if value is None:
            return None
        record_id = row.get(id_field)
        return alias_of(prop, record_id) if record_id else HIDDEN

    return Rule(apply, (prop, *needs))


_NIC_LABEL = re.compile(r"NIC( [0-9A-Fa-f]{2}[:-][0-9A-Fa-f]{2})?")
_VLAN_LABEL = re.compile(r"VLAN \d+")
_NETWORK_LABEL = ("interfaces.network_id", "networks.vlan", "networks.subnet")


def _label_needs(value: str) -> tuple[str, ...]:
    """What `interface_label` looks at before it says `value`."""
    if _NIC_LABEL.fullmatch(value):
        return "interfaces.network_id", "interfaces.mac"
    if _VLAN_LABEL.fullmatch(value):
        return _NETWORK_LABEL
    try:
        public = is_public(str(ip_network(value, strict=False)))
    except ValueError:
        return ()
    return (*_NETWORK_LABEL, "lines.public_addresses") if public else _NETWORK_LABEL


def label(*needs: str) -> Rule:
    """What an interface is called: its name or, unnamed, something else that is
    recorded (`routers/_iface_label.py`), which needs its own property too."""
    needs = ("interfaces.name", *needs)

    def apply(value: Any, _row: dict, limits: Limits) -> Any:
        if limits.missing(needs):
            return HIDDEN
        if isinstance(value, str) and limits.missing(_label_needs(value)):
            return HIDDEN
        return value

    return Rule(apply, needs)


def pick(which: Callable[[dict], Any], rules: dict[Any, Rule]) -> Rule:
    """The rule for what `which` says of the row; hidden for anything else."""
    def apply(value: Any, row: dict, limits: Limits) -> Any:
        rule = rules.get(which(row))
        return rule.apply(value, row, limits) if rule else HIDDEN

    return Rule(apply, options=tuple(rules.values()))


KEEP = Rule(lambda value, _row, _limits: value)
NEVER = Rule(lambda _value, _row, _limits: HIDDEN)

# On every record: who did it is never shown, which one it is and when it was
# written always are.
COMMON: dict[str, Rule] = {
    **dict.fromkeys(("user_id", "tenant_id", "created_by_token_id", "updated_by"), NEVER),
    **dict.fromkeys(("id", "created_at", "updated_at"), KEEP),
}


def keep(fields: str) -> dict[str, Rule]:
    return dict.fromkeys(fields.split(), KEEP)


def own(area: str, fields: str, *needs: str) -> dict[str, Rule]:
    """Fields called like their property."""
    return {f: p(f"{area}.{f}", *needs) for f in fields.split()}


def _which(*fields: str) -> Callable[[dict], Optional[str]]:
    """The first of `fields` that is set."""
    return lambda row: next((f for f in fields if row.get(f)), None)


def _by(field: str) -> Callable[[dict], Any]:
    return lambda row: row.get(field)


def _on_cloud(row: dict) -> bool:
    from models import is_cloud_kind  # which imports this module

    return is_cloud_kind(row["kind"])


def _ref(prop: str, field: str = "name") -> dict[str, Rule]:
    return {"id": KEEP, field: name(prop, "id")}


# ------------------------------------------------------------------- shapes

# A list of public addresses goes by line, then by who has each
# (`Line.sort_key`, `Recorded.sort_key`): an address somebody has comes apart
# from one nobody has, so whatever can have it is here.
_LINE_ORDER = (
    "lines.role", "lines.site_id", "lines.port_id", "lines.interface_id", "lines.appliance_id", "appliances.name",
    "hosts.hostname", "ports.number", "interfaces.name",
)
_LINE = own("lines", "kind role carrier download_mbps upload_mbps")
_LINE_ADDRESSES = {
    "public_addresses": p("lines.public_addresses", order=_LINE_ORDER),
    "public_address": p("lines.public_addresses"),
}
_PUBLIC_OWNER = ("lines.public_addresses", "lines.interface_id", "lines.port_id")
# What a component of a cloud site has (#717).
_CLOUD_ADDRESSES = p("lines.public_addresses", "lines.appliance_id", order=_LINE_ORDER)
_RANGES = addr("appliances.ranges", order=())
_CLOUD_NETWORK = p("networks.cloud_network_id")
_WAY_OUT = p("networks.way_out_id")
# A host's interface on the network of a mesh.
_MESH_INTERFACE = ("interfaces.host_id", "interfaces.network_id", "overlays.network_id")
# The next free address jumps over the gateway and the DHCP range.
_NEXT_IP = ("networks.addresses", "networks.gateway", "networks.dhcp_start", "networks.dhcp_end")
_ALL_PUBLIC = (
    "lines.public_addresses", "lines.site_id", "networks.subnet", "networks.site_id",
)
# "Port 7", "SFP+ 2": what a port without a label is called.
# A prefix (#636) is part of the printed number: one property for the two, so
# nobody reads or changes one without the other.
_PORT_NAME = ("ports.label", "ports.printed_number", "ports.media")
_RANK = p("ports.media", "ports.printed_number")
# What powers a device may be an injector on its cable (#749).
_INJECTOR = ("in_line.kind", "in_line.poe_standard")
_POE_STATE = (
    "ports.links", "ports.poe", "ports.poe_standard", "ports.poe_needed", "appliances.poe_needed", *_INJECTOR,
)
# What a cable passes through, and a line, by the end it is recorded on. Its
# order is the cable's: it tells no name.
_CABLE_PATH = p("ports.links", "in_line", shape="PathStep", order=())
_LINE_PATH = pick(_which("port_id", "interface_id"), {
    end: p(f"lines.{end}", "in_line", shape="PathStep", order=()) for end in ("port_id", "interface_id")
})
# What goes through a position: a cable, or a line of either kind.
_THROUGH = ("in_line.positions", "ports.links", "lines.port_id", "lines.interface_id")
# The end of a cable is a port or an interface; the speed to expect on it is
# made of both (`routers/_link_speed.py`).
_FAR_MEDIA = pick(_by("kind"), {"host": p("interfaces.media"), "appliance": p("ports.media")})
_FAR_SPEED = pick(_by("kind"), {"host": p("interfaces.speed"), "appliance": p("ports.speed")})
_LINK_SPEED = p("ports.links", "ports.speed", "interfaces.speed")
_ROUTE_SUBNET = addr("overlays.routes", "networks.subnet")
_IN_LINE = {
    **own("in_line", "kind model description positions poe_standard site_id"),
    "name": name("in_line.name", "id"),
    "used": p(*_THROUGH, order=()),
}

_FAR_PORT = {
    "appliance_id": KEEP,
    "appliance_name": name("appliances.name", "appliance_id"),
    "appliance_kind": p("appliances.kind"),
    "port_number": p("ports.number"),
    "port_role": p("ports.role"),
    "port_printed_number": p("ports.printed_number"),
    "port_number_prefix": p("ports.printed_number"),
    "port_media": p("ports.media"),
    "port_unnumbered_index": _RANK,
    "port_poe": p("ports.poe"),
    "port_poe_standard": p("ports.poe_standard"),
    "host_id": p("interfaces.host_id"),
    "hostname": name("hosts.hostname", "host_id", "interfaces.host_id"),
    "interface_id": p("interfaces"),
    "interface": label(),
}
_PORT = {
    "number_prefix": p("ports.printed_number"),
    **own("ports", "number printed_number speed media poe poe_standard role mac untagged_vlan tagged_vlans"),
    "label": name("ports.label", "id"),
    "appliance_id": KEEP,
    "bond_id": p("ports.bond"),
    "bridges": p("interfaces.bridged_to_interface_id", shape="PortBridge"),
}
_MESH_SITE = {
    **keep("overlay_id site_id"),
    "routers": p("overlays.members", shape="MeshRouterOut"),
    "entries": p("overlays.routes", shape="MeshEntryOut"),
    "peer_site_ids": p("overlays.members", "overlays.routes"),
    "state": p("overlays.connected"),
}
# An address row says who has the address only to a token that reads that
# owner's address.
_HOST_IP = ("interfaces.ip", "interfaces.host_id")
_APPLIANCE_IP = ("appliances.management_ip", "appliances.addresses")
_ROW_KIND = _by("kind")
_FOUND = p("scans.findings")

SHAPES: dict[str, dict[str, Rule]] = {
    # -- references
    "ref:site": _ref("sites.name"),
    "ref:appliance": _ref("appliances.name"),
    "ref:group": _ref("groups.name"),
    "ref:wifi": _ref("wifis.ssid"),
    "ref:host": _ref("hosts.hostname", "hostname"),
    # -- sites
    "SiteRead": {
        **own("sites", "description latitude longitude image_base64 icon_emoji download_mbps"
              " upload_mbps speedtest_expected cloud region zone color current_public_ip public_ip_updated_at"),
        "name": name("sites.name", "id"),
        "public_addresses": p("lines.public_addresses", "lines.site_id", order=_LINE_ORDER),
        "latest_speedtest": p("sites.speedtest", shape="SiteSpeedtestRead"),
    },
    "SiteSpeedtestRead": {
        **dict.fromkeys(("download_mbps", "upload_mbps", "ping_ms", "measured_at"), p("sites.speedtest")),
        "site_id": KEEP,
        "server": p("sites.speedtest_server"),
        "isp": p("sites.speedtest_server"),
    },
    "SiteOverview": {
        "site_id": KEEP,
        "networks": p("networks.site_id"),
        "subnets": p("networks.site_id", shape="CloudSubnet", order=("networks.subnet",)),
        **dict.fromkeys(
            ("networks_full", "usable", "allocated", "dhcp_pool", "dhcp_clients", "dhcp_free", "free"),
            p("networks.site_id", "networks.usage"),
        ),
        "hosts": p("hosts.site_id"),
        "physical": p("hosts.site_id", "hosts.kind"),
        "virtual": p("hosts.site_id", "hosts.kind"),
        "clusters": p("hosts.site_id", "hosts.cluster_id", "groups", shape="SiteCluster"),
        "appliances": p("appliances.site_id", "appliances.kind", shape="raw"),
        "vpns": p("overlays.site_vpns", shape="SiteVpnRef"),
        "overlay_routes": p("overlays.routes", shape="SiteOverlayRoute"),
        "meshes": p("overlays.members", "overlays.routes", shape="SiteMesh"),
        "uplinks": p("lines.site_id", shape="SiteUplink"),
        "main_public_address": p(*_ALL_PUBLIC, "sites.current_public_ip", *_LINE_ORDER),
        "more_public_addresses": p(*_ALL_PUBLIC),
        "public_addresses": p(*_ALL_PUBLIC, shape="PublicAddressRow", order=_LINE_ORDER),
        "detected": p("sites.current_public_ip", shape="DetectedAddress"),
    },
    "SiteCluster": {
        **_ref("groups.name"),
        "hosts": p("hosts.cluster_id"),
        "guests": p("hosts.cluster_id", "hosts.parent_host_ids"),
    },
    "SiteVpnRef": {
        **keep("id peer_site_id"),
        "name": p("overlays.site_vpns"),
        "local_ip": addr("overlays.tunnel_ip"),
        "peer_ip": addr("overlays.tunnel_ip"),
    },
    "SiteOverlayRoute": {
        **keep("overlay_id network_id redundant"),
        "overlay_name": name("overlays.name", "overlay_id"),
        "provider": p("overlays.provider"),
        "subnet": _ROUTE_SUBNET,
        "state": p("overlays.connected"),
        "peer_site_ids": p("overlays.members"),
    },
    "SiteMesh": {
        **_MESH_SITE,
        "name": name("overlays.name", "overlay_id"),
        "provider": p("overlays.provider"),
        "subnet": addr("overlays.subnet"),
        "network_id": p("overlays.network_id"),
        "external_source": p("overlays.external_source"),
    },
    "SiteUplink": {
        **_LINE,
        **_LINE_ADDRESSES,
        "path": _LINE_PATH,
        "appliance_id": p("lines.port_id"),
        "appliance_name": name("appliances.name", "appliance_id", "lines.port_id"),
        "port_id": p("lines.port_id"),
        "port_number": p("ports.number", "lines.port_id"),
        "port_label": name("ports.label", "port_id", "lines.port_id"),
        "port_media": p("ports.media", "lines.port_id"),
        "printed_number": p("ports.printed_number", "lines.port_id"),
        "number_prefix": p("ports.printed_number", "lines.port_id"),
        "unnumbered_index": p("ports.media", "ports.printed_number", "lines.port_id"),
        "host_id": p("lines.interface_id", "interfaces.host_id"),
        "hostname": name("hosts.hostname", "host_id", "lines.interface_id", "interfaces.host_id"),
        "interface_id": p("lines.interface_id"),
        "interface_label": label("lines.interface_id"),
        "shared_with": p("lines.port_id", "vips.appliance_ids", shape="SiteUplinkRouter"),
        "reported": p("lines.public_addresses", "sites.current_public_ip"),
    },
    "CloudSubnet": {
        "id": KEEP,
        "subnet": addr("networks.subnet"),
        **own("networks", "vlan description"),
        "cloud_network": p("networks.cloud_network_id", shape="ref:appliance"),
        "way_out": p("networks.way_out_id", shape="WayOut"),
        "no_way_out": _WAY_OUT,
    },
    "WayOut": {**_ref("appliances.name"), "kind": p("appliances.kind")},
    "Tunnel": {
        **keep("vpn_id site_id"),
        "site_name": name("sites.name", "site_id"),
        "local_ip": addr("overlays.tunnel_ip"),
        "peer_ip": addr("overlays.tunnel_ip"),
    },
    "SiteUplinkRouter": {
        "appliance_id": KEEP,
        "name": name("appliances.name", "appliance_id"),
    },
    "DetectedAddress": {
        "address": p("sites.current_public_ip"),
        "at": p("sites.public_ip_updated_at"),
        "covered": p(*_ALL_PUBLIC),
    },
    # -- networks
    "NetworkRead": {
        **own("networks", "kind description vlan external_source external_id site_id wifi_ids cloud_network_id"
              " way_out_id"),
        "no_way_out": _WAY_OUT,
        "scan_ignores_pool": p("scans.ignored"),
        **{f: addr(f"networks.{f}") for f in ("subnet", "gateway", "dhcp_start", "dhcp_end", "dhcp_dns")},
    },
    "NetworkUsage": {
        "network_id": KEEP,
        **dict.fromkeys(
            ("usable", "hosts", "dhcp_reserved", "vips", "appliances", "reserved", "reservations",
             "dhcp_pool", "dhcp_clients", "dhcp_leased", "dhcp_free", "used", "free", "full"),
            p("networks.usage"),
        ),
        "gateway": p("networks.usage", "networks.gateway"),
        "next_ip": addr(*_NEXT_IP),
    },
    "next-ip": {"ip": addr(*_NEXT_IP)},
    # A public address whose owner the token can't read: nothing says who has
    # it, not even the kind of the row.
    "x:public-row": {
        "ip": addr("networks.addresses"),
        "gateway": p("networks.gateway"),
        "public_address_id": p("lines.public_addresses"),
    },
    "AddressRow": {
        "ip": addr("networks.addresses"),
        "kind": pick(lambda r: r.get("kind") == "gateway", {
            True: p("networks.addresses", "networks.gateway"), False: p("networks.addresses"),
        }),
        "gateway": p("networks.gateway"),
        "label": pick(lambda r: "public" if r.get("kind") == "reservation" and not r.get("reservation_id")
                      else r.get("kind"), {
            "reserved": p("networks.addresses"),
            "gateway": p("networks.gateway"),
            "member": p("overlays.member_kind"),
            "reservation": p("reservations.note"),
            "public": p("lines.description"),
            **dict.fromkeys(("host", "vip", "appliance"), p("networks.addresses")),
        }),
        "hostname": pick(_ROW_KIND, {
            "host": name("hosts.hostname", "host_id", *_HOST_IP),
            "vip": name("vips.hostname", "vip_id", "vips.ip"),
            "appliance": name("appliances.name", "appliance_id", *_APPLIANCE_IP),
            "member": name("overlays.member_name", "member_id", "overlays.overlay_ip"),
            **dict.fromkeys(("reserved", "gateway", "reservation"), p("networks.addresses")),
        }),
        "member_id": p("overlays.overlay_ip"),
        "host_id": p(*_HOST_IP),
        "host_kind": p("hosts.kind", *_HOST_IP),
        "vip_id": p("vips.ip"),
        "appliance_id": p(*_APPLIANCE_IP),
        "reservation_id": p("reservations.ip"),
        "interface_id": p("interfaces.ip"),
        "interface": pick(_ROW_KIND, {
            "host": label("interfaces.ip"),
            "appliance": p(*_PORT_NAME, *_APPLIANCE_IP),
            **dict.fromkeys(("reserved", "gateway", "vip", "reservation", "member"), p("networks.addresses")),
        }),
        "addressing": p("interfaces.addressing", "interfaces.ip"),
        "mac": pick(_ROW_KIND, {
            "host": p("interfaces.mac", "interfaces.ip"),
            "vip": p("vips.mac", "vips.ip"),
            "appliance": p("appliances.management_mac", "ports.mac", *_APPLIANCE_IP),
            **dict.fromkeys(("reserved", "gateway", "reservation", "member"), p("networks.addresses")),
        }),
        "model": p("appliances.model", *_APPLIANCE_IP),
        "cluster": pick(_ROW_KIND, {
            "vip": p("vips.cluster_id", "vips.ip", shape="ref:group"),
            "host": p("hosts.cluster_id", *_HOST_IP, shape="ref:group"),
            **dict.fromkeys(("reserved", "gateway", "appliance", "reservation", "member"), p("networks.addresses")),
        }),
        "public_address_id": p("lines.public_addresses"),
    },
    # -- scans: the route needs whatever the comparison uses (`_COMPARED`), so
    # what is left to hide is a name. What a device says it is called is usually
    # its recorded name, whoever it turns out to be.
    "ScanRead": {
        **dict.fromkeys(
            ("scanned_at", "stale_at", "method", "answered", "matched", "leases", "silent", "differences"), _FOUND,
        ),
        "network_id": KEEP,
        "subnet": addr("networks.subnet"),
        "site_id": p("networks.site_id"),
        "pool_hidden": p("scans.findings", "scans.ignored"),
        "ignored": p("scans.ignored", shape="ScanIgnoreRead", order=()),
        "findings": p("scans.findings", shape="ScanFinding", order=()),
    },
    "ScanFinding": {
        **dict.fromkeys(("kind", "ip", "port", "pool", "hint", "recorded_in_pool", "count"), _FOUND),
        "name": p("scans.findings", "hosts.hostname", "appliances.name"),
        "macs": p("scans.findings", shape="ScanMac", order=()),
        "recorded": p("scans.findings", order=()),
        "devices": p("scans.findings", shape="ScanParty", order=("hosts.hostname", "appliances.name")),
        "owner": p("scans.findings", shape="ScanParty"),
        "fix": p("scans.findings", shape="ScanFix"),
    },
    "ScanMac": dict.fromkeys(("mac", "vendor"), _FOUND),
    "ScanParty": {
        "kind": _FOUND,
        "id": _FOUND,
        "name": pick(lambda r: "public" if r["kind"] == "reservation" and r["id"] is None else r["kind"], {
            "host": name("hosts.hostname", "id"),
            "appliance": name("appliances.name", "id"),
            "reservation": p("reservations.note"),
            "public": p("lines.description"),
            "gateway": _FOUND,
        }),
    },
    "ScanFix": dict.fromkeys(("kind", "id", "appliance_id", "addressing"), _FOUND),
    "ScanIgnoreRead": dict.fromkeys(("mac", "ip", "note", "vendor", "last_ip", "last_seen_at"), p("scans.ignored")),
    # -- hosts and interfaces
    "HostRead": {
        **own("hosts", "description ssh_options kind role cluster_id parent_host_id parent_host_ids external_source external_id"),
        "hostname": name("hosts.hostname", "id"),
        "label_ids": p("hosts.labels"),
    },
    "HostOverview": {
        **own("hosts", "description ssh_options kind role site_id parent_host_id parent_host_ids external_source external_id"),
        "hostname": name("hosts.hostname", "id"),
        "cluster": p("hosts.cluster_id", shape="ref:group"),
        "derived_cluster": p("hosts.cluster_id", "hosts.parent_host_ids", shape="ref:group"),
        "labels": p("hosts.labels", shape="ref:group"),
        "guest_ids": p("hosts.parent_host_ids"),
        "appliances": p("appliances.parent_host_ids", shape="PlacedAppliance"),
        "interfaces": p("interfaces.host_id", shape="OverviewInterface"),
        "bonds": p("interfaces.host_id", "interfaces.bond", shape="HostBond"),
        "public_addresses": p("lines.public_addresses", "lines.interface_id", "interfaces.host_id",
                              shape="PublicAddressRow", order=_LINE_ORDER),
        "ssh": Rule(_ssh, _SSH, "SshConnect"),
    },
    "SshConnect": keep("command url unavailable"),
    "PlacedAppliance": {
        **_ref("appliances.name"),
        "kind": p("appliances.kind"),
        "current": p("appliances.parent_host_ids"),
    },
    "HostBond": {
        "id": KEEP,
        "name": p("interfaces.name"),
        "mode": p("interfaces.bond"),
        "member_ids": p("interfaces.bond", order=("interfaces.name", "interfaces.ip")),
        "interface_id": p("interfaces.bond"),
    },
    "OverviewInterface": {
        **own("interfaces", "name mac addressing tagged poe_needed media speed bridged_to_interface_id"),
        "label": label(),
        "ip": addr("interfaces.ip"),
        "poe_in": p("interfaces.poe_needed", "ports.links", "ports.poe", "ports.poe_standard", *_INJECTOR),
        "poe_injector": p("interfaces.poe_needed", "ports.links", *_INJECTOR, shape="PoeInjector"),
        "path": _CABLE_PATH,
        "link_speed": _LINK_SPEED,
        "network": p("interfaces.network_id", shape="OverviewNetwork"),
        "bond_id": p("interfaces.bond"),
        "represents_bond_id": p("interfaces.bond"),
        "cabled_to": p("ports.links", shape="CabledTo"),
        "wifi": p("interfaces.wifi_id", shape="OverviewWifi"),
        "bridges": p("interfaces.bridged_to_interface_id", shape="OverviewBridge"),
        "uplink": p("lines.interface_id", shape="UplinkRead"),
        "public_addresses": p("lines.public_addresses", "lines.interface_id", order=_LINE_ORDER),
    },
    "OverviewNetwork": {
        "id": KEEP,
        "subnet": addr("networks.subnet"),
        **own("networks", "vlan description site_id"),
    },
    # No port id to make an alias from: the label itself, or nothing.
    "CabledTo": {**_FAR_PORT, "kind": KEEP, "port_label": p("ports.label"), "media": _FAR_MEDIA, "speed": _FAR_SPEED},
    "OverviewWifi": {
        "wifi_id": KEEP,
        "ssid": name("wifis.ssid", "wifi_id"),
        "aps": p("interfaces.wifi_ap_ids", shape="ref:appliance"),
    },
    "OverviewBridge": {
        "bridge_interface_id": KEEP,
        "host_id": p("interfaces.host_id"),
        "hostname": name("hosts.hostname", "host_id", "interfaces.host_id"),
        "interface": label(),
    },
    "InterfaceRead": {
        **own("interfaces", "mac name tagged addressing poe_needed media speed network_id host_id"
              " bridged_to_interface_id wifi_id wifi_ap_ids"),
        "ip": addr("interfaces.ip"),
        "bond_id": p("interfaces.bond"),
        "represents_bond_id": p("interfaces.bond"),
        "position": p("interfaces.host_id"),
        "public_addresses": p("lines.public_addresses", "lines.interface_id", order=_LINE_ORDER),
    },
    "HostLinkRead": keep("interface_a_id interface_b_id"),
    "InterfaceBridgeRead": keep("vm_interface_id bridge_interface_id"),
    # A bond is a host's or an appliance's.
    "BondRead": {
        "name": pick(_which("host_id", "appliance_id"), {
            "host_id": p("interfaces.name", "interfaces.bond"), "appliance_id": p("ports.bond"),
        }),
        "mode": pick(_which("host_id", "appliance_id"), {
            "host_id": p("interfaces.bond"), "appliance_id": p("ports.bond"),
        }),
        "appliance_id": p("ports.bond"),
        "host_id": p("interfaces.bond", "interfaces.host_id"),
        "member_ids": pick(_which("host_id", "appliance_id"), {
            "host_id": p("interfaces.bond", order=("interfaces.name", "interfaces.ip")),
            "appliance_id": p("ports.bond", order=("ports.number",)),
        }),
        "interface_id": p("interfaces.bond"),
        "network_id": p("interfaces.network_id", "interfaces.bond"),
        "ip": addr("interfaces.ip", "interfaces.bond"),
    },
    # -- appliances and ports
    "ApplianceRead": {
        **own("appliances", "kind model description management_mac managed poe_needed wireless_uplink_id"
              " virtual integrated_ap external_source external_id site_id wifi_ids parent_host_ids"),
        "name": name("appliances.name", "id"),
        "management_ip": addr("appliances.management_ip"),
        "management_network_id": p("appliances.network_ids"),
        "parent_host_id": p("appliances.parent_host_ids"),
        "panel_layout": p("appliances.panel_layout", shape="raw"),
        "addresses": p("appliances.addresses", shape="ApplianceAddressRead"),
        "ranges": _RANGES,
        "cloud_network_id": p("appliances.cloud_network_id"),
        "public_addresses": _CLOUD_ADDRESSES,
        "way_out_network_ids": p("networks.way_out_id", order=("networks.subnet",)),
        "subnet_ids": p("networks.cloud_network_id", order=("networks.subnet",)),
        "ports": p("ports", shape="AppliancePortRead"),
        "links": p("ports.links", shape="ApplianceLinkRead"),
    },
    "ApplianceAddressRead": {
        "network_id": p("appliances.network_ids"),
        "ip": addr("appliances.addresses"),
        "port_id": p("ports"),
    },
    "AppliancePortRead": {**_PORT, "poe_needed": p("ports.poe_needed")},
    "PortBridge": {
        "interface_id": KEEP,
        "label": label(),
        "host_id": p("interfaces.host_id"),
        "hostname": name("hosts.hostname", "host_id", "interfaces.host_id"),
    },
    "ApplianceLinkRead": {
        "port_id": KEEP,
        "peer_port_id": KEEP,
        "peer_interface_id": p("interfaces"),
    },
    "ApplianceOverview": {
        **own("appliances", "kind model description site_id management_mac virtual parent_host_ids"
              " managed poe_needed integrated_ap external_source external_id"),
        "name": name("appliances.name", "id"),
        "management_ip": addr("appliances.management_ip"),
        "management_network": p("appliances.network_ids", shape="ApplianceNetwork"),
        "management_gateway": addr("networks.gateway", "appliances.network_ids", "appliances.management_ip"),
        "parent_host_id": p("appliances.parent_host_ids"),
        "parents": p("appliances.parent_host_ids", shape="ref:host"),
        "cluster": p("appliances.parent_host_ids", "hosts.cluster_id", shape="ref:group"),
        "pair": p("vips.appliance_ids", shape="ref:appliance"),
        "addresses": p("appliances.addresses", shape="OverviewAddress"),
        "panel_layout": p("appliances.panel_layout", shape="raw"),
        "wifis": p("appliances.wifi_ids", shape="ref:wifi"),
        "wifi_clients": p("appliances.wifi_ids", "interfaces.wifi_id", "interfaces.wifi_ap_ids",
                          "interfaces.network_id", "interfaces.host_id", shape="ApplianceWifiClient"),
        "wireless_path": p("appliances.wireless_uplink_id", shape="AirHop", order=()),
        "wireless_path_peer": p("appliances.wireless_uplink_id", "ports.links", shape="PortPeer"),
        "wireless_aps": p("appliances.wireless_uplink_id", shape="AirChild"),
        "ports": p("ports", shape="OverviewPort", order=("ports.number",)),
        "bonds": p("ports.bond", shape="PortBond"),
        # A component's own, or what comes in on a router's ports.
        "public_addresses": pick(_on_cloud, {
            on_cloud: p("lines.public_addresses", holder, "networks.subnet",
                        shape="PublicAddressRow", order=_LINE_ORDER)
            for on_cloud, holder in ((True, "lines.appliance_id"), (False, "lines.port_id"))
        }),
        "ranges": _RANGES,
        "cloud_network": p("appliances.cloud_network_id", shape="ref:appliance"),
        "subnets": p("networks.cloud_network_id", shape="CloudSubnet", order=("networks.subnet",)),
        "way_out_of": p("networks.way_out_id", shape="CloudSubnet", order=("networks.subnet",)),
        "tunnels": p("overlays.site_vpns", "overlays.tunnel_ip", "lines.public_addresses", "lines.appliance_id",
                     shape="Tunnel"),
    },
    "ApplianceNetwork": {
        "id": KEEP,
        "subnet": addr("networks.subnet"),
        **own("networks", "vlan description"),
    },
    "OverviewAddress": {
        "network": p("appliances.network_ids", shape="ApplianceNetwork"),
        "ip": addr("appliances.addresses"),
        "port_id": p("ports"),
        "gateway": p("networks.gateway"),
    },
    "ApplianceWifiClient": {
        **keep("wifi_id pinned host_id interface_id"),
        "ssid": name("wifis.ssid", "wifi_id"),
        "hostname": name("hosts.hostname", "host_id"),
        "interface": label(),
        "ip": addr("interfaces.ip"),
        "addressing": p("interfaces.addressing"),
    },
    "AirHop": {**_ref("appliances.name"), "model": p("appliances.model")},
    "AirChild": {
        **_ref("appliances.name"),
        "model": p("appliances.model"),
        "then": p("appliances.wireless_uplink_id", shape="ref:appliance"),
    },
    "PortPeer": {
        **_FAR_PORT,
        "kind": KEEP,
        "port_id": p("ports"),
        "port_label": name("ports.label", "port_id"),
        "poe_needed": pick(_by("kind"), {
            "host": p("interfaces.poe_needed"),
            "appliance": p("ports.poe_needed", "appliances.poe_needed"),
        }),
        "media": _FAR_MEDIA, "speed": _FAR_SPEED,
        "host_kind": p("hosts.kind", "interfaces.host_id"),
        "interface_ip": addr("interfaces.ip"),
        "interface_addressing": p("interfaces.addressing"),
        "bond_name": p("interfaces.name", "interfaces.bond"),
        "bond_ip": addr("interfaces.ip", "interfaces.bond"),
        "bond_addressing": p("interfaces.addressing", "interfaces.bond"),
    },
    "OverviewPort": {
        **_PORT,
        "unnumbered_index": _RANK,
        # An access point's own need is the one of its uplink.
        "poe_needed": p("ports.poe_needed", "appliances.poe_needed"),
        "poe_out": p(*_POE_STATE, "interfaces.poe_needed"),
        "poe_in": p(*_POE_STATE),
        "poe_injector": p(*_POE_STATE, shape="PoeInjector"),
        "path": _CABLE_PATH,
        "link_speed": _LINK_SPEED,
        "peer": p("ports.links", shape="PortPeer"),
        "uplink": p("lines.port_id", shape="UplinkRead"),
    },
    "PortBond": {
        "id": KEEP,
        "name": p("ports.bond"),
        "mode": p("ports.bond"),
        "member_ids": p("ports.bond", order=("ports.number",)),
    },
    # -- in-line devices
    "PathStep": {
        "device_id": KEEP,
        "name": name("in_line.name", "device_id"),
        "kind": p("in_line.kind"),
        "position": p("in_line.positions"),
    },
    "PathRead": {"path": _CABLE_PATH},
    "PoeInjector": {**_ref("in_line.name"), "poe_standard": p("in_line.poe_standard")},
    "InLineDeviceRead": _IN_LINE,
    "InLineOverview": {**_IN_LINE, "passes": p(*_THROUGH, "interfaces", shape="InLinePass", order=())},
    "InLinePass": {
        "position": KEEP,
        "a": p(shape="PortPeer"),
        "b": p(shape="PortPeer"),
        "uplink": p(shape="PassLine"),
        "path": p("in_line", shape="PathStep", order=()),
        "powers": p(*_POE_STATE, "interfaces.poe_needed"),
    },
    "PassLine": {"id": KEEP, **own("lines", "kind carrier")},
    # -- lines and public addresses
    "UplinkRead": {
        **_LINE,
        **_LINE_ADDRESSES,
        "path": _LINE_PATH,
        "port_id": p("lines.port_id"),
        "interface_id": p("lines.interface_id"),
    },
    "PublicAddressRead": {
        "address": p("lines.public_addresses"),
        "description": p("lines.description"),
        "site_id": p("lines.site_id"),
        "derived_site_id": p("lines.site_id"),
        "uplink_id": KEEP,
        "interface_id": p("lines.interface_id"),
        "vip_id": p("lines.interface_id"),
        "port_id": p("lines.port_id"),
        "appliance_id": p("lines.appliance_id"),
    },
    "PublicAddressRow": {
        **keep("depth uplink_id listed_uplink_id private"),
        "address": p("lines.public_addresses"),
        "derived_site_id": p("lines.site_id"),
        # On nobody and on a component look the same to who isn't told of these.
        "holder": pick(lambda r: (r.get("holder") or {}).get("kind") in (None, "appliance"), {
            False: p("lines.interface_id", "lines.port_id", shape="PublicAddressHolder"),
            True: p("lines.interface_id", "lines.port_id", "lines.appliance_id", shape="PublicAddressHolder"),
        }),
        "network_id": p("networks.subnet"),
        "network_used": p("networks.usage"),
        # No id = a registered network, with its own description.
        "description": pick(lambda r: bool(r.get("id")), {
            True: p("lines.description"), False: p("networks.description"),
        }),
        "seen": p("sites.current_public_ip"),
    },
    "PublicAddressHolder": {
        "kind": KEEP,
        "name": pick(_ROW_KIND, {
            "interface": name("hosts.hostname", "host_id", "interfaces.host_id"),
            "vip": name("vips.hostname", "id"),
            **dict.fromkeys(("port", "appliance"), name("appliances.name", "appliance_id")),
        }),
        "label": pick(_ROW_KIND, {
            "interface": label(),
            "vip": p("vips.hostname"),
            "port": name("ports.label", "port_id"),
            "appliance": KEEP,  # it has none
        }),
        "ip": pick(_ROW_KIND, {
            "interface": addr("interfaces.ip"), "vip": addr("vips.ip"), "port": addr("ports"), "appliance": KEEP,
        }),
        "host_id": p("interfaces.host_id"),
        "appliance_id": KEEP,
        "appliance_name": name("appliances.name", "appliance_id"),
        "port_id": KEEP,
        "printed_number": p("ports.printed_number"),
        "number_prefix": p("ports.printed_number"),
        "unnumbered_index": _RANK,
        "media": p("ports.media"),
        "site_id": p("lines.site_id"),
        "site_name": name("sites.name", "site_id", "lines.site_id"),
    },
    # -- Wi-Fis
    "WifiRead": {
        **own("wifis", "description password band security network_ids"),
        "ssid": name("wifis.ssid", "id"),
    },
    "WifiOverview": {
        "wifi_id": KEEP,
        "sites": p("wifis.network_ids", "networks.site_id", "appliances.wifi_ids", "appliances.site_id",
                   shape="WifiSite"),
        "networks": p("wifis.network_ids", shape="WifiNetwork"),
        "aps": p("appliances.wifi_ids", shape="WifiAp"),
        "clients": p("interfaces.wifi_id", "interfaces.host_id", shape="WifiClient"),
    },
    "WifiSite": {
        **keep("site_id via_ap_ids via_network_ids"),
        "via_ap_ids": p("appliances.wifi_ids"),
        "via_network_ids": p("wifis.network_ids"),
        "name": name("sites.name", "site_id"),
    },
    "WifiNetwork": {
        "id": KEEP,
        "subnet": addr("networks.subnet"),
        **own("networks", "description vlan site_id"),
    },
    "WifiAp": {
        **_ref("appliances.name"),
        "model": p("appliances.model"),
        "site_id": p("appliances.site_id"),
        "management_ip": addr("appliances.management_ip"),
    },
    "WifiClient": {
        **keep("host_id interface_id"),
        "hostname": name("hosts.hostname", "host_id"),
        "interface": label(),
        "ip": addr("interfaces.ip"),
        "addressing": p("interfaces.addressing"),
        "network_id": p("interfaces.network_id"),
        "aps": p("interfaces.wifi_ap_ids", shape="ref:appliance"),
    },
    "WifiVaultState": {"enabled": KEEP, "vault": p("wifis.password", shape="raw")},
    # -- the rest
    "VipRead": {
        **own("vips", "description mac cluster_id external_source external_id network_id"),
        "hostname": name("vips.hostname", "id"),
        "ip": addr("vips.ip"),
        "appliance_ids": p("vips.appliance_ids", order=("appliances.name",)),
        "public_addresses": p("lines.public_addresses", "lines.interface_id", order=_LINE_ORDER),
    },
    "IpReservationRead": {**own("reservations", "note network_id"), "ip": addr("reservations.ip")},
    "ClusterRead": {"name": name("groups.name", "id"), "description": p("groups.description")},
    "LabelRead": {"name": name("groups.name", "id"), "description": p("groups.description")},
    # A number needs what its list needs.
    "Counts": {
        **{area: p(area) for area in ("sites", "networks", "hosts", "appliances", "vips", "wifis")},
        "clusters": p("groups"), "labels": p("groups"), "in_line_devices": p("in_line"),
    },
    "PageRead": {"title": name("pages.title", "id"), "body": p("pages.body"), "revision": KEEP},
    # -- overlays
    "OverlayRead": {
        **own("overlays", "provider topology description external_source external_id network_id"),
        "name": name("overlays.name", "id"),
        "subnet": addr("overlays.subnet"),
    },
    "OverlayMemberRead": {
        **own("overlays", "connected last_seen client_version external_source external_id"),
        "name": name("overlays.member_name", "id"),
        "kind": p("overlays.member_kind"),
        "overlay_ip": addr("overlays.overlay_ip"),
        "is_router": p("overlays.routes"),
        "overlay_id": KEEP,
        "host_id": p("overlays.members"),
        "appliance_id": p("overlays.members"),
    },
    "OverlayRouteRead": {
        **keep("overlay_id site_id network_id metric masquerade enabled"),
        "subnet": _ROUTE_SUBNET,
        "name": name("overlays.route_name", "id"),
        "router_member_id": p("overlays.members"),
        "external_source": p("overlays.external_source"),
        "external_id": p("overlays.external_id"),
    },
    "SiteVpnRead": {
        **keep("site_a_id site_b_id"),
        "ip_a": addr("overlays.tunnel_ip"),
        "ip_b": addr("overlays.tunnel_ip"),
    },
    "MeshSiteOut": _MESH_SITE,
    "MeshRouterOut": {
        **keep("member_id host_id appliance_id"),
        "hostname": pick(_which("host_id", "appliance_id"), {
            "host_id": name("hosts.hostname", "host_id"),
            "appliance_id": name("appliances.name", "appliance_id"),
        }),
        "interface_id": p(*_MESH_INTERFACE),
        "interface_label": label(*_MESH_INTERFACE),
        "ip": addr("overlays.overlay_ip", "interfaces.ip", *_MESH_INTERFACE),
    },
    "MeshEntryOut": {
        "name": p("overlays.route_name"),
        "subnets": _ROUTE_SUBNET,
        "network_ids": p("overlays.routes"),
        "router_member_ids": p("overlays.members"),
        "state": p("overlays.connected"),
        "redundant": p("overlays.routes"),
    },
}

# ----------------------------------------------------------------- topology

_TOPO_BOND = {"bond_id": p("interfaces.bond"), "bond_name": p("interfaces.name", "interfaces.bond")}


def _node(area: str, label_rule: Rule, site: Rule, data: dict[str, Rule]) -> None:
    kind = area.removesuffix("s")
    SHAPES[f"node:{kind}"] = {
        **keep("id type"), "label": label_rule, "site_id": site, "data": p(area, shape=f"node-data:{kind}"),
    }
    # Not `data:<kind>`: that is an edge's, and there is an `overlay` of each.
    SHAPES[f"node-data:{kind}"] = data


def _node_name(prop: str) -> Rule:
    """The label of a node, whose id is `<type>:<uuid>`."""
    def apply(value: Any, row: dict, limits: Limits) -> Any:
        return name(prop, "id").apply(value, {"id": str(row.get("id")).partition(":")[2]}, limits)

    return Rule(apply, (prop,))


# The site's and the overlay's data repeats the label and has no id to make an
# alias from: `apply_topology` puts one there.
_node("sites", _node_name("sites.name"), KEEP, {"name": name("sites.name", "id")})
_node("networks", addr("networks.subnet"), p("networks.site_id"), {
    "subnet": addr("networks.subnet"), "vlan": p("networks.vlan"), "overlay": p("networks.kind"),
    "cloud_network_id": _CLOUD_NETWORK, "way_out_id": _WAY_OUT, "no_way_out": _WAY_OUT,
})
_node("appliances", _node_name("appliances.name"), p("appliances.site_id"), {
    "kind": p("appliances.kind"),
    "ranges": _RANGES,
    "cloud_network_id": p("appliances.cloud_network_id"),
    "management_ip": addr("appliances.management_ip"),
    "addresses": p("appliances.addresses", shape="ApplianceAddressRead"),
    "ports": p("ports", shape="data:port", order=("ports.number",)),
})
SHAPES["data:port"] = {
    "number_prefix": p("ports.printed_number"),
    **own("ports", "number printed_number speed media role"),
    "label": name("ports.label", "id"),
    "unnumbered_index": _RANK,
    "bond_id": p("ports.bond"),
    "bond_name": p("ports.bond"),
}
_node("hosts", _node_name("hosts.hostname"), p("hosts.site_id"), {
    "kind": p("hosts.kind"),
    "interfaces": p("interfaces.host_id", shape="data:interface"),
})
SHAPES["data:interface"] = {
    "name": label(), "ip": addr("interfaces.ip"), **own("interfaces", "network_id speed"), **_TOPO_BOND,
}
_node("vips", _node_name("vips.hostname"), p("vips.network_id", "networks.site_id"), {
    "ip": addr("vips.ip"), "network_id": p("vips.network_id"),
})
_node("overlays", _node_name("overlays.name"), KEEP, {
    "name": name("overlays.name", "id"),
    "provider": p("overlays.provider"),
    "topology": p("overlays.topology"),
    "subnet": addr("overlays.subnet"),
    "member_count": p("overlays.members"),
    "route_count": p("overlays.routes"),
})

# The end of a cable is a port or a host's interface, and so is its bond.
_CABLE_END = {
    f"{end}_{field}": rule
    for end in ("source", "target")
    for field, rule in {
        "port_id": p("ports"),
        "interface_id": p("interfaces"),
        "bond_id": pick(_which(f"{end}_port_id", f"{end}_interface_id"), {
            f"{end}_port_id": p("ports.bond"), f"{end}_interface_id": p("interfaces.bond"),
        }),
        "bond_name": pick(_which(f"{end}_port_id", f"{end}_interface_id"), {
            f"{end}_port_id": p("ports.bond"),
            f"{end}_interface_id": p("interfaces.name", "interfaces.bond"),
        }),
    }.items()
}
_SITE_SUBNETS = p("overlays.routes", shape="data:site-subnet")
SHAPES |= {
    "data:membership": keep("network_id"),
    "data:cable": {**_CABLE_END, "link_speed": _LINK_SPEED, "path": _CABLE_PATH},
    "data:wireless": {},
    "data:bridge": keep("source_interface_id target_interface_id"),
    "data:containment": {},
    "data:vpn": {"ip_a": addr("overlays.tunnel_ip"), "ip_b": addr("overlays.tunnel_ip")},
    "data:overlay-member": {
        **keep("member_id appliance_id"),
        "name": name("overlays.member_name", "member_id"),
        "kind": p("overlays.member_kind"),
        # On a mesh with a range it is the address of the host's interface.
        "overlay_ip": addr("overlays.overlay_ip", "interfaces.ip", *_MESH_INTERFACE),
        "is_router": p("overlays.routes"),
        **own("overlays", "connected last_seen client_version"),
    },
    "data:overlay-route": {
        **keep("site_id exact redundant"),
        "subnet": _ROUTE_SUBNET,
        "state": p("overlays.connected"),
        "active_router_member_id": p("overlays.members", "overlays.connected"),
        "routers": p("overlays.members", shape="data:router"),
    },
    "data:router": {
        **keep("member_id host_id appliance_id metric masquerade enabled"),
        "connected": p("overlays.connected"),
    },
    "data:overlay": {
        "overlay_id": KEEP,
        "overlay_name": name("overlays.name", "overlay_id"),
        "provider": p("overlays.provider"),
        "topology": p("overlays.topology"),
        "subnets_at_source": _SITE_SUBNETS,
        "subnets_at_target": _SITE_SUBNETS,
    },
    "data:site-subnet": {
        **keep("redundant router_count"), "subnet": _ROUTE_SUBNET, "state": p("overlays.connected"),
    },
}

# What it takes to see that an edge is there: by kind, and by the type of the
# node it starts from where that changes it.
EDGES: dict[str, dict[str, tuple[str, ...]]] = {
    "membership": {
        "host": ("interfaces.host_id", "interfaces.network_id"),
        "vip": ("vips.network_id",),
        "appliance": ("appliances.network_ids",),
    },
    "cable": {"": ("ports.links",), "host": ("ports.links", "interfaces.host_id")},
    "wireless": {"": ("appliances.wireless_uplink_id",)},
    "bridge": {"": ("interfaces.bridged_to_interface_id", "interfaces.host_id")},
    "containment": {"network": ("networks.site_id",), "appliance": ("appliances.site_id",)},
    "vpn": {"": ("overlays.site_vpns",)},
    "overlay-member": {"": ("overlays.members",)},
    "overlay-route": {"": ("overlays.routes",)},
    "overlay": {"": ("overlays.members", "overlays.routes")},
}


def _edge_shown(edge: dict, limits: Limits) -> bool:
    by_source = EDGES.get(edge["kind"], {})
    needs = by_source.get(edge["source"].partition(":")[0], by_source.get(""))
    if needs is None or limits.missing(needs):
        return False
    # A cable's host end is at the target.
    return edge["kind"] != "cable" or not edge["target"].startswith("host:") or limits.has("interfaces.host_id")


def apply_topology(answer: dict, limits: Limits) -> dict:
    """Nodes of an area that is off and edges the token can't read are left out,
    and named in the answer's `_withheld`."""
    withheld: set[str] = set()
    nodes, seen = [], set()
    for node in answer["nodes"]:
        area = f"{node['type']}s"
        if area not in limits.areas or f"node:{node['type']}" not in SHAPES:
            continue
        row = {**node, "data": dict(node["data"])}
        if "name" in row["data"]:
            row["data"]["id"] = node["id"].partition(":")[2]
        shown = apply_shape(f"node:{node['type']}", row, limits)
        if "name" in row["data"]:
            shown["data"].pop("id", None)
        nodes.append(shown)
        seen.add(node["id"])
    for area in ("sites", "networks", "appliances", "hosts", "vips", "overlays"):
        if area not in limits.areas:
            withheld.add(f"nodes.{area.removesuffix('s')}")
    edges = []
    for edge in answer["edges"]:
        if edge["source"] not in seen or edge["target"] not in seen or not _edge_shown(edge, limits):
            continue
        shown = {k: edge[k] for k in ("id", "source", "target", "layer", "kind")}
        shown["data"] = apply_shape(f"data:{edge['kind']}", edge["data"], limits)
        if edge["kind"] == "overlay-route" and shown["data"].get("subnet") is None:
            # Its id is made of the subnet.
            shown["id"] = "overlay-route:" + hashlib.sha256(
                json.dumps([edge["source"], edge["target"], shown["data"]], sort_keys=True).encode()
            ).hexdigest()[:16]
        edges.append(shown)
    for kind, by_source in EDGES.items():
        if any(limits.missing(needs) for needs in by_source.values()):
            withheld.add(f"edges.{kind}")
    out = {
        "meta": answer["meta"],
        "nodes": sorted(nodes, key=_sort_key),
        "edges": sorted(edges, key=_sort_key),
    }
    if withheld:
        out[WITHHELD] = sorted(withheld)
    return out


# ------------------------------------------------------------------- export

_EXTERNAL_REFS = "external_source external_id"
_table = lambda *needs, shape: p(*needs, shape=shape, order=())  # noqa: E731  (by creation date)

SHAPES |= {
    "export": {
        "$schema": KEEP,
        "exported_at": KEEP,
        "exported_by": NEVER,
        "wifi_vault": p("wifis.password", shape="raw"),
        "sites": _table("sites", shape="x:site"),
        "wifis": _table("wifis", shape="x:wifi"),
        "labels": _table("groups", shape="x:group"),
        "clusters": _table("groups", shape="x:group"),
        "networks": _table("networks", shape="x:network"),
        "hosts": _table("hosts", shape="x:host"),
        "interfaces": _table("interfaces", shape="x:interface"),
        "vips": _table("vips", shape="x:vip"),
        "ip_reservations": _table("reservations", shape="x:reservation"),
        "site_vpns": _table("overlays.site_vpns", shape="x:site-vpn"),
        "overlays": _table("overlays", shape="x:overlay"),
        "overlay_members": _table("overlays.members", shape="x:member"),
        "overlay_routes": _table("overlays.routes", shape="x:route"),
        "appliances": _table("appliances", shape="x:appliance"),
        "appliance_ports": _table("ports", shape="x:port"),
        "in_line_devices": _table("in_line", shape="x:in-line"),
        "uplinks": _table("lines", shape="x:line"),
        "public_addresses": _table("lines.public_addresses", shape="x:public"),
        "appliance_links": _table("ports.links", shape="x:cable"),
        "host_links": _table("ports.links", "interfaces", shape="x:host-cable"),
        "interface_bridges": _table("interfaces.bridged_to_interface_id", shape="x:bridge"),
        "bonds": _table(shape="x:bond"),
        "pages": _table("pages", shape="x:page"),
    },
    "x:site": {
        **own("sites", "description latitude longitude image_base64 icon_emoji download_mbps"
              " upload_mbps speedtest_expected cloud region zone color"),
        "_ref": KEEP, "name": name("sites.name", "_ref"),
    },
    "x:wifi": {
        **own("wifis", "description password band security"),
        "_ref": KEEP, "ssid": name("wifis.ssid", "_ref"),
    },
    "x:group": {"_ref": KEEP, "name": name("groups.name", "_ref"), "description": p("groups.description")},
    "x:network": {
        "_ref": KEEP,
        **own("networks", f"description vlan kind {_EXTERNAL_REFS}"),
        **{f: addr(f"networks.{f}") for f in ("subnet", "gateway", "dhcp_start", "dhcp_end", "dhcp_dns")},
        "site_ref": p("networks.site_id"),
        "wifi_refs": p("networks.wifi_ids"),
        "cloud_network_ref": _CLOUD_NETWORK,
        "way_out_ref": _WAY_OUT,
        "no_way_out": _WAY_OUT,
        "scan_ignores_pool": p("scans.ignored"),
        "scan_ignores": p("scans.ignored", shape="x:scan-ignore", order=()),
    },
    "x:scan-ignore": dict.fromkeys(("mac", "ip", "note"), p("scans.ignored")),
    "x:host": {
        "_ref": KEEP,
        **own("hosts", f"description ssh_options kind role {_EXTERNAL_REFS}"),
        "hostname": name("hosts.hostname", "_ref"),
        "label_refs": p("hosts.labels"),
        "cluster_ref": p("hosts.cluster_id"),
        "parent_host_ref": p("hosts.parent_host_id"),
        "parent_host_refs": p("hosts.parent_host_ids"),
    },
    "x:interface": {
        "_ref": KEEP,
        **own("interfaces", "name mac tagged addressing poe_needed media speed"),
        "ip": addr("interfaces.ip"),
        "host_ref": p("interfaces.host_id"),
        "network_ref": p("interfaces.network_id"),
        "bridged_to_ref": p("interfaces.bridged_to_interface_id"),
        "position": p("interfaces.host_id"),
        "wifi_ref": p("interfaces.wifi_id"),
        "wifi_ap_refs": p("interfaces.wifi_id", "interfaces.wifi_ap_ids"),
    },
    "x:vip": {
        "_ref": KEEP,
        **own("vips", f"description mac {_EXTERNAL_REFS}"),
        "hostname": name("vips.hostname", "_ref"),
        "ip": addr("vips.ip"),
        "network_ref": p("vips.network_id"),
        "cluster_ref": p("vips.cluster_id"),
        "appliance_refs": p("vips.appliance_ids"),
    },
    "x:reservation": {
        "network_ref": p("reservations.network_id"),
        "ip": addr("reservations.ip"),
        "note": p("reservations.note"),
    },
    "x:site-vpn": {
        **keep("site_a_ref site_b_ref"),
        "ip_a": addr("overlays.tunnel_ip"),
        "ip_b": addr("overlays.tunnel_ip"),
    },
    "x:overlay": {
        "_ref": KEEP,
        **own("overlays", "provider topology description"),
        "name": name("overlays.name", "_ref"),
        "subnet": addr("overlays.subnet"),
        "network_ref": p("overlays.network_id"),
    },
    "x:member": {
        **keep("_ref overlay_ref host_ref appliance_ref"),
        "name": name("overlays.member_name", "_ref"),
        "kind": p("overlays.member_kind"),
        "overlay_ip": addr("overlays.overlay_ip"),
        "is_router": p("overlays.routes"),
        **own("overlays", "connected last_seen client_version"),
    },
    "x:route": {
        **keep("overlay_ref site_ref network_ref metric masquerade enabled"),
        "subnet": _ROUTE_SUBNET,
        # A route has no `_ref` to make an alias from.
        "name": p("overlays.route_name"),
        "router_member_ref": p("overlays.members"),
    },
    "x:appliance": {
        "_ref": KEEP,
        **own("appliances", f"kind model description management_mac managed poe_needed virtual"
              f" integrated_ap {_EXTERNAL_REFS}"),
        "name": name("appliances.name", "_ref"),
        "site_ref": p("appliances.site_id"),
        "management_ip": addr("appliances.management_ip"),
        "management_network_ref": p("appliances.network_ids"),
        "addresses": p("appliances.addresses", shape="x:address"),
        "wireless_uplink_ref": p("appliances.wireless_uplink_id"),
        "ranges": _RANGES,
        "cloud_network_ref": p("appliances.cloud_network_id"),
        "parent_refs": p("appliances.parent_host_ids"),
        "parent_ref": p("appliances.parent_host_ids"),
        "wifi_refs": p("appliances.wifi_ids"),
        "panel_layout": p("appliances.panel_layout", shape="raw"),
    },
    "x:address": {
        "network_ref": p("appliances.network_ids"),
        "ip": addr("appliances.addresses"),
        "port_ref": p("ports"),
    },
    "x:port": {
        **keep("_ref appliance_ref"),
        "number_prefix": p("ports.printed_number"),
        **own("ports", "number printed_number speed media poe poe_standard poe_needed role mac"
              " untagged_vlan tagged_vlans"),
        "label": name("ports.label", "_ref"),
        "bridge_refs": p("interfaces.bridged_to_interface_id"),
    },
    "x:line": {
        "_ref": KEEP,
        **_LINE,
        "port_ref": p("lines.port_id"),
        "interface_ref": p("lines.interface_id"),
        "path": pick(_which("port_ref", "interface_ref"), {
            f"{end}_ref": p(f"lines.{end}_id", "in_line", shape="x:step", order=()) for end in ("port", "interface")
        }),
    },
    "x:in-line": {
        "_ref": KEEP,
        **own("in_line", "kind model description positions poe_standard"),
        "name": name("in_line.name", "_ref"),
        "site_ref": p("in_line.site_id"),
    },
    "x:step": {"device_ref": KEEP, "position": p("in_line.positions")},
    "x:public": {
        "address": KEEP,
        "uplink_ref": KEEP,
        "site_ref": p("lines.site_id"),
        "interface_ref": p("lines.interface_id"),
        "vip_ref": p("lines.interface_id"),
        "port_ref": p("lines.port_id"),
        "appliance_ref": p("lines.appliance_id"),
        "description": p("lines.description"),
    },
    "x:cable": {
        **keep("port_ref peer_port_ref"), "peer_interface_ref": p("interfaces"),
        "path": p("in_line", shape="x:step", order=()),
    },
    "x:host-cable": {
        **keep("interface_a_ref interface_b_ref"), "path": p("in_line", shape="x:step", order=()),
    },
    "x:bridge": keep("vm_interface_ref bridge_interface_ref"),
    "x:bond": {
        "_ref": KEEP,
        "name": pick(_which("host_ref", "appliance_ref"), {
            "host_ref": p("interfaces.name", "interfaces.bond"), "appliance_ref": p("ports.bond"),
        }),
        "mode": pick(_which("host_ref", "appliance_ref"), {
            "host_ref": p("interfaces.bond"), "appliance_ref": p("ports.bond"),
        }),
        "appliance_ref": p("ports.bond"),
        "host_ref": p("interfaces.bond", "interfaces.host_id"),
        "member_refs": pick(_which("host_ref", "appliance_ref"), {
            "host_ref": p("interfaces.bond", order=("interfaces.name", "interfaces.ip")),
            "appliance_ref": p("ports.bond", order=("ports.number",)),
        }),
        "interface_ref": p("interfaces.bond"),
    },
    "x:page": {"_ref": KEEP, "title": name("pages.title", "_ref"), "body": p("pages.body")},
}


def apply_shape(shape: str, row: dict, limits: Limits) -> dict:
    """`row` with what the token can't read as null, and named in `_withheld`,
    next to what its sites (#742) left out before."""
    rules = SHAPES[shape]
    out, withheld = {}, set(row.get(WITHHELD, ()))
    for field, value in row.items():
        if field == WITHHELD:
            continue
        rule = rules.get(field) or COMMON.get(field, NEVER)
        shown = rule.apply(value, row, limits)
        if shown is HIDDEN:
            withheld.add(field)
            shown = None
        out[field] = shown
    if withheld:
        out[WITHHELD] = sorted(withheld)
    return out


# ------------------------------------------------------------------- routes

@dataclass(frozen=True)
class Route:
    needs: tuple[str, ...]
    shape: Optional[str]  # None = text: the route writes only what `needs` names
    # query parameter -> what filtering on it tells
    filters: dict[str, tuple[str, ...]]


def _route(*needs: str, shape: Optional[str], **filters: Any) -> Route:
    return Route(needs, shape, {k: (v,) if isinstance(v, str) else v for k, v in filters.items()})


# What both inventories print, real names only: a machine has to connect with it.
_INVENTORY = (
    "groups.name", "hosts.labels", "hosts.hostname", "interfaces.host_id", "interfaces.ip",
    "interfaces.addressing", "interfaces.network_id",
)

# What the comparison of a scan looks at: whether there is a difference would
# tell what the token can't read.
_COMPARED = (
    "networks.subnet", "networks.gateway", "networks.dhcp_start", "networks.dhcp_end", "networks.addresses",
    "interfaces.ip", "interfaces.mac", "interfaces.addressing", "interfaces.host_id", "interfaces.network_id",
    "appliances.management_ip", "appliances.management_mac", "appliances.addresses", "appliances.network_ids",
    "appliances.virtual", "ports.mac", "vips.ip", "vips.network_id", "reservations.ip", "reservations.network_id",
    # A public address is the network's when it comes in at its site.
    "lines.public_addresses", "lines.interface_id", "lines.port_id", "lines.appliance_id", "lines.site_id",
    "networks.site_id",
    # What is ignored is not found.
    "scans.ignored",
)

# path -> what the token must read at all, and the shape of the answer.
ROUTES: dict[str, Route] = {
    "/api/sites": _route("sites", shape="SiteRead"),
    "/api/sites/{site_id}": _route("sites", shape="SiteRead"),
    "/api/sites/overview": _route("sites", shape="SiteOverview", site_id=()),
    "/api/sites/{site_id}/speedtests": _route("sites.speedtest", shape="SiteSpeedtestRead", limit=(), since=()),
    "/api/networks": _route("networks", shape="NetworkRead", external_source="networks.external_source"),
    "/api/networks/{network_id}": _route("networks", shape="NetworkRead"),
    "/api/networks/usage": _route("networks.usage", shape="NetworkUsage"),
    "/api/networks/{network_id}/next-ip": _route(*_NEXT_IP, shape="next-ip"),
    "/api/networks/{network_id}/addresses": _route("networks.addresses", shape="AddressRow"),
    "/api/networks/{network_id}/scan": _route("scans.findings", *_COMPARED, shape="ScanRead"),
    "/api/scans": _route("scans.findings", *_COMPARED, shape="ScanRead"),
    "/api/hosts": _route("hosts", shape="HostRead", external_source="hosts.external_source"),
    "/api/hosts/{host_id}": _route("hosts", shape="HostRead"),
    "/api/hosts/overview": _route("hosts", shape="HostOverview", host_id=()),
    "/api/interfaces": _route("interfaces", shape="InterfaceRead"),
    "/api/interfaces/{interface_id}": _route("interfaces", shape="InterfaceRead"),
    "/api/appliances": _route("appliances", shape="ApplianceRead", external_source="appliances.external_source"),
    "/api/appliances/{appliance_id}": _route("appliances", shape="ApplianceRead"),
    "/api/appliances/overview": _route("appliances", shape="ApplianceOverview", appliance_id=()),
    "/api/appliances/{appliance_id}/ports": _route("ports", shape="AppliancePortRead"),
    "/api/appliance-links": _route("ports.links", shape="ApplianceLinkRead"),
    "/api/host-links": _route("ports.links", "interfaces", shape="HostLinkRead"),
    "/api/interface-bridges": _route("interfaces.bridged_to_interface_id", shape="InterfaceBridgeRead"),
    "/api/bonds": _route("interfaces.bond", "ports.bond", shape="BondRead",
                         appliance_id=(), host_id="interfaces.host_id"),
    "/api/bonds/{bond_id}": _route("interfaces.bond", "ports.bond", shape="BondRead"),
    "/api/clusters": _route("groups", shape="ClusterRead"),
    "/api/clusters/{cluster_id}": _route("groups", shape="ClusterRead"),
    "/api/labels": _route("groups", shape="LabelRead"),
    "/api/labels/{label_id}": _route("groups", shape="LabelRead"),
    "/api/counts": _route(shape="Counts"),
    "/api/public-addresses": _route("lines.public_addresses", shape="PublicAddressRead", site_id="lines.site_id"),
    "/api/public-addresses/{address_id}": _route("lines.public_addresses", shape="PublicAddressRead"),
    "/api/in-line-devices": _route("in_line", shape="InLineDeviceRead"),
    "/api/in-line-devices/{device_id}": _route("in_line", shape="InLineDeviceRead"),
    "/api/in-line-devices/overview": _route("in_line", shape="InLineOverview", device_id=()),
    "/api/wifis": _route("wifis", shape="WifiRead"),
    "/api/wifis/{wifi_id}": _route("wifis", shape="WifiRead"),
    "/api/wifis/overview": _route("wifis", shape="WifiOverview", wifi_id=()),
    "/api/wifi-vault": _route("wifis.password", shape="WifiVaultState"),
    "/api/vips": _route("vips", shape="VipRead", external_source="vips.external_source"),
    "/api/vips/{vip_id}": _route("vips", shape="VipRead"),
    "/api/reservations": _route("reservations", shape="IpReservationRead", network_id="reservations.network_id"),
    "/api/overlays": _route("overlays", shape="OverlayRead", provider="overlays.provider"),
    "/api/overlays/{overlay_id}": _route("overlays", shape="OverlayRead"),
    "/api/overlays/{overlay_id}/members": _route("overlays", shape="OverlayMemberRead", kind="overlays.member_kind"),
    "/api/overlays/{overlay_id}/routes": _route("overlays.routes", shape="OverlayRouteRead", site_id=()),
    "/api/overlays/{overlay_id}/sites": _route("overlays.members", "overlays.routes", shape="MeshSiteOut"),
    "/api/site-vpns": _route("overlays.site_vpns", shape="SiteVpnRead", site_id=()),
    "/api/site-vpns/{vpn_id}": _route("overlays.site_vpns", shape="SiteVpnRead"),
    "/api/pages": _route("pages", shape="PageRead"),
    "/api/pages/{page_id}": _route("pages", shape="PageRead"),
    "/api/inventory/ssh-config": _route(*_INVENTORY, shape=None, label=()),
    "/api/inventory/ansible": _route(
        *_INVENTORY, "sites.name", "hosts.site_id", "hosts.cluster_id", "hosts.role", "hosts.kind",
        shape=None, label=(),
    ),
    "/api/metrics": _route(
        "sites.name", "sites.speedtest", "networks.subnet", "networks.vlan", "networks.site_id",
        "networks.usage", "hosts.site_id", "hosts.kind", "appliances.site_id", "vips.network_id",
        "overlays.name", "overlays.routes", "overlays.connected", "lines.public_addresses", shape=None,
    ),
    "/api/topology": _route(
        shape="topology",
        site_id=("networks.site_id", "hosts.site_id", "appliances.site_id"),
        network_id=("networks", "interfaces.network_id", "interfaces.host_id", "vips.network_id",
                    "appliances.network_ids", "ports.links"),
    ),
    "/api/export": _route(shape="export"),
}

# These keep the order they are made in: by address, or the newest first.
ORDERED_ROUTES = {"/api/networks/{network_id}/addresses", "/api/sites/{site_id}/speedtests"}


def check_route(path: Optional[str], query: Iterable[str], limits: Limits) -> None:
    """403 for a route a limited token can't use, before anything is read."""
    from api_errors import api_error

    route = ROUTES.get(path or "")
    # One that needs nothing by itself is about the records of every area.
    if route is None or not route.needs and limits.areas <= NO_RECORDS:
        raise api_error("limited_token_route")
    needs = [*route.needs, *(n for q in query for n in route.filters.get(q, ()))]
    if missing := limits.missing(dict.fromkeys(needs)):
        raise api_error("limited_token_needs", needs=", ".join(missing))


def _address_rows(rows: list[dict], limits: Limits) -> list[dict]:
    """A network's addresses. A row that is there only because it is the
    gateway goes with the gateway."""
    owners = not limits.missing(_PUBLIC_OWNER)

    def told(row: dict) -> bool:
        if not (row["public_address_id"] or is_public(row["ip"])):
            return True
        # An appliance's may be a cloud component's: nothing in the row says.
        return owners and (row["kind"] != "appliance" or limits.has("lines.appliance_id"))

    return [
        apply_shape(
            "AddressRow" if told(row) else "x:public-row",
            row, limits,
        )
        for row in rows
        if row["kind"] != "gateway" or limits.has("networks.gateway")
    ]


def apply_shaped(shape: str, answer: Any, limits: Limits) -> Any:
    """An answer made of one record, or of a list of them."""
    shown = _nested(answer, limits, shape, None)
    if shown is HIDDEN:
        raise RuntimeError(f"no shape for {shape}")
    return shown


def apply_limits(path: str, answer: Any, limits: Limits) -> Any:
    """What `path` answered, as this token may see it."""
    route = ROUTES[path]
    if route.shape == "topology":
        return apply_topology(answer, limits)
    if route.shape == "AddressRow":
        return _address_rows(answer, limits)
    if route.shape == "export":
        return apply_shape("export", {**answer, "$schema": LIMITED_EXPORT_SCHEMA}, limits)
    shown = _nested(answer, limits, route.shape, () if path in ORDERED_ROUTES else None)
    if shown is HIDDEN:
        raise RuntimeError(f"no shape for the answer of {path}")
    return shown
