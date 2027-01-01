"""The API's search and the browser's own find the same rows (#752).

`frontend/scripts/search-cases.json` has the lists of an invented workspace
(ROWS below) as the browser reads them, and what each text finds there. Here:
the lists are what the API answers, and `/api/search` finds that.
`frontend/scripts/check-search.mjs`, part of `npm run build`: so does
`frontend/src/lib/search.ts` on those lists.

After a change of the rows, of a query or of a rule:

    cd backend && WRITE_SEARCH_CASES=1 uv run pytest tests/test_search_cases.py

then read what moved in the file: it is the expected result of both.
"""

import json
import os
import pathlib
from uuid import NAMESPACE_DNS, UUID, uuid5

import pytest
from sqlmodel import Session, select

import models as m
from dependencies import engine

CASES = pathlib.Path(__file__).resolve().parents[2] / "frontend/scripts/search-cases.json"

# The fields of each list that the browser's search reads.
FIELDS = {
    "sites": ("/api/sites", ["id", "name", "description", "icon_emoji"]),
    "sitesOverview": ("/api/sites/overview", [
        "site_id", "main_public_address", {"detected": ["address"]}, {"uplinks": ["id", "carrier", "kind"]},
        {"public_addresses": [
            "id", "address", "listed_uplink_id", {"holder": ["kind", "id", "host_id", "appliance_id", "site_id"]},
        ]},
    ]),
    "networks": ("/api/networks", ["id", "subnet", "gateway", "vlan", "kind", "site_id", "cloud_network_id"]),
    "overlays": ("/api/overlays", ["name", "network_id"]),
    "hosts": ("/api/hosts/overview", [
        "id", "hostname", "kind", "description", "site_id", {"labels": ["name"]},
        {"interfaces": ["ip", "mac", "label", "public_addresses"]},
    ]),
    "appliances": ("/api/appliances/overview", [
        "id", "name", "kind", "description", "model", "site_id", "management_ip", "management_mac", "ranges",
        {"addresses": ["ip"]}, {"public_addresses": ["address"]}, {"ports": ["mac"]},
    ]),
    "vips": ("/api/vips", ["id", "hostname", "ip", "description"]),
    "clusters": ("/api/clusters", ["id", "name", "description"]),
    "wifis": ("/api/wifis", ["id", "ssid", "description", "security", "band"]),
    "labels": ("/api/labels", ["id", "name", "description"]),
    "inLine": ("/api/in-line-devices/overview", ["id", "name", "kind", "model", "description", "site_id"]),
}

QUERIES = [
    "",
    # names: equal, then starts with, then contains, then by name and id; cut after that
    "nas-01", "NAS", "web", "box", "nothing-has-this",
    # accents, and characters a LIKE would take for its own
    "é", "ÉCLAIR", "%", "_", "\\", "0%_",
    # what is said about a record
    "critical", "mirror", "ups", "étage", "colo", "hypervisors", "Model X", "wpa3", "ghz", "passphrase",
    # part of an address, a whole one, one with zeros in front, one several networks hold
    "10.20.0", "10.20.0.1", "10.20.0.5", "010.020.000.005", "10.20.7.7", "10.50.1.9", "100.64.0.9", "10.20.0.0/24", "1.1.1.1",
    "999.1.1.1", "120", "20",
    # a MAC, in part and in any notation
    "02:00:00:00:00", "02:00:00:00:00:01", "0200.0000.0002", "02-00-00-00-00-03", "020000000004",
    # and what only looks like one: in capitals, this ligature is two Fs
    "0200000000ﬀ", "0200000000ff",
    # public addresses: a machine's of each kind, a line's, nobody's, the agent's, one's own IP inside a subnet
    "203.0.113", "203.0.113.2", "203.0.113.3", "203.0.113.4", "203.0.113.6", "198.51.100.5", "198.51.100.66", "198.51.100.77",
    "192.0.2.70", "192.0.2.20", "192.0.2.21", "2001:db8::10", "2001:DB8:0:0::10", "2001:db8::", "::1",
    # an IPv4 written as an IPv6 is a text like any other
    "::ffff:c000:214", "::FFFF:C000:0214", "::ffff:192.0.2.20", "::ffff:0:0", "::ffff:1",
    # on a line of a host that is at no site
    "198.51.100.130", "198.51.100.13",
    # spaces around, a kind of appliance the user's language names
    "  nas-01 ", ("Router", ["router"]), ("sw", ["switch"]),
    # in-line devices: a name, a model, a description, a kind
    "panel", "keystone", "behind the desk", ("Patch", (), ["patch_panel"]), ("modem", (), ["modem"]),
]


def uid(name: str) -> UUID:
    return uuid5(NAMESPACE_DNS, name)


def rows() -> list:
    """An invented workspace, in the order its rows are saved."""
    def site(name, **kw):
        return m.Site(id=uid(name), name=name, **kw)

    def network(key, subnet, where=None, **kw):
        return m.Network(id=uid(key), subnet=subnet, site_id=where and uid(where), **kw)

    def host(key, hostname=None, **kw):
        kw = {k: uid(v) if k in ("cluster_id", "parent_host_id") else v for k, v in kw.items()}
        return m.Host(id=uid(key), hostname=hostname or key, **kw)

    def nic(of, net=None, name="eth0", **kw):
        kw.setdefault("addressing", "static" if kw.get("ip") else "none")
        return m.Interface(id=uid(f"{of}/{name}"), host_id=uid(of), network_id=net and uid(net), name=name, **kw)

    def appliance(name, kind, where, **kw):
        kw = {k: uid(v) if k == "management_network_id" else v for k, v in kw.items()}
        return m.NetworkAppliance(id=uid(name), name=name, kind=kind, site_id=uid(where), **kw)

    def in_line(name, kind, where, **kw):
        return m.InLineDevice(id=uid(name), name=name, kind=kind, site_id=uid(where), **kw)

    def public(address, **kw):
        return m.PublicAddress(id=uid(address), address=address, **{k: uid(v) for k, v in kw.items()})

    return [
        site("site-a", icon_emoji="🏠", description="Two racks and a UPS"),
        site("site-b", description="Backup room"),
        site("Étage nord"),
        site("colo", current_public_ip="198.51.100.77"),
        site("cloud-a", cloud=True),
        m.Cluster(id=uid("pve"), name="pve", type="proxmox", description="Three hypervisors"),
        m.Cluster(id=uid("web"), name="web", type="other"),
        m.Label(id=uid("critical"), name="critical", description="Call somebody"),
        m.Label(id=uid("box-label"), name="Box"),
        None,
        in_line("panel-1", "patch_panel", "site-a", model="Keystone 24", positions=24),
        in_line("panel-2", "patch_panel", "site-b", positions=12),
        in_line("desk", "wall_socket", "Étage nord", description="Behind the desk, next to panel-1", positions=2),
        in_line("box-line", "modem", "site-a", model="Model X"),
        appliance("vnet-one", "vnet", "cloud-a", virtual=True, ranges=["10.50.0.0/16"]),
        appliance("vnet-two", "vnet", "cloud-a", virtual=True),
        None,
        network("a-20", "10.20.0.0/24", "site-a", vlan=20, gateway="10.20.0.1"),
        network("a-wide", "10.20.0.0/16", "site-a", vlan=1),
        network("b-20", "10.20.0.0/24", "site-b", vlan=120),
        network("nord", "10.30.0.0/24", "Étage nord", gateway="10.30.0.1"),
        network("rented", "192.0.2.16/28", "colo"),
        network("one-1", "10.50.1.0/24", "cloud-a", cloud_network_id=uid("vnet-one")),
        network("two-1", "10.50.1.0/24", "cloud-a", cloud_network_id=uid("vnet-two")),
        network("mesh-1", "100.64.0.0/24", kind="mesh"),
        network("mesh-2", "100.64.0.0/24", kind="mesh"),
        None,
        m.Overlay(id=uid("mesh-one"), name="mesh-one", provider="example", network_id=uid("mesh-1")),
        m.Overlay(id=uid("mesh-two"), name="mesh-two", provider="example", network_id=uid("mesh-2")),
        m.Wifi(id=uid("wifi-home"), ssid="home-net", security="WPA3", band="5 Ghz", password="the-passphrase", description="Hidden"),
        m.Wifi(id=uid("wifi-open"), ssid="visitors", description="Near the UPS"),
        appliance("rt-a", "router", "site-a", management_ip="10.20.0.1", management_network_id="a-20", description="Edge"),
        appliance("rt-b", "router", "site-b", model="Model X"),
        appliance("sw-core", "switch", "site-a", model="Model X", management_mac="02:00:00:00:00:02"),
        appliance("ap-hall", "ap", "Étage nord", management_ip="10.30.0.2", management_network_id="nord"),
        appliance("lb-one", "lb", "cloud-a", virtual=True),
        appliance("igw-one", "igw", "cloud-a", virtual=True),
        host("node-1", kind="physical", role="server", cluster_id="pve"),
        host("node-2", kind="physical", role="server", cluster_id="pve", description="No address yet"),
        host("nas-a", "nas-01", kind="physical", role="server", description="ZFS mirror"),
        host("nas-b", "nas-01", kind="physical", role="server"),
        host("nas-010", kind="physical", role="server"),
        host("backup-nas", kind="physical", role="server"),
        host("eclair-1", "Éclair", kind="physical", role="server"),
        host("eclair-2", "éclair-2", kind="physical", role="server"),
        host("percent", "100%_ready", kind="physical", role="server"),
        host("letters", "100a-ready", kind="physical", role="server", description="a\\b"),
        host("emoji", "😀box", kind="physical", role="server"),
        host("ligature", "ﬀbox", kind="physical", role="server"),
        host("rented-1", kind="physical", role="server"),
        host("rented-2", kind="physical", role="server"),
        *(host(f"web-{i:02}", kind="physical", role="server") for i in range(1, 11)),
        host("a-web", kind="physical", role="server"),
        host("roaming", kind="physical", role="server"),
        None,
        host("vm-on-node", kind="virtual", role="server", parent_host_id="node-1"),
        m.HostLabel(host_id=uid("nas-b"), label_id=uid("critical")),
        m.ApplianceAddress(appliance_id=uid("rt-a"), network_id=uid("a-wide"), ip="10.20.200.1"),
        m.AppliancePort(id=uid("rt-a/wan"), appliance_id=uid("rt-a"), number=1, media="RJ45", role="wan", mac="02:00:00:00:00:03"),
        m.AppliancePort(id=uid("rt-a/2"), appliance_id=uid("rt-a"), number=2, media="RJ45"),
        m.AppliancePort(id=uid("rt-a/3"), appliance_id=uid("rt-a"), number=3, media="RJ45"),
        None,
        m.HostParent(vm_host_id=uid("vm-on-node"), parent_host_id=uid("node-1")),
        nic("node-1", "a-20", ip="10.20.0.11", mac="02:00:00:00:00:FF"),
        nic("nas-a", "a-20", ip="10.20.0.5", mac="02:00:00:00:00:01"),
        nic("nas-a", "a-20", name="eth1", ip="10.20.0.50"),
        nic("nas-b", "b-20", ip="10.20.0.5"),
        nic("nas-010", "nord", ip="10.30.0.10", mac="02:00:00:00:00:04"),
        nic("web-01", "a-20", ip="10.20.0.101"),
        nic("web-02", "nord", ip="10.30.0.102"),
        nic("rented-1", mac="02:00:00:00:00:05"),
        nic("rented-2", "rented", ip="192.0.2.20"),
        nic("roaming"),
        nic("emoji", "mesh-1", ip="100.64.0.5"),
        m.Vip(id=uid("vip-web"), hostname="www", ip="10.20.0.200", network_id=uid("a-20"), description="Web pair", cluster_id=uid("web")),
        m.Vip(id=uid("vip-ha"), hostname="ha", ip="10.20.0.201", network_id=uid("a-20")),
        m.Uplink(id=uid("line-a"), port_id=uid("rt-a/wan"), kind="fiber", role="primary", carrier="Example Net"),
        None,
        m.Uplink(id=uid("line-roaming"), interface_id=uid("roaming/eth0"), kind="cellular", role="primary"),
        None,
        public("203.0.113.0/29", uplink_id="line-a"),
        public("203.0.113.2", uplink_id="line-a", vip_id="vip-web"),
        public("203.0.113.3", uplink_id="line-a", interface_id="node-1/eth0"),
        public("203.0.113.4", uplink_id="line-a", port_id="rt-a/2"),
        public("198.51.100.5", site_id="site-b"),
        public("198.51.100.130", uplink_id="line-roaming", port_id="rt-a/3"),
        public("198.51.100.64/30", site_id="site-b", interface_id="nas-b/eth0"),
        public("192.0.2.70", site_id="cloud-a", appliance_id="lb-one"),
        public("192.0.2.16/28", site_id="colo", interface_id="rented-1/eth0"),
        public("2001:db8::10", site_id="colo", interface_id="rented-1/eth0"),
    ]


def fill() -> None:
    with Session(engine) as s:
        owner = s.exec(select(m.User.id).where(m.User.username == "alice")).one()
        for row in rows():
            if row is None:
                s.flush()
                continue
            if "user_id" in type(row).model_fields:
                row.user_id = owner
            s.add(row)
        s.commit()


def _pick(value, fields):
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, list):
        return [_pick(v, fields) for v in value]
    out = {}
    for f in fields:
        for name, inner in (f.items() if isinstance(f, dict) else [(f, [])]):
            assert name in value, f"the API no longer answers {name}"
            out[name] = _pick(value[name], inner) if inner else value[name]
    return out


def lists_of(client, **kw) -> dict:
    def read(path):
        r = client.get(path, **kw)
        assert r.status_code == 200, r.text
        # The lists come in no order of their own, and the search needs none.
        return sorted(r.json(), key=lambda row: row.get("id") or row.get("site_id"))

    return {name: _pick(read(path), fields) for name, (path, fields) in FIELDS.items()}


def find(client, q: str, appliance_kinds=(), in_line_kinds=(), **kw) -> dict:
    r = client.get("/api/search", params={
        "q": q, "appliance_kinds": list(appliance_kinds), "in_line_kinds": list(in_line_kinds),
    }, **kw)
    assert r.status_code == 200, r.text
    return r.json()


def case(client, q: str, appliance_kinds=(), in_line_kinds=(), **kw) -> dict:
    return {
        "q": q, "applianceKinds": list(appliance_kinds), "inLineKinds": list(in_line_kinds),
        **find(client, q, appliance_kinds, in_line_kinds, **kw),
    }


def write(path: pathlib.Path, lists: dict, cases: list[dict]) -> None:
    """One record, and one hit, a line: a change reads as one."""
    def line(value):
        return json.dumps(value, ensure_ascii=False)

    out = ['{\n  "lists": {']
    out.append(",\n".join(
        f"    {line(name)}: [\n" + ",\n".join(f"      {line(row)}" for row in found) + "\n    ]"
        for name, found in lists.items()
    ))
    out.append('  },\n  "cases": [')
    out.append(",\n".join(
        "    {" + ", ".join(f"{line(k)}: {line(v)}" for k, v in c.items() if k != "hits")
        + ', "hits": [' + ",".join(f"\n      {line(h)}" for h in c["hits"]) + "]}"
        for c in cases
    ))
    path.write_text("\n".join(out) + "\n  ]\n}\n")


@pytest.fixture
def filled(user_client):
    fill()
    return user_client


def test_the_shared_cases(filled):
    lists = lists_of(filled)
    cases = [case(filled, *(q if isinstance(q, tuple) else (q,))) for q in QUERIES]
    if os.environ.get("WRITE_SEARCH_CASES"):
        write(CASES, lists, cases)
    known = json.loads(CASES.read_text())
    for name in FIELDS:
        assert lists[name] == known["lists"][name], f"{name}: write the cases again"
    assert [c["q"] for c in known["cases"]] == [c["q"] for c in cases], "write the cases again"
    for ours, theirs in zip(cases, known["cases"]):
        assert ours == theirs, f"searching {ours['q']!r}"


def test_no_name_is_dropped_by_the_order(filled):
    """Every row is findable by its own name, first of its kind or level with
    others of the same name."""
    with Session(engine) as s:
        names = [(i, n) for i, n in s.exec(select(m.Host.id, m.Host.hostname))]
    for host_id, name in names:
        hits = [h for h in find(filled, name)["hits"] if h["kind"] == "host"]
        assert str(host_id) in [h["id"] for h in hits if h["name"] == name], name
