"""Whose records and whose tokens a caller reaches, with limited tokens
(#688). Beside `test_authorization_matrix.py`, whose attacks it makes again
with them: a token's limits only ever take away.

- a limited token of somebody else reaches no more than an unlimited one;
- an id of another scope in a BODY answers like one that doesn't exist, for
  every field of every write that takes one, and one in a filter finds
  nothing;
- a token's limits and the addresses it is used from are its owner's, or
  its workspace's admins', in a browser."""
import typing
from uuid import UUID, uuid4

import pytest
from fastapi.routing import APIRoute
from pydantic import BaseModel
from sqlmodel import Session, select

import models as m
import token_limits as t
from tests.conftest import join
from tests.test_authorization_matrix import (  # noqa: F401 - fixtures
    _attack, _export, _ids_for, _me, _scoped_operations, _user, demo, shared,
)

ALL = t.Limits(
    frozenset(t.AREAS), frozenset(t.PROPERTIES), frozenset(), frozenset(t.PROPERTIES) - t.READ_ONLY,
    frozenset(t.AREAS), frozenset(t.AREAS),
).stored()
READ = {"version": 1, "areas": {"sites": {"show": ["name"]}}}


def _bearer(token, tenant=None):
    return {"Authorization": f"Bearer {token}", **({"X-Tenant-ID": tenant} if tenant else {})}


def _personal(client, limits=ALL, scope="read-write"):
    r = client.post("/api/users/me/api-tokens", json={"name": "p", "scope": scope, "limits": limits})
    assert r.status_code == 201, r.text
    return r.json()


def _service(client, tenant, limits=ALL, role="manager"):
    r = client.post(f"/api/tenants/{tenant}/tokens", json={"name": "s", "role": role, "limits": limits})
    assert r.status_code == 201, r.text
    return r.json()


def _workspace(client, name):
    return client.post("/api/tenants", json={"name": name}).json()["id"]


# ------------------------------------------------------- records, by path


def test_limited_tokens_of_others_reach_nothing(app, shared, make_client):  # noqa: F811
    alice, bob, carol, tenant = shared
    before = _export(alice, tenant)
    ops = _scoped_operations(app)
    ids_of = lambda n: _ids_for(n, None, UUID(tenant))  # noqa: E731
    other = _workspace(carol, "other")
    mine, service = _personal(carol)["token"], _service(carol, other)["token"]
    for headers in (
        _bearer(mine), _bearer(mine, tenant), _bearer(mine, other), _bearer(service), _bearer(service, tenant),
    ):
        assert _attack(make_client(), ops, ids_of, headers=headers) == []
    # A viewer's, and a workspace token that is one: they read, whatever the limits say.
    for headers in (
        _bearer(_personal(bob)["token"], tenant), _bearer(_service(alice, tenant, READ, "viewer")["token"]),
        _bearer(_personal(alice, READ, "read")["token"], tenant),
    ):
        assert _attack(make_client(), ops, ids_of, headers=headers, only_unsafe=True) == []
    assert _export(alice, tenant) == before


# ------------------------------------------------------- records, in a body

_MODEL = {
    "site_id": m.Site, "site_a_id": m.Site, "site_b_id": m.Site,
    "network_id": m.Network, "network_ids": m.Network, "management_network_id": m.Network,
    "host_id": m.Host, "host_ids": m.Host, "parent_host_id": m.Host, "parent_host_ids": m.Host,
    "cluster_id": m.Cluster, "label_ids": m.Label, "vip_id": m.Vip, "vip_ids": m.Vip,
    "wifi_id": m.Wifi, "wifi_ids": m.Wifi,
    "appliance_id": m.NetworkAppliance, "appliance_ids": m.NetworkAppliance, "wireless_uplink_id": m.NetworkAppliance,
    "cloud_network_id": m.NetworkAppliance, "way_out_id": m.NetworkAppliance, "way_out_network_ids": m.Network,
    "subnet_ids": m.Network,
    "wifi_ap_id": m.NetworkAppliance, "wifi_ap_ids": m.NetworkAppliance,
    "interface_id": m.Interface, "interface_ids": m.Interface, "bridge_interface_id": m.Interface,
    "bridge_interface_ids": m.Interface, "bridged_to_interface_id": m.Interface, "peer_interface_id": m.Interface,
    "port_id": m.AppliancePort, "port_ids": m.AppliancePort, "peer_port_id": m.AppliancePort,
    "member_ids": m.Interface, "peer_bond_id": m.Bond, "uplink_id": m.Uplink, "router_member_id": m.OverlayMember,
    "device_id": m.InLineDevice,
}


def _models_in(annotation):
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        yield annotation
    for arg in typing.get_args(annotation):
        yield from _models_in(arg)


def _id_fields(model, path=()):
    for name, field in model.model_fields.items():
        if inner := list(_models_in(field.annotation)):
            for one in inner:
                yield from _id_fields(one, (*path, name))
        elif "UUID" in str(field.annotation):
            yield (*path, name)


def _put(body, path, record_id):
    """`body` with the id at `path`: a set of one where a set goes."""
    name, *rest = path
    if rest and isinstance(body.get(name), dict):  # one record, not a list of them
        return {**body, name: _put(body[name], rest, record_id)}
    if rest:
        return {**body, name: [_put((body.get(name) or [{}])[0], rest, record_id)]}
    return {**body, name: [record_id] if name.endswith("_ids") else record_id}


def _own_records(client):
    """A scope of one's own with what the bodies below point at."""
    def new(path, **body):
        r = client.post(f"/api/{path}", json=body)
        assert r.status_code == 201, f"{path}: {r.text}"
        return r.json()["id"]

    a, b = new("sites", name="site-x", cloud=True), new("sites", name="site-y")
    wifi = new("wifis", ssid="wifi-x")
    net = new("networks", subnet="10.231.0.0/24", site_id=a, wifi_ids=[wifi])
    host, vm = new("hosts", hostname="nas-x"), new("hosts", hostname="vm-x", kind="virtual")
    switch = new("appliances", name="sw-x", kind="switch", site_id=a)
    router = new("appliances", name="rt-x", kind="router", site_id=a, virtual=True)
    nic = new("interfaces", host_id=host, name="eth0", network_id=net, ip="10.231.0.5")
    mesh = new("overlays", name="vpn-x", provider="x", topology="mesh", subnet="100.64.0.0/24")
    member = new("overlays/%s/members" % mesh, name="peer-x", kind="server", host_id=host, is_router=True)
    cabled, cabled_nic = new(f"appliances/{switch}/ports", number=8), new("interfaces", host_id=host, name="eth8")
    new(f"appliances/{switch}/ports/{cabled}/link", peer_interface_id=cabled_nic)
    return {
        "site": a, "site_b": b, "wifi": wifi, "net": net, "host": host, "vm": vm, "switch": switch, "router": router,
        "igw": new("appliances", name="igw-x", kind="igw", site_id=a),
        "vnet": new("appliances", name="vnet-x", kind="vnet", site_id=a),
        "ap": new("appliances", name="ap-x", kind="ap", site_id=a, wifi_ids=[wifi]),
        "nic": nic, "spare": new("interfaces", host_id=host, name="eth1"),
        "vm_nic": new("interfaces", host_id=vm, name="ens18"),
        "port": new(f"appliances/{switch}/ports", number=1),
        "vm_port": new(f"appliances/{router}/ports", number=1),
        "cluster": new("clusters", name="cl-x"),
        "vip": new("vips", hostname="vip-x", ip="10.231.0.8", network_id=net),
        "public": new("public-addresses", address="198.51.100.7", site_id=a),
        "cabled": cabled, "cabled_nic": cabled_nic,
        "panel": new("in-line-devices", name="panel-x", kind="patch_panel", site_id=a),
        "bond": new("bonds", name="bond0", mode="active-backup", host_id=host,
                    member_ids=[new("interfaces", host_id=host, name="eth2"),
                                new("interfaces", host_id=host, name="eth3")]),
        "mesh": mesh, "member": member, "hub": new("overlays", name="vpn-y", provider="x", topology="hub_spoke"),
        "peer": new(f"overlays/{mesh}/members", name="peer-y", kind="unknown"),
        "route": new(f"overlays/{mesh}/routes", subnet="10.231.0.0/24", site_id=a, router_member_id=member),
        "vpn": new("site-vpns", site_a_id=a, site_b_id=b, ip_a="192.0.2.1", ip_b="192.0.2.2"),
    }


def _bodies(o):
    """(method, path) -> its ids and a body it takes as it is; with a field,
    what goes with an id there."""
    address = {"addresses": [{"ip": "10.231.0.9", "network_id": o["net"]}]}
    router = {"overlay_id": o["mesh"], "site_id": o["site"]}
    new_nic = {"interface": {"name": "wt0", "ip": "100.64.0.9"}}
    return {
        ("POST", "/api/appliances"): ({}, {"name": "sw-new", "kind": "switch", "site_id": o["site"]}, {
            "parent_host_id": {"kind": "router", "virtual": True},
            "parent_host_ids": {"kind": "router", "virtual": True},
            "wifi_ids": {"kind": "ap"}, "wireless_uplink_id": {"kind": "ap"}, "addresses": address,
            "cloud_network_id": {"kind": "igw"}, "way_out_network_ids": {"kind": "igw"},
            "subnet_ids": {"kind": "vnet"},
        }),
        ("PUT", "/api/appliances/{appliance_id}"): ({"appliance_id": o["switch"]}, {}, {
            "parent_host_id": {"@appliance_id": o["router"]}, "parent_host_ids": {"@appliance_id": o["router"]},
            "wifi_ids": {"@appliance_id": o["ap"]}, "wireless_uplink_id": {"@appliance_id": o["ap"]},
            "addresses": address,
            "cloud_network_id": {"@appliance_id": o["igw"]}, "way_out_network_ids": {"@appliance_id": o["igw"]},
            "subnet_ids": {"@appliance_id": o["vnet"]},
        }),
        ("POST", "/api/appliances/{appliance_id}/duplicate"): ({"appliance_id": o["switch"]}, {"name": "sw-new"}, {}),
        ("POST", "/api/appliances/{appliance_id}/ports"): ({"appliance_id": o["router"]}, {"number": 9}, {}),
        ("PUT", "/api/appliances/{appliance_id}/ports/{port_id}"): (
            {"appliance_id": o["router"], "port_id": o["vm_port"]}, {}, {}),
        ("PUT", "/api/appliances/{appliance_id}/ports-poe"): (
            {"appliance_id": o["switch"]}, {"poe": True}, {}),
        ("PUT", "/api/appliances/{appliance_id}/ports-vlans"): (
            {"appliance_id": o["switch"]}, {"untagged_vlan": 10}, {}),
        ("PUT", "/api/appliances/{appliance_id}/ports-disabled"): (
            {"appliance_id": o["switch"]}, {"disabled": True}, {}),
        ("PUT", "/api/appliances/{appliance_id}/panel"): (
            {"appliance_id": o["switch"]}, {"panel_layout": None, "port_numbers": [{"number": 2}]}, {}),
        ("POST", "/api/appliances/{appliance_id}/ports/{port_id}/link"): (
            {"appliance_id": o["switch"], "port_id": o["port"]}, {}, {"device_id": {"peer_interface_id": o["spare"]}}),
        ("PUT", "/api/appliances/{appliance_id}/ports/{port_id}/link/path"): (
            {"appliance_id": o["switch"], "port_id": o["cabled"]}, {}, {}),
        ("PUT", "/api/appliances/{appliance_id}/ports/{port_id}/uplink"): (
            {"appliance_id": o["router"], "port_id": o["vm_port"]}, {"kind": "dsl", "make_wan": True}, {}),
        ("PUT", "/api/interfaces/{interface_id}/link/path"): ({"interface_id": o["cabled_nic"]}, {}, {}),
        ("PUT", "/api/interfaces/{interface_id}/uplink"): ({"interface_id": o["spare"]}, {"kind": "dsl"}, {}),
        ("POST", "/api/in-line-devices"): ({}, {"name": "panel-new", "kind": "patch_panel"}, {}),
        ("PUT", "/api/in-line-devices/{device_id}"): (
            {"device_id": o["panel"]}, {"name": "panel-x", "kind": "patch_panel"}, {}),
        ("POST", "/api/bonds"): (
            {}, {"name": "bond-new", "mode": "active-backup", "host_id": o["host"], "member_ids": []},
            {"appliance_id": {"host_id": None}}),
        ("PUT", "/api/bonds/{bond_id}"): ({"bond_id": o["bond"]}, {}, {}),
        ("POST", "/api/bonds/{bond_id}/connect"): ({"bond_id": o["bond"]}, {}, {}),
        ("POST", "/api/clusters"): ({}, {"name": "cl-new"}, {}),
        ("PUT", "/api/clusters/{cluster_id}"): ({"cluster_id": o["cluster"]}, {}, {}),
        ("POST", "/api/hosts"): ({}, {"hostname": "vm-new", "kind": "virtual"}, {
            "network_id": {"interface": {}},
            "wifi_id": {"kind": "physical", "interface": {"network_id": o["net"], "addressing": "dhcp"}},
            **{f: {"kind": "physical", "interface": {
                "network_id": o["net"], "addressing": "dhcp", "wifi_id": o["wifi"]}}
               for f in ("wifi_ap_id", "wifi_ap_ids")},
        }),
        ("PUT", "/api/hosts/{host_id}"): ({"host_id": o["vm"]}, {}, {}),
        ("PUT", "/api/hosts/{host_id}/interfaces/order"): ({"host_id": o["host"]}, {}, {}),
        ("POST", "/api/interfaces"): ({}, {"host_id": o["host"], "name": "eth-new"}, {
            "wifi_id": {"network_id": o["net"], "addressing": "dhcp"},
            "wifi_ap_id": {"network_id": o["net"], "addressing": "dhcp", "wifi_id": o["wifi"]},
            "wifi_ap_ids": {"network_id": o["net"], "addressing": "dhcp", "wifi_id": o["wifi"]},
        }),
        ("PUT", "/api/interfaces/{interface_id}"): ({"interface_id": o["spare"]}, {}, {
            "bridged_to_interface_id": {"@interface_id": o["vm_nic"]},
            "wifi_id": {"@interface_id": o["nic"]},
            "wifi_ap_id": {"@interface_id": o["nic"], "wifi_id": o["wifi"]},
            "wifi_ap_ids": {"@interface_id": o["nic"], "wifi_id": o["wifi"]},
        }),
        ("POST", "/api/interfaces/{interface_id}/link"): (
            {"interface_id": o["spare"]}, {}, {"device_id": {"peer_interface_id": o["nic"]}}),
        ("POST", "/api/interfaces/{vm_interface_id}/bridge"): ({"vm_interface_id": o["vm_nic"]}, {}, {}),
        ("POST", "/api/networks"): ({}, {"subnet": "10.232.0.0/24", "site_id": o["site"]}, {}),
        ("PUT", "/api/networks/{network_id}"): ({"network_id": o["net"]}, {}, {}),
        ("POST", "/api/public-addresses"): ({}, {"address": "198.51.100.9", "site_id": o["site"]},
                                            {"uplink_id": {"site_id": None}}),
        ("PUT", "/api/public-addresses/{address_id}"): ({"address_id": o["public"]}, {}, {}),
        ("PUT", "/api/overlays/{overlay_id}/sites/{site_id}"): (router, {}, {
            "host_id": {"routers": [new_nic]}, "interface_id": {"routers": [{"host_id": o["host"]}]},
            "appliance_id": {"routers": [{"ip": "100.64.0.9"}]},
        }),
        ("POST", "/api/overlays"): ({}, {"name": "vpn-new", "provider": "x", "topology": "mesh"}, {}),
        ("PUT", "/api/overlays/{overlay_id}"): ({"overlay_id": o["hub"]}, {}, {}),
        ("POST", "/api/overlays/{overlay_id}/members"): (
            {"overlay_id": o["mesh"]}, {"name": "peer-new", "kind": "unknown"}, {}),
        ("PUT", "/api/overlays/{overlay_id}/members/{member_id}"): (
            {"overlay_id": o["mesh"], "member_id": o["peer"]}, {}, {}),
        ("POST", "/api/overlays/{overlay_id}/routes"): (
            {"overlay_id": o["mesh"]},
            {"subnet": "10.233.0.0/24", "site_id": o["site"], "router_member_id": o["member"]}, {}),
        ("PUT", "/api/overlays/{overlay_id}/routes/{route_id}"): (
            {"overlay_id": o["mesh"], "route_id": o["route"]}, {}, {}),
        ("POST", "/api/site-vpns"): (
            {}, {"site_a_id": o["site"], "site_b_id": o["site_b"], "ip_a": "192.0.2.3", "ip_b": "192.0.2.4"}, {}),
        ("PUT", "/api/site-vpns/{vpn_id}"): ({"vpn_id": o["vpn"]}, {}, {}),
        ("POST", "/api/reservations"): ({}, {"ip": "10.231.0.20", "network_id": o["net"], "note": "later"}, {}),
        ("POST", "/api/vips"): ({}, {"hostname": "vip-new", "ip": "10.231.0.21", "network_id": o["net"]}, {}),
        ("PUT", "/api/vips/{vip_id}"): ({"vip_id": o["vip"]}, {}, {}),
        ("POST", "/api/wifis"): ({}, {"ssid": "wifi-new"}, {}),
        ("PUT", "/api/wifis/{wifi_id}"): ({"wifi_id": o["wifi"]}, {}, {}),
    }


# Not a record's id in there, or a set that must be the whole scope's.
_NOT_HERE = {"/api/import", "/api/wifi-vault", "/api/wifi-vault/disable", "/api/token-limits/preview"}
# The id must be one of a set that is the caller's own.
_NOT_MINE = {"bond_member_not_host_interface", "interface_order_incomplete"}


@pytest.mark.parametrize("limited", [False, True], ids=["session", "limited-token"])
def test_an_id_of_another_scope_in_a_body_is_one_that_does_not_exist(app, shared, make_client, limited):  # noqa: F811
    from dependencies import engine, get_context
    from openapi_contract import _calls

    alice, _bob, carol, tenant = shared
    bodies = _bodies(_own_records(carol))
    caller, headers = (make_client(), _bearer(_personal(carol)["token"])) if limited else (carol, {})
    victim, own = _export(alice, tenant), _export(carol)
    with Session(engine) as s:
        theirs = {model: str(s.exec(select(model.id).where(model.tenant_id == UUID(tenant))).first())
                  for model in {*_MODEL.values(), m.AppliancePort}}

    tried, wrong = 0, []
    for route in app.routes:
        if not isinstance(route, APIRoute) or route.body_field is None or get_context not in _calls(route):
            continue
        path, (method,) = route.path_format, route.methods
        if path in _NOT_HERE:
            continue
        fields = {f for model in _models_in(route.body_field.field_info.annotation) for f in _id_fields(model)}
        for field in sorted(fields):
            ids, body, extra = bodies[method, path]
            more = extra.get(field[-1]) or extra.get(field[0]) or {}
            ids = {**ids, **{k[1:]: v for k, v in more.items() if k[0] == "@"}}
            body = {**body, **{k: v for k, v in more.items() if k[0] != "@"}}
            for model in (m.Interface, m.AppliancePort) if field[-1] == "member_ids" else (_MODEL[field[-1]],):
                unknown = str(uuid4())
                r, nobodys = (
                    caller.request(method, path.format(**ids), json=_put(body, field, value), headers=headers)
                    for value in (theirs[model], unknown)
                )
                tried += 1
                # Anything else never got as far as looking for the record.
                same = (r.status_code, r.text.replace(theirs[model], unknown)) == (nobodys.status_code, nobodys.text)
                if not same or (r.status_code != 404 and r.json().get("code") not in _NOT_MINE):
                    wrong.append(f"{method} {path} {'.'.join(field)} -> {r.status_code} {r.text[:200]}")
    assert tried > 60
    assert wrong == []
    assert _export(alice, tenant) == victim
    assert _export(carol) == own


# A purpose of /api/search/choices that is about that id (#752).
_PURPOSE = {
    "host_id": "node", "interface_id": "interface", "port_id": "appliance", "appliance_id": "bridge",
    "site_id": "mesh_peer", "network_id": "host",
}


def test_an_id_of_another_scope_in_a_filter_finds_nothing(app, shared, make_client):  # noqa: F811
    from dependencies import engine, get_context
    from openapi_contract import _calls

    alice, _bob, carol, tenant = shared
    own = _own_records(carol)
    paths = {"site_id": own["site"], "overlay_id": own["mesh"], "network_id": own["net"], "appliance_id": own["switch"]}
    token = _bearer(_personal(carol)["token"])
    tried, leaks = 0, []
    for route in app.routes:
        if not isinstance(route, APIRoute) or "GET" not in route.methods or get_context not in _calls(route):
            continue
        for param in route.dependant.query_params:
            if param.name not in _MODEL:
                continue
            model = _MODEL[param.name]
            with Session(engine) as s:
                theirs = str(s.exec(select(model.id).where(model.tenant_id == UUID(tenant))).first())
            url = route.path_format.format(**paths)
            params = {param.name: theirs}
            if url == "/api/search/choices":
                params["purpose"] = _PURPOSE[param.name]
            r = alice.get(url, params=params, headers={"X-Tenant-ID": tenant})
            assert r.status_code in (200, 404), r.text
            for caller, headers in ((carol, {}), (make_client(), token)):
                r = caller.get(url, params=params, headers=headers)
                tried += 1
                found = r.json() if r.status_code == 200 else None
                if found and not (isinstance(found, dict) and not any(found.values())):
                    leaks.append(f"{url}?{param.name} -> {r.text[:200]}")
    assert tried >= 16
    assert leaks == []


# ----------------------------------------------------- the tokens themselves


def test_a_workspace_token_is_its_workspaces_admins_only(shared, make_client):  # noqa: F811
    alice, bob, carol, tenant = shared
    token = _service(alice, tenant, READ)
    other = _workspace(carol, "other")
    dave = _user(make_client, "dave")
    join(alice, dave, tenant, "dave", "manager")
    at = lambda scope, tail="": f"/api/tenants/{scope}/tokens/{token['id']}{tail}"  # noqa: E731
    admin = _personal(alice, None)["token"]

    def refused(client, scope, headers, expected):
        for method, url, body in (
            ("GET", at(scope, "/addresses"), None), ("PATCH", at(scope), {"limits": None}),
            ("PATCH", at(scope), {"limits": ALL}), ("DELETE", at(scope), None),
        ):
            r = client.request(method, url, json=body, headers=headers)
            assert (r.status_code, r.json()["code"]) == expected, (method, url, r.text)

    refused(carol, tenant, {}, (403, "not_a_member"))
    refused(carol, other, {}, (404, "tenant_token_not_found"))  # admin there, not here
    for member in (bob, dave):
        assert member.get(at(tenant, "/addresses")).status_code == 403
        for limits in (None, ALL):
            assert member.patch(at(tenant), json={"limits": limits}).status_code == 403
        assert member.delete(at(tenant)).status_code == 403
    # No token, its own or an admin's.
    for bearer in (token["token"], _service(alice, tenant, None)["token"], admin):
        c = make_client()
        for method, url, body in (
            ("GET", at(tenant, "/addresses"), None), ("GET", f"/api/tenants/{tenant}/tokens", None),
            ("PATCH", at(tenant), {"limits": None}), ("DELETE", at(tenant), None),
            ("POST", f"/api/tenants/{tenant}/tokens", {"name": "x", "role": "manager"}),
        ):
            assert c.request(method, url, json=body, headers=_bearer(bearer)).status_code in (401, 403), (method, url)
    left = [x for x in alice.get(f"/api/tenants/{tenant}/tokens").json() if x["id"] == token["id"]]
    assert left and left[0]["limits"] == token["limits"]


def test_a_personal_token_is_its_owners_only(shared, make_client):  # noqa: F811
    alice, bob, _carol, tenant = shared
    token = _personal(bob, READ)
    base = "/api/users/me/api-tokens"
    calls = (
        ("GET", f"{base}/{token['id']}/addresses", None), ("PATCH", f"{base}/{token['id']}", {"limits": None}),
        ("DELETE", f"{base}/{token['id']}", None),
    )
    for method, url, body in calls:  # the admin of a workspace bob is in
        for headers in ({}, {"X-Tenant-ID": tenant}):
            r = alice.request(method, url, json=body, headers=headers)
            assert (r.status_code, r.json()["code"]) == (404, "api_token_not_found"), r.text
    for bearer in (token["token"], _personal(bob, None)["token"]):
        for method, url, body in (*calls, ("GET", base, None), ("POST", base, {"name": "x", "scope": "read-write"})):
            r = make_client().request(method, url, json=body, headers=_bearer(bearer))
            assert r.status_code == 403, (method, url, r.text)
    left = [x for x in bob.get(base).json() if x["id"] == token["id"]]
    assert left and left[0]["limits"] == token["limits"]


def test_the_matches_of_an_address_are_the_tokens_scope(user_client, make_client):
    """The same address recorded by two accounts: each sees its own record."""
    from dependencies import engine

    seen = {}
    for name, client in (("alice", user_client), ("bob", _user(make_client, "bob"))):
        site = client.post("/api/sites", json={"name": f"site-{name}"}).json()["id"]
        net = client.post("/api/networks", json={"subnet": "10.20.0.0/24", "site_id": site}).json()["id"]
        host = client.post("/api/hosts", json={"hostname": f"nas-{name}"}).json()["id"]
        r = client.post("/api/interfaces", json={"host_id": host, "network_id": net, "ip": "10.20.0.5"})
        assert r.status_code == 201, r.text
        token = _personal(client, READ)
        with Session(engine) as s:
            now = m._now_utc()
            s.add(m.TokenAddress(user_token_id=UUID(token["id"]), ip="10.20.0.5", first_seen_at=now, last_seen_at=now))
            s.commit()
        seen[name] = client.get(f"/api/users/me/api-tokens/{token['id']}/addresses").json()[0]["matches"]
    assert {n: [x["name"] for x in found] for n, found in seen.items()} == {"alice": ["nas-alice"], "bob": ["nas-bob"]}


def test_limits_do_not_outlive_the_role(shared, make_client):  # noqa: F811
    """A member put down to viewer, then out: the token goes with the role."""
    alice, _bob, _carol, tenant = shared
    dave = _user(make_client, "dave")
    join(alice, dave, tenant, "dave", "manager")
    headers, c = _bearer(_personal(dave)["token"], tenant), make_client()
    assert c.post("/api/labels", json={"name": "one"}, headers=headers).status_code == 201
    member = f"/api/tenants/{tenant}/members/{_me(dave)}"
    assert alice.patch(member, json={"role": "viewer"}).status_code == 200
    assert c.post("/api/labels", json={"name": "two"}, headers=headers).status_code == 403
    assert c.get("/api/labels", headers=headers).status_code == 200
    assert alice.delete(member).status_code in (200, 204)
    assert c.get("/api/labels", headers=headers).status_code == 403
