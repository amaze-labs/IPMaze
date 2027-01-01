"""What somebody kept to some sites (#742) may change: only what is wholly at
them, before and after the save. `world` has the same things at Milan and at
Rome, and a few at both; Erin, a manager, is kept to Milan."""

from __future__ import annotations

import json
import re
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, update
from sqlmodel import Session, SQLModel, select

import models as m
import site_access
from api_errors import ApiError
from dependencies import engine
from site_access import SiteAccess, limit_session
from site_reach import KINDS
from site_routes import ALLOWED
from tests.test_site_routes import MARK, acme, erin, keep  # noqa: F401 (fixtures)
from tests.test_token_workspaces import _in

OUTSIDE = (403, "outside_your_sites")
USED = (409, "used_outside_your_sites")
LEAVES = (409, "leaves_your_sites")


def _said(r) -> tuple:
    return r.status_code, r.json().get("code") if r.status_code >= 400 else None


def _place(post, name: str, net: int) -> dict[str, str]:
    """One site with one of everything."""
    ip = f"10.{net}.0"
    d = {"site": post("sites", name=name)}
    d["wifi"] = post("wifis", ssid=f"{name}-wifi", security="WPA2", password=f"{name}-password")
    d["lan"] = post("networks", subnet=f"{ip}.0/24", site_id=d["site"], wifi_ids=[d["wifi"]])
    d["spare"] = post("networks", subnet=f"10.{net}.1.0/24", site_id=d["site"])
    d["label"] = post("labels", name=f"{name}-label")
    d["cluster"] = post("clusters", name=f"{name}-cluster")
    d["node"] = post("hosts", hostname=f"{name}-node", kind="physical", label_ids=[d["label"]], cluster_id=d["cluster"])
    d["nic"] = post("interfaces", host_id=d["node"], name="eth0", network_id=d["lan"], ip=f"{ip}.10")
    d["free"], d["one"], d["two"], d["three"] = (
        post("interfaces", host_id=d["node"], name=f"eth{i}") for i in range(1, 5)
    )
    d["bridge"] = post("interfaces", host_id=d["node"], name="br0", network_id=d["lan"], ip=f"{ip}.11")
    d["vm"] = post("hosts", hostname=f"{name}-vm", kind="virtual", parent_host_ids=[d["node"]])
    d["vnic"] = post("interfaces", host_id=d["vm"], name="ens18", network_id=d["lan"], ip=f"{ip}.12")
    d["bond"] = post("bonds", name="bond0", host_id=d["node"], member_ids=[d["one"]])
    d["router"] = post("appliances", kind="router", name=f"{name}-gw", site_id=d["site"],
                       management_ip=f"{ip}.1", management_network_id=d["lan"])
    d["wan"] = post(f"appliances/{d['router']}/ports", number=1, role="wan")
    d["port"] = post(f"appliances/{d['router']}/ports", number=2)
    d["line"] = post(f"appliances/{d['router']}/ports/{d['wan']}/uplink", "PUT", kind="fiber", role="primary")
    d["ap"] = post("appliances", kind="ap", name=f"{name}-ap", site_id=d["site"], wifi_ids=[d["wifi"]])
    d["trunk"] = post("bonds", name=f"{name}-lag", appliance_id=d["router"], member_ids=[d["port"]])
    d["vip"] = post("vips", hostname=f"{name}-vip", ip=f"{ip}.20", network_id=d["lan"], cluster_id=d["cluster"])
    d["kept"] = post("reservations", network_id=d["lan"], ip=f"{ip}.30", note=name)
    d["ignored"] = post(f"networks/{d['lan']}/scan-ignores", ip=f"{ip}.60")
    d["address"] = post("public-addresses", address=f"198.51.100.{net}", site_id=d["site"])
    d["panel"] = post("in-line-devices", kind="patch_panel", name=f"{name}-panel", site_id=d["site"], positions=24)
    d["vnet"] = post("sites", name=f"{name}-cloud", cloud=True)
    return d


def _scan(net: int) -> dict:
    return {"subnet": f"10.{net}.0.0/24", "method": "ping", "answers": [{"ip": f"10.{net}.0.60"}]}


@pytest.fixture
def world(user_client, acme):  # noqa: F811
    def post(path: str, method: str = "POST", **body) -> str:
        r = user_client.request(method, f"/api/{path}", json=body, headers=_in(acme))
        assert r.status_code < 300, (path, body, r.text)
        return r.json()["id"]

    milan, rome = _place(post, "milan", 1), _place(post, MARK, 2)
    for d, net in ((milan, 1), (rome, 2)):
        r = user_client.post(f"/api/sites/{d['site']}/agent/scan", json=_scan(net), headers=_in(acme))
        assert r.status_code == 204, r.text
    both: dict[str, str] = {}
    both["mesh"] = post("overlays", name="mesh", provider="vpn", topology="mesh", subnet="100.77.0.0/24")
    for d in (milan, rome):
        d["member"] = post(f"overlays/{both['mesh']}/members", name="m", is_router=True, host_id=d["node"])
        d["route"] = post(f"overlays/{both['mesh']}/routes", subnet="10.9.0.0/16", site_id=d["site"],
                          router_member_id=d["member"], name="r")
    both["host"] = post("hosts", hostname="both", kind="physical")
    both["here"] = post("interfaces", host_id=both["host"], name="eth0", network_id=milan["lan"], ip="10.1.0.40")
    both["there"] = post("interfaces", host_id=both["host"], name="eth1", network_id=rome["lan"], ip="10.2.0.40")
    both["wifi"] = post("wifis", ssid="both", network_ids=[milan["spare"], rome["spare"]])
    both["cluster"] = post("clusters", name="both", host_ids=[milan["vm"], rome["vm"]])
    both["vpn"] = post("site-vpns", site_a_id=milan["site"], site_b_id=rome["site"], ip_a="10.255.0.1", ip_b="10.255.0.2")
    return milan, rome, both


@pytest.fixture
def milan_only(erin, world, keep):  # noqa: F811
    keep(UUID(world[0]["site"]))
    return erin


def _data() -> dict:
    """Every record there is, as it is stored."""
    with engine.connect() as c:
        return {
            t.name: sorted(map(repr, c.execute(t.select()).all()))
            for t in SQLModel.metadata.sorted_tables if t.name in {k.__tablename__ for k in KINDS}
        }


def _rome(data: dict, rome: dict) -> dict:
    ids = [UUID(i).hex for i in rome.values()] + list(rome.values())
    return {name: [row for row in rows if any(i in row for i in ids)] for name, rows in data.items()}


# --- naming what they can't see ----------------------------------------------

_NEW_HOST = {"hostname": "new", "kind": "virtual"}
_IDS = {
    "appliance_id": "router", "port_id": "port", "bond_id": "bond", "cluster_id": "cluster", "interface_id": "nic",
    "vm_interface_id": "vnic", "bridge_interface_id": "bridge", "host_id": "node", "label_id": "label",
    "network_id": "lan", "address_id": "address", "member_id": "member", "route_id": "route", "site_id": "site",
    "vpn_id": "vpn", "reservation_id": "kept", "vip_id": "vip", "wifi_id": "wifi", "device_id": "panel", "ignore_id": "ignored",
}

# (route, the id in its body) -> (what it names, the rest of a body that is right)
FIELDS: dict[tuple[str, str], tuple[str, dict]] = {}


def _field(route: str, what: str, *names: str, **rest) -> None:
    FIELDS.update({(route, n): (what, rest) for n in names})


for _route, _new in (("POST appliances", {"kind": "router", "name": "new"}), ("PUT appliances/{appliance_id}", {})):
    _at = _new and {"site_id": "milan:site"}
    _field(_route, "site", "site_id", **_new)
    _field(_route, "lan", "management_network_id", **_new, **_at, management_ip="10.2.0.99")
    _field(_route, "lan", "addresses[].network_id", **_new, **_at, addresses=[{"ip": "10.2.0.99"}])
    _field(_route, "port", "addresses[].port_id", **_new, **_at,
           addresses=[{"ip": "10.1.1.99", "network_id": "milan:spare"}])
    _field(_route, "wifi", "wifi_ids", **{**_new, "kind": "ap"} if _new else {}, **_at)
    _field(_route, "ap", "wireless_uplink_id", **{**_new, "kind": "ap"} if _new else {}, **_at)
    _field(_route, "node", "parent_host_id", "parent_host_ids", **_new, **_at, virtual=True)
    _field(_route, "router", "cloud_network_id", **{**_new, "kind": "igw"} if _new else {}, **_at)
    _field(_route, "lan", "subnet_ids", "way_out_network_ids", **{**_new, "kind": "igw"} if _new else {}, **_at)
_field("POST appliances/{appliance_id}/duplicate", "site", "site_id", name="new")
_field("POST appliances/{appliance_id}/ports", "bridge", "bridge_interface_ids", number=9)
_field("PUT appliances/{appliance_id}/ports/{port_id}", "bridge", "bridge_interface_ids")
_field("PUT appliances/{appliance_id}/ports-poe", "port", "port_ids", poe=True)
_field("PUT appliances/{appliance_id}/ports-vlans", "port", "port_ids", untagged_vlan=10)
_field("PUT appliances/{appliance_id}/panel", "port", "port_numbers[].port_id",
       panel_layout={"blocks": [{"first": 1, "last": 6}]}, port_numbers=[{"number": 3}])
_field("POST appliances/{appliance_id}/ports/{port_id}/link", "free", "peer_interface_id")
_field("POST appliances/{appliance_id}/ports/{port_id}/link", "port", "peer_port_id")
# What a cable or a line passes through (#749).
_step = {"path": [{"position": 1}]}
_field("POST appliances/{appliance_id}/ports/{port_id}/link", "panel", "path[].device_id", **_step,
       peer_interface_id="milan:free")
_field("POST interfaces/{interface_id}/link", "panel", "path[].device_id", **_step, peer_interface_id="milan:free")
_field("PUT appliances/{appliance_id}/ports/{port_id}/link/path", "panel", "path[].device_id", **_step)
_field("PUT interfaces/{interface_id}/link/path", "panel", "path[].device_id", **_step)
_field("PUT appliances/{appliance_id}/ports/{port_id}/uplink", "panel", "path[].device_id", **_step, kind="fiber", make_wan=True)
_field("PUT interfaces/{interface_id}/uplink", "panel", "path[].device_id", **_step, kind="fiber")
_field("POST in-line-devices", "site", "site_id", kind="ont", name="new")
_field("PUT in-line-devices/{device_id}", "site", "site_id")
_field("POST bonds", "node", "host_id", name="new", member_ids=[])
_field("POST bonds", "router", "appliance_id", name="new", member_ids=[])
_field("POST bonds", "two", "member_ids", name="new", host_id="milan:node")
_field("POST bonds", "lan", "network_id", name="new", host_id="milan:node", member_ids=["milan:two"])
_field("PUT bonds/{bond_id}", "two", "member_ids")
_field("PUT bonds/{bond_id}", "lan", "network_id")
_field("POST bonds/{bond_id}/connect", "trunk", "peer_bond_id")
for _route in ("POST clusters", "PUT clusters/{cluster_id}"):
    _field(_route, "node", "host_ids", name="new")
    _field(_route, "vip", "vip_ids", name="new")
_field("POST interfaces/{interface_id}/link", "free", "peer_interface_id")
_field("POST interfaces/{vm_interface_id}/bridge", "bridge", "bridge_interface_id")
for _route, _new in (("POST hosts", _NEW_HOST), ("PUT hosts/{host_id}", {})):
    _field(_route, "cluster", "cluster_id", **_new)
    _field(_route, "label", "label_ids", **_new)
    _field(_route, "node", "parent_host_id", "parent_host_ids", **_new or {"kind": "virtual"})
_field("POST hosts", "lan", "interface.network_id", hostname="new", kind="physical", interface={})
_first = {"hostname": "new", "kind": "physical", "interface": {"network_id": "milan:lan", "wifi_id": "milan:wifi"}}
_field("POST hosts", "wifi", "interface.wifi_id", **_first)
_field("POST hosts", "ap", "interface.wifi_ap_id", "interface.wifi_ap_ids", **_first)
for _route, _new in (("POST interfaces", {"host_id": "milan:node"}), ("PUT interfaces/{interface_id}", {})):
    _field(_route, "node", "host_id")
    _field(_route, "lan", "network_id", **_new)
    _field(_route, "wifi", "wifi_id", **_new, network_id="milan:lan")
    _field(_route, "ap", "wifi_ap_id", "wifi_ap_ids", **_new, network_id="milan:lan", wifi_id="milan:wifi")
_field("PUT interfaces/{interface_id}", "free", "bridged_to_interface_id")
_field("PUT hosts/{host_id}/interfaces/order", "nic", "interface_ids")
for _route, _new in (("POST networks", {"subnet": "10.1.7.0/24"}), ("PUT networks/{network_id}", {})):
    _at = _new and {"site_id": "milan:site"}
    _field(_route, "site", "site_id", **_new)
    _field(_route, "wifi", "wifi_id", "wifi_ids", **_new, **_at)
    _field(_route, "router", "cloud_network_id", "way_out_id", **_new, **_at)
for _route, _new in (("POST public-addresses", {"address": "198.51.100.99"}), ("PUT public-addresses/{address_id}", {})):
    _at = _new and {"site_id": "milan:site"}
    _field(_route, "site", "site_id", **_new)
    _field(_route, "line", "uplink_id", **_new)
    _field(_route, "nic", "interface_id", **_new, **_at)
    _field(_route, "vip", "vip_id", **_new, **_at)
    _field(_route, "wan", "port_id", **_new, **_at)
    _field(_route, "router", "appliance_id", **_new, **_at)
_field("PUT overlays/{overlay_id}/sites/{site_id}", "node", "routers[].host_id", routers=[{}], entries=[])
_field("PUT overlays/{overlay_id}/sites/{site_id}", "router", "routers[].appliance_id", routers=[{}], entries=[])
_field("PUT overlays/{overlay_id}/sites/{site_id}", "nic", "routers[].interface_id",
       routers=[{"host_id": "milan:node"}], entries=[])
_field("POST overlays", "lan", "network_id", name="new", provider="vpn", topology="mesh")
_field("PUT overlays/{overlay_id}", "lan", "network_id")
for _route in ("POST overlays/{overlay_id}/members", "PUT overlays/{overlay_id}/members/{member_id}"):
    _field(_route, "node", "host_id", name="new")
    _field(_route, "router", "appliance_id", name="new")
for _route in ("POST overlays/{overlay_id}/routes", "PUT overlays/{overlay_id}/routes/{route_id}"):
    _at = {"name": "new", "subnet": "10.2.0.0/24"}
    _field(_route, "site", "site_id", **_at, router_member_id="milan:member")
    _field(_route, "member", "router_member_id", **_at, site_id="milan:site")
    _field(_route, "lan", "network_id", **_at, site_id="milan:site", router_member_id="milan:member")
_field("POST site-vpns", "site", "site_a_id", site_b_id="milan:site", ip_a="10.255.1.1", ip_b="10.255.1.2")
_field("POST site-vpns", "site", "site_b_id", site_a_id="milan:site", ip_a="10.255.1.1", ip_b="10.255.1.2")
_field("POST reservations", "lan", "network_id", ip="10.2.0.98", note="x")
for _route, _new in (("POST vips", {"hostname": "new", "ip": "10.1.0.98"}), ("PUT vips/{vip_id}", {})):
    _at = _new and {"network_id": "milan:lan"}
    _field(_route, "lan", "network_id", **_new)
    _field(_route, "cluster", "cluster_id", **_new, **_at)
    _field(_route, "router", "appliance_ids", **_new, **_at, **{} if _new else {"cluster_id": None})
_field("POST wifis", "lan", "network_ids", ssid="new")
_field("PUT wifis/{wifi_id}", "lan", "network_ids")

NOT_TRIED = {
    # The one VPN they see is read only: `test_a_vpn_to_a_hidden_site_is_read_only`.
    ("PUT site-vpns/{vpn_id}", "site_a_id"), ("PUT site-vpns/{vpn_id}", "site_b_id"),
}


def _ids_in(schema: dict, all_of: dict, before: str = ""):
    if "$ref" in schema:
        schema = all_of[schema["$ref"].split("/")[-1]]
    for key in ("anyOf", "allOf", "oneOf"):
        for x in schema.get(key, ()):
            yield from _ids_in(x, all_of, before)
    if schema.get("type") == "array":
        yield from _ids_in(schema["items"], all_of, before + "[]")
    for name, x in schema.get("properties", {}).items():
        at = f"{before}.{name}" if before else name
        if name.endswith(("_id", "_ids")) and name != "external_id":
            yield at
        yield from _ids_in(x, all_of, at)


def _writes(app):
    """(METHOD path, its operation) of every write they may call on records."""
    for path, methods in ALLOWED.items():
        for method in methods.split():
            if method != "GET" and not path.startswith(("/api/tenants/", "/api/token-limits/")):
                yield f"{method} {path.removeprefix('/api/')}", app.openapi()["paths"][path][method.lower()]


def test_every_id_a_body_can_name_is_tried(app):
    schemas, found = app.openapi()["components"]["schemas"], set()
    for route, operation in _writes(app):
        body = operation.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema", {})
        found |= {(route, name) for name in _ids_in(body, schemas)}
    assert found == FIELDS.keys() | NOT_TRIED


def _own(value, milan: dict):
    if isinstance(value, dict):
        return {k: _own(v, milan) for k, v in value.items()}
    if isinstance(value, list):
        return [_own(v, milan) for v in value]
    return milan[value[6:]] if isinstance(value, str) and value.startswith("milan:") else value


def _with(body: dict, name: str, value: str) -> dict:
    body = json.loads(json.dumps(body))
    first, _, last = name.rpartition(".")
    into = body[first] if first and not first.endswith("[]") else body[first[:-2]][0] if first else body
    into[last] = [value] if last.endswith("_ids") else value
    return body


def _call(client, route: str, ids: dict, both: dict, body: dict | None):
    method, path = route.split(" ")
    url = re.sub(r"\{(\w+)\}", lambda x: both["mesh"] if x[1] == "overlay_id" else ids.get(_IDS[x[1]]) or both["vpn"], path)
    return client.request(method, f"/api/{url}", json=body)


def test_a_body_that_names_a_hidden_record(milan_only, world):
    """The same answer as for one that doesn't exist, and nothing changed."""
    milan, rome, both = world
    before, wrong = _data(), []
    for (route, name), (what, rest) in FIELDS.items():
        rest = _own(rest, milan)
        nowhere = str(uuid4())
        hidden = _call(milan_only, route, milan, both, _with(rest, name, rome[what]))
        missing = _call(milan_only, route, milan, both, _with(rest, name, nowhere))
        same = hidden.text.replace(rome[what], nowhere) == missing.text and hidden.status_code == missing.status_code
        if not same or hidden.status_code < 400 or _data() != before:
            wrong.append((route, name, hidden.status_code, hidden.text[:160], missing.status_code, missing.text[:160]))
            before = _data()
    assert wrong == [], "\n".join(map(str, wrong))


def test_a_call_aimed_at_a_hidden_record(app, milan_only, world):
    milan, rome, both = world
    before, wrong = _data(), []
    for route, _ in _writes(app):
        if not {_IDS.get(name) for name in re.findall(r"\{(\w+)\}", route)} - {None, "vpn"}:
            continue  # the mesh and the VPN are seen
        # A body that would be right, where one is asked for.
        bodies = [_own(rest, milan) for (r, _), (_, rest) in FIELDS.items() if r == route] or [{}]
        body = None if route.startswith("DELETE") else {**bodies[0], **_BODIES.get(route, {})}
        nowhere = {k: str(uuid4()) for k in rome}
        hidden = _call(milan_only, route, rome, both, body)
        missing = _call(milan_only, route, nowhere, both, body)
        ids = {rome[k]: nowhere[k] for k in rome}
        text = re.sub("|".join(ids), lambda x: ids[x[0]], hidden.text)
        if hidden.status_code < 400 or (text, hidden.status_code) != (missing.text, missing.status_code):
            wrong.append((route, hidden.status_code, hidden.text[:160], missing.status_code, missing.text[:160]))
        if _data() != before:
            wrong.append((route, "changed something"))
            before = _data()
    assert wrong == [], "\n".join(map(str, wrong))


_BODIES = {
    "PUT appliances/{appliance_id}/ports/{port_id}/uplink": {"kind": "fiber", "role": "primary"},
    "PUT interfaces/{interface_id}/uplink": {"kind": "fiber", "role": "primary"},
    "PUT reservations/{reservation_id}": {"note": "x"},
    "PUT labels/{label_id}": {"name": "x"},
    "POST sites/{site_id}/agent/report": {"download_mbps": 1, "upload_mbps": 1, "ping_ms": 1},
    "PUT sites/{site_id}/public-ip": {"public_ip": "198.51.100.200"},
    "POST sites/{site_id}/agent/scan": _scan(2),
    "POST networks/{network_id}/scan-ignores": {"ip": "10.2.0.61"},
}


# --- what they do at their site ----------------------------------------------


def test_all_they_can_do_at_their_site(app, milan_only, world):
    """One of each kind of write, and Rome is as it was."""
    milan, rome, both = world
    was, done, texts = _rome(_data(), rome), set(), []

    def do(route: str, body: dict | None = None, **ids) -> str:
        method, path = route.split(" ")
        url = path.format(**{k: milan.get(v) for k, v in _IDS.items()} | {"overlay_id": both["mesh"]} | ids)
        r = milan_only.request(method, f"/api/{url}", json=body)
        assert r.status_code < 300, (route, body, r.text)
        done.add(route)
        texts.append(r.text)
        return (r.json() or {}).get("id") if r.content and isinstance(r.json(), dict) else None

    A, P, O = "appliances/{appliance_id}", "appliances/{appliance_id}/ports", "overlays/{overlay_id}"
    I = "interfaces/{interface_id}"
    lan = do("POST networks", {"subnet": "10.1.5.0/24", "site_id": milan["site"], "wifi_ids": [milan["wifi"]]})
    do("PUT networks/{network_id}", {"description": "x"}, network_id=lan)
    wifi = do("POST wifis", {"ssid": "new", "network_ids": [lan]})
    do("PUT wifis/{wifi_id}", {"ssid": "newer"}, wifi_id=wifi)
    vm = do("POST hosts", {"hostname": "vm", "kind": "virtual", "parent_host_ids": [milan["node"]]})
    do("PUT hosts/{host_id}", {"label_ids": [milan["label"]], "description": "x"}, host_id=vm)
    vnic = do("POST interfaces", {"host_id": vm, "name": "a", "network_id": lan, "ip": "10.1.5.9"})
    do(f"PUT {I}", {"ip": "10.1.5.10"}, interface_id=vnic)
    do("POST interfaces/{vm_interface_id}/bridge", {"bridge_interface_id": milan["bridge"]}, vm_interface_id=vnic)
    do("DELETE interfaces/{vm_interface_id}/bridge/{bridge_interface_id}", vm_interface_id=vnic)
    member = do("POST hosts", {"hostname": "member", "kind": "physical", "cluster_id": milan["cluster"]})
    far = do("POST interfaces", {"host_id": member, "name": "a", "network_id": milan["spare"], "ip": "10.1.1.9"})
    do("PUT hosts/{host_id}/interfaces/order", {"interface_ids": [far]}, host_id=member)
    panel = do("POST in-line-devices", {"name": "pp", "kind": "patch_panel", "site_id": milan["site"], "positions": 24})
    do("PUT in-line-devices/{device_id}", {"positions": 48}, device_id=panel)
    path = {"path": [{"device_id": panel, "position": 30}]}
    do(f"POST {I}/link", {"peer_interface_id": far, **path}, interface_id=milan["free"])
    do(f"PUT {I}/link/path", path, interface_id=milan["free"])
    do(f"DELETE {I}/link", interface_id=milan["free"])
    do(f"PUT {I}/uplink", {"kind": "fiber", "role": "primary"}, interface_id=milan["free"])
    do(f"DELETE {I}/uplink", interface_id=milan["free"])
    cluster = do("POST clusters", {"name": "new", "host_ids": [member]})
    do("PUT clusters/{cluster_id}", {"host_ids": [member, vm]}, cluster_id=cluster)

    switch = do("POST appliances", {"kind": "switch", "name": "sw", "site_id": milan["site"], "port_count": 4})
    do(f"PUT {A}", {"model": "x"}, appliance_id=switch)
    do(f"PUT {A}/panel", {"panel_layout": {"blocks": [{"first": 1, "last": 6}]}}, appliance_id=switch)
    ports = {p["number"]: p["id"] for p in milan_only.get(f"/api/appliances/{switch}/ports").json()}
    do(f"PUT {A}/ports-poe", {"port_ids": [ports[1]], "poe": True}, appliance_id=switch)
    do(f"PUT {A}/ports-vlans", {"port_ids": [ports[1]], "untagged_vlan": 10, "add_tagged": "20-30"}, appliance_id=switch)
    copied = do(f"POST {A}/duplicate", {"name": "sw-2"}, appliance_id=switch)
    do(f"DELETE {A}", appliance_id=copied)
    port = do(f"POST {P}", {"number": 9}, appliance_id=switch)
    do(f"PUT {P}/{{port_id}}", {"label": "x"}, appliance_id=switch, port_id=port)
    do(f"POST {P}/{{port_id}}/link", {"peer_interface_id": far}, appliance_id=switch, port_id=port)
    do(f"PUT {P}/{{port_id}}/link/path", path, appliance_id=switch, port_id=port)
    do(f"DELETE {P}/{{port_id}}/link", appliance_id=switch, port_id=port)
    do("DELETE in-line-devices/{device_id}", device_id=panel)
    do(f"PUT {P}/{{port_id}}/uplink", {"kind": "cable", "role": "primary", "public_addresses": ["198.51.100.40"]},
       port_id=milan["wan"])
    do(f"DELETE {P}/{{port_id}}/uplink", port_id=milan["wan"])
    bond = do("POST bonds", {"name": "b1", "host_id": milan["node"], "member_ids": [milan["two"]]})
    do("PUT bonds/{bond_id}", {"member_ids": [milan["two"], milan["three"]]}, bond_id=bond)
    lag = do("POST bonds", {"name": "lag", "appliance_id": switch, "member_ids": [ports[2], ports[3]]})
    do("POST bonds/{bond_id}/connect", {"peer_bond_id": lag}, bond_id=bond)
    vip = do("POST vips", {"hostname": "v", "ip": "10.1.5.20", "network_id": lan})
    do("PUT vips/{vip_id}", {"ip": "10.1.5.21"}, vip_id=vip)
    kept = do("POST reservations", {"network_id": lan, "ip": "10.1.5.30", "note": "x"})
    do("PUT reservations/{reservation_id}", {"note": "x"}, reservation_id=kept)
    address = do("POST public-addresses", {"address": "198.51.100.50", "site_id": milan["site"]})
    do("PUT public-addresses/{address_id}", {"description": "x"}, address_id=address)
    joined = do(f"POST {O}/members", {"name": "x", "host_id": member, "is_router": True})
    do(f"PUT {O}/members/{{member_id}}", {"connected": True}, member_id=joined)
    route = do(f"POST {O}/routes", {"name": "x", "subnet": "10.1.5.0/24", "site_id": milan["site"],
                                    "router_member_id": joined})
    do(f"PUT {O}/routes/{{route_id}}", {"metric": 10}, route_id=route)
    do(f"DELETE {O}/routes/{{route_id}}", route_id=route)
    do(f"DELETE {O}/members/{{member_id}}", member_id=joined)
    do(f"PUT {O}/sites/{{site_id}}", {
        "routers": [{"host_id": milan["node"], "interface": {"name": "wt0", "ip": "100.77.0.5"}}],
        "entries": [{"name": "x", "subnet": "10.1.0.0/24"}],
    })
    do(f"DELETE {O}/sites/{{site_id}}")
    do("POST sites/{site_id}/agent/report", {"download_mbps": 1, "upload_mbps": 1, "ping_ms": 1, "public_ip": "198.51.100.1"})
    do("PUT sites/{site_id}/public-ip", {"public_ip": "198.51.100.2"})
    do("POST sites/{site_id}/agent/scan", _scan(1))
    ignored = do("POST networks/{network_id}/scan-ignores", {"ip": "10.1.0.61"})
    do("DELETE networks/{network_id}/scan-ignores/{ignore_id}", ignore_id=ignored)
    do("DELETE networks/{network_id}/scan")
    do("PUT sites/{site_id}", {"description": "x"})

    do("DELETE public-addresses/{address_id}", address_id=address)
    do("DELETE reservations/{reservation_id}", reservation_id=kept)
    do("DELETE vips/{vip_id}", vip_id=vip)
    do("DELETE bonds/{bond_id}", bond_id=lag)
    do(f"DELETE {P}/{{port_id}}", appliance_id=switch, port_id=port)
    do(f"DELETE {A}", appliance_id=switch)
    do("DELETE wifis/{wifi_id}", wifi_id=wifi)
    do("DELETE interfaces/{interface_id}", interface_id=vnic)
    do("DELETE clusters/{cluster_id}", cluster_id=milan["cluster"])
    do("DELETE hosts/{host_id}", host_id=vm)
    do("DELETE networks/{network_id}", network_id=lan)

    not_theirs = {f"POST {path}" for path in ("labels", "sites", "overlays", "site-vpns")} | {"DELETE sites/{site_id}"} | {
        f"{method} {path}" for path in ("labels/{label_id}", "overlays/{overlay_id}", "site-vpns/{vpn_id}")
        for method in ("PUT", "DELETE")
    }
    assert {route for route, _ in _writes(app)} - done == not_theirs
    assert _rome(_data(), rome) == was
    assert not [t for t in texts if MARK in t or any(i in t for i in rome.values())]


# --- what they can't change --------------------------------------------------


def _refused(client, expected, *calls) -> None:
    before = _data()
    for method, path, body in calls:
        assert (_said(client.request(method, f"/api/{path}", json=body)), method, path) == (expected, method, path)
    assert _data() == before


def test_what_belongs_to_the_whole_workspace(milan_only, world):
    milan, _, both = world
    _refused(
        milan_only, OUTSIDE,
        ("POST", "sites", {"name": "new"}), ("DELETE", f"sites/{milan['site']}", None),
        ("POST", "labels", {"name": "new"}),
        ("PUT", f"labels/{milan['label']}", {"name": "new"}), ("DELETE", f"labels/{milan['label']}", None),
        ("POST", "overlays", {"name": "new", "provider": "vpn", "topology": "mesh", "subnet": "100.78.0.0/24"}),
        ("PUT", f"overlays/{both['mesh']}", {"name": "new"}), ("DELETE", f"overlays/{both['mesh']}", None),
        ("POST", "clusters", {"name": "new"}), ("POST", "wifis", {"ssid": "new"}),
    )


_SITE = {
    "name": "new", "description": "x", "latitude": 45.0, "longitude": 9.0, "icon_emoji": "🏠", "download_mbps": 100,
    "upload_mbps": 50, "public_subnet": "203.0.113.0/29", "speedtest_expected": True, "cloud": True, "region": "r",
    "zone": "z", "color": "lime", "image_base64": None,
}


def test_the_record_of_their_own_site(user_client, acme, erin, world, keep):  # noqa: F811
    """Every field of it, and no other site is made, seen or deleted."""
    milan, rome, _ = world
    site, empty = f"/api/sites/{milan['site']}", f"/api/sites/{milan['vnet']}"
    keep(UUID(milan["site"]), UUID(milan["vnet"]))
    was = _rome(_data(), rome)
    assert set(_SITE) == set(m.SiteUpdate.model_fields)
    for field, value in _SITE.items():
        body = {k: _SITE[k] for k in ("latitude", "longitude")} if field in ("latitude", "longitude") else {field: value}
        r = erin.put(site, json=body)
        assert r.status_code == 200, (field, r.text)
        if field != "public_subnet":  # its records are read apart
            assert r.json()[field] == value
    assert _SITE["public_subnet"] in erin.get("/api/public-addresses").text
    assert user_client.get(site, headers=_in(acme)).json()["name"] == "new"
    # An empty one too: it isn't what is in it that keeps it.
    _refused(erin, OUTSIDE, ("DELETE", site[5:], None), ("DELETE", empty[5:], None), ("POST", "sites", {"name": "other"}))
    for method in ("PUT", "DELETE"):
        r = erin.request(method, f"/api/sites/{rome['site']}", json={"name": "x"} if method == "PUT" else None)
        assert _said(r) == (404, "site_not_found")
    taken = erin.put(site, json={"name": MARK})
    assert taken.status_code == 409 and MARK not in taken.text
    assert _rome(_data(), rome) == was


NOWHERE_YET = (422, "host_needs_your_site")


def test_a_new_host_is_at_one_of_their_sites_at_once(milan_only, world):
    milan, _, both = world
    host = {"hostname": "new", "kind": "physical"}
    _refused(
        milan_only, NOWHERE_YET,
        ("POST", "hosts", host), ("POST", "hosts", {**host, "interface": {"name": "eth0"}}),
        # In a cluster of both sites it would be at neither.
        ("POST", "hosts", {**host, "cluster_id": both["cluster"]}),
    )
    at_milan = {"interface": {"network_id": milan["lan"], "ip": "10.1.0.77"}}
    for body in (at_milan, {"cluster_id": milan["cluster"]}, {"kind": "virtual", "parent_host_ids": [milan["node"]]},
                 {**at_milan, "interface": {"network_id": milan["spare"]}, "cluster_id": both["cluster"]}):
        made = milan_only.post("/api/hosts", json={**host, **body})
        assert made.status_code == 201, made.text
        assert milan_only.get(f"/api/hosts/{made.json()['id']}").status_code == 200


def test_which_records_they_see_and_cant_change(user_client, acme, milan_only, world):  # noqa: F811
    milan, rome, both = world
    said = milan_only.get("/api/site-access")
    assert said.status_code == 200
    body = said.json()
    assert body["site_ids"] == [milan["site"]]
    fixed = set(body["read_only_ids"])
    assert {both[k] for k in ("host", "wifi", "cluster", "vpn", "mesh")} | {milan["label"]} <= fixed
    assert not fixed & {milan[k] for k in ("site", "node", "vm", "lan", "wifi", "cluster", "router", "nic", "vip")}
    assert not fixed & (set(rome.values()) | {both["there"]})
    everything = user_client.get("/api/site-access", headers=_in(acme))
    assert everything.json() == {"site_ids": None, "read_only_ids": []}


def test_what_is_at_another_site_too(milan_only, world):
    """Seen, not changed; but their own part of it is theirs."""
    milan, _, both = world
    _refused(
        milan_only, OUTSIDE,
        ("PUT", f"hosts/{both['host']}", {"description": "x"}), ("DELETE", f"hosts/{both['host']}", None),
        ("PUT", f"wifis/{both['wifi']}", {"ssid": "x"}), ("DELETE", f"wifis/{both['wifi']}", None),
        ("PUT", f"clusters/{both['cluster']}", {"name": "x"}), ("DELETE", f"clusters/{both['cluster']}", None),
        ("PUT", f"clusters/{both['cluster']}", {"host_ids": [milan["vm"]]}),
        # On no network it would be everywhere the host is.
        ("POST", "interfaces", {"host_id": both["host"], "name": "x"}),
    )
    assert milan_only.put(f"/api/interfaces/{both['here']}", json={"ip": "10.1.0.41"}).status_code == 200
    assert milan_only.post(
        "/api/interfaces", json={"host_id": both["host"], "name": "x", "network_id": milan["lan"], "ip": "10.1.0.42"},
    ).status_code == 201


def test_the_hidden_interface_of_a_host_they_see(milan_only, world):
    milan, _, both = world
    before = _data()
    for path, body in (
        ("bonds", {"name": "b", "host_id": both["host"], "member_ids": ["?"]}),
        ("bonds", {"name": "b", "host_id": both["host"], "member_ids": [both["here"], "?"]}),
        (f"interfaces/{milan['free']}/link", {"peer_interface_id": "?"}),
        ("interfaces/?/link", {"peer_interface_id": milan["free"]}),
    ):
        said = []
        for i in (both["there"], str(uuid4())):
            r = milan_only.post(f"/api/{path.replace('?', i)}", json=json.loads(json.dumps(body).replace("?", i)))
            said.append((r.status_code, r.text.replace(i, "?")))
        assert said[0] == said[1] and said[0][0] >= 400, said
    _refused(milan_only, OUTSIDE, ("PUT", f"hosts/{both['host']}/interfaces/order", {"interface_ids": [both["here"]]}))
    assert _data() == before


@pytest.mark.parametrize("names_the_workspace", [True, False])
def test_the_agent_of_a_site(milan_only, world, names_the_workspace):  # noqa: F811
    """These routes find the workspace from the site, without the header too."""
    if not names_the_workspace:
        del milan_only.headers["X-Tenant-ID"]
    milan, rome, _ = world
    was = _rome(_data(), rome)
    said = {}
    for site in (milan["site"], rome["site"], str(uuid4())):
        said[site] = [
            (r.status_code, r.text.replace(site, "?")) for r in (
                milan_only.post(f"/api/sites/{site}/agent/report", json=_BODIES["POST sites/{site_id}/agent/report"]),
                milan_only.put(f"/api/sites/{site}/public-ip", json=_BODIES["PUT sites/{site_id}/public-ip"]),
                milan_only.get(f"/api/sites/{site}/speedtests"),
            )
        ]
    at_milan, at_rome, nowhere = said.values()
    assert [status for status, _ in at_milan] == [200, 204, 200]
    assert at_rome == nowhere and {status for status, _ in at_rome} == {404}
    assert _rome(_data(), rome) == was


@pytest.mark.parametrize("role", ["viewer", "manager"])
def test_a_service_token(make_client, user_client, acme, world, keep, role):  # noqa: F811
    milan, rome, _ = world
    keep(UUID(milan["site"]))
    made = user_client.post(f"/api/tenants/{acme}/tokens", json={"name": "t", "role": role})
    c = make_client()
    c.headers["Authorization"] = f"Bearer {made.json()['token']}"
    for node, site, manager in ((milan["node"], milan["site"], 200), (rome["node"], rome["site"], 404)):
        for r in (
            c.put(f"/api/hosts/{node}", json={"description": "x"}),
            c.put(f"/api/sites/{site}", json={"description": "x", "public_subnet": "203.0.113.0/29"}),
            c.post(f"/api/sites/{site}/agent/report", json=_BODIES["POST sites/{site_id}/agent/report"]),
        ):
            assert r.status_code == (manager if role == "manager" else 403 if site == milan["site"] else r.status_code)
            assert r.status_code != 200 or site == milan["site"]
    for r in (c.post("/api/sites", json={"name": "new"}), c.delete(f"/api/sites/{milan['site']}")):
        assert r.status_code == 403 and (role == "viewer" or _said(r) == OUTSIDE)
    assert c.get("/api/sites").json()[0]["id"] == milan["site"] and len(c.get("/api/sites").json()) == 1


def test_a_vpn_to_a_hidden_site_is_read_only(milan_only, world):
    _refused(
        milan_only, OUTSIDE,
        ("PUT", f"site-vpns/{world[2]['vpn']}", {"ip_a": "10.255.0.9"}), ("DELETE", f"site-vpns/{world[2]['vpn']}", None),
    )


def test_a_vpn_between_two_sites_of_theirs(erin, world, keep):  # noqa: F811
    milan, rome, both = world
    keep(UUID(milan["site"]), UUID(milan["vnet"]))
    body = {"site_a_id": milan["site"], "site_b_id": milan["vnet"], "ip_a": "10.255.3.1", "ip_b": "10.255.3.2"}
    vpn = erin.post("/api/site-vpns", json=body)
    assert vpn.status_code == 201
    assert erin.put(f"/api/site-vpns/{vpn.json()['id']}", json={"site_b_id": rome["site"]}).status_code == 404
    assert erin.put(f"/api/site-vpns/{vpn.json()['id']}", json={"ip_a": "10.255.3.9"}).status_code == 200
    assert erin.delete(f"/api/site-vpns/{vpn.json()['id']}").status_code == 200


def test_a_deletion_that_would_change_something_hidden(user_client, acme, milan_only, world):  # noqa: F811
    """A machine of Milan that a VM of Rome may run on."""
    milan, rome, _ = world
    alone = user_client.post("/api/hosts", json={"hostname": "alone", "kind": "physical"}, headers=_in(acme)).json()["id"]
    nic = {"host_id": alone, "name": "a", "network_id": milan["lan"], "ip": "10.1.0.60"}
    assert user_client.post("/api/interfaces", json=nic, headers=_in(acme)).status_code == 201
    body = {"hostname": "guest", "kind": "virtual", "parent_host_ids": [alone]}
    guest = user_client.post("/api/hosts", json=body, headers=_in(acme)).json()["id"]
    nic = {"host_id": guest, "name": "a", "network_id": rome["lan"], "ip": "10.2.0.60"}
    assert user_client.post("/api/interfaces", json=nic, headers=_in(acme)).status_code == 201
    _refused(milan_only, USED, ("DELETE", f"hosts/{alone}", None))
    assert "guest" not in milan_only.delete(f"/api/hosts/{alone}").text


def test_nothing_vanishes_on_save(milan_only, world):
    milan, _, _ = world
    _refused(
        milan_only, LEAVES,
        ("PUT", f"wifis/{milan['wifi']}", {"network_ids": []}),
        ("PUT", f"networks/{milan['lan']}", {"wifi_ids": []}),
        ("PUT", f"clusters/{milan['cluster']}", {"host_ids": [], "vip_ids": []}),
    )
    said = milan_only.put(f"/api/wifis/{milan['wifi']}", json={"network_ids": []}).json()
    assert said["params"] == {"name": "milan-wifi"}
    host = milan_only.post("/api/hosts", json={"hostname": "x", "kind": "physical", "cluster_id": milan["cluster"]}).json()["id"]
    _refused(milan_only, LEAVES, ("PUT", f"hosts/{host}", {"cluster_id": None}))


def test_the_vlans_of_a_whole_bond(milan_only, world):
    """`whole_bond` (#632) writes every port of the bond, and a bond has the
    ports of one appliance. Should a port of another one be in it all the same,
    at a hidden site, the whole save is refused."""
    milan, rome, _ = world
    path = f"appliances/{milan['router']}/ports/{milan['port']}"
    body = {"untagged_vlan": 10, "whole_bond": True}
    assert milan_only.put(f"/api/{path}", json=body).status_code == 200
    with Session(engine) as s:
        s.exec(update(m.AppliancePort).where(m.AppliancePort.id == UUID(rome["port"])).values(bond_id=UUID(milan["trunk"])))
        s.commit()
    _refused(milan_only, OUTSIDE, ("PUT", path, {**body, "untagged_vlan": 20}))


def test_the_rules_still_see_everything(milan_only, world):
    """An address or a name a hidden record has is taken; by whom isn't said."""
    r = milan_only.post("/api/clusters", json={"name": f"{MARK}-cluster", "host_ids": [world[0]["node"]]})
    assert r.status_code == 409 and MARK not in r.text


def test_an_admin_is_not_asked(user_client, acme, milan_only, world):  # noqa: F811
    r = user_client.put(f"/api/hosts/{world[2]['host']}", json={"description": "x"}, headers=_in(acme))
    assert r.status_code == 200


# --- the gate itself ---------------------------------------------------------


@pytest.fixture
def saving(world, acme):  # noqa: F811
    with Session(engine) as s:
        limit_session(s, UUID(acme), SiteAccess(frozenset({UUID(world[0]["site"])})), writing=True)
        yield s


def test_a_bulk_change_is_refused(saving):
    for statement in (update(m.Host).values(description="x"), delete(m.Host), delete(m.SiteSpeedtest)):
        with pytest.raises(RuntimeError):
            saving.exec(statement)


def test_after_the_commit_the_filter_is_back(saving, world):
    milan, rome, _ = world
    assert saving.get(m.Host, UUID(rome["node"])) is not None  # the rules see it
    host = saving.get(m.Host, UUID(milan["node"]))
    host.description = "x"
    saving.commit()
    assert saving.get(m.Host, UUID(rome["node"])) is None
    assert UUID(rome["node"]) not in saving.exec(select(m.Host.id)).all()
    host.description = "y"
    with pytest.raises(RuntimeError):
        saving.commit()


def test_a_refused_save_can_be_tried_again(saving, world):
    """The routes that lose a race roll back and start again."""
    milan, rome, _ = world
    saving.get(m.Host, UUID(rome["node"])).description = "x"
    with pytest.raises(Exception) as refused:
        saving.commit()
    assert refused.value.code == "outside_your_sites"
    saving.rollback()
    saving.get(m.Host, UUID(milan["node"])).description = "x"
    saving.commit()
    with Session(engine) as s:
        assert s.get(m.Host, UUID(rome["node"])).description is None
        assert s.get(m.Host, UUID(milan["node"])).description == "x"


def test_a_change_in_a_request_that_reads_is_refused(world, acme):  # noqa: F811
    with Session(engine) as s:
        limit_session(s, UUID(acme), SiteAccess(frozenset({UUID(world[0]["site"])})))
        s.get(m.Host, UUID(world[0]["node"])).description = "x"
        with pytest.raises(RuntimeError):
            s.commit()


def test_two_saves_know_nothing_of_each_other(world, acme):  # noqa: F811
    """The next request on the same connection is not held to anything."""
    with Session(engine) as s:
        limit_session(s, UUID(acme), SiteAccess(frozenset({UUID(world[0]["site"])})), writing=True)
    with Session(engine) as s:
        assert site_access._KEY not in s.info
        assert len(s.exec(select(m.Site.id)).all()) == 4


# --- a save that undoes a part of itself --------------------------------------

def _saving(tenant, site: str) -> Session:
    s = Session(engine)
    limit_session(s, UUID(str(tenant)), SiteAccess(frozenset({UUID(site)})), writing=True)
    return s


def test_pointed_at_and_deleted_by_the_same_save(world, acme):  # noqa: F811
    """The database drops the pointer by itself: the hidden host was changed all the same."""
    milan, rome, _ = world
    before = _data()
    with _saving(acme, milan["site"]) as s:
        s.get(m.Host, UUID(rome["node"])).cluster_id = UUID(milan["cluster"])
        s.flush()
        s.delete(s.get(m.Cluster, UUID(milan["cluster"])))
        with pytest.raises(ApiError) as refused:
            s.commit()
        s.rollback()
    assert refused.value.code in {OUTSIDE[1], USED[1]}
    assert _data() == before


def test_made_and_dropped_by_the_same_save_is_nobodys(world, acme):  # noqa: F811
    milan, _, _ = world
    before = _data()
    with _saving(acme, milan["site"]) as s:
        made = m.Host(hostname="brief", kind="virtual", tenant_id=UUID(str(acme)))
        s.add(made)
        s.flush()
        s.add(m.HostLabel(host_id=made.id, label_id=UUID(milan["label"])))
        s.flush()
        s.delete(made)
        s.commit()
    assert _data() == before
