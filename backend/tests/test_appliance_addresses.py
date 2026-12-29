"""Every address of an appliance (#624): a router is the gateway of each
network it routes. The same rules as a management address, in both
directions, on create, update and import; the state a save would leave is
what is judged."""

from __future__ import annotations

import copy
import re

import pytest
from sqlalchemy import event, text


@pytest.fixture
def lab(api):
    """A site with three networks, each with its gateway recorded, and one
    (`plain`) without."""
    site = api.site()
    nets = {
        name: api.network(site["id"], f"10.{n}.0.0/24", vlan=n, gateway=f"10.{n}.0.1")
        for name, n in (("lan", 20), ("iot", 30), ("dmz", 40))
    }
    nets["plain"] = api.network(site["id"], "10.50.0.0/24", vlan=50)
    return {"site": site, **nets}


def _at(net, ip, **kw) -> dict:
    return {"network_id": net["id"], "ip": ip, **kw}


def _router(api, lab, name="fw-1", status=201, **kw):
    body = {"kind": "router", "name": name, "site_id": lab["site"]["id"], **kw}
    r = api.c.post("/api/appliances", json=body)
    assert r.status_code == status, r.text
    return r.json()


def _put(api, appliance, status=200, **body):
    r = api.c.put(f"/api/appliances/{appliance['id']}", json=body)
    assert r.status_code == status, r.text
    return r.json()


def _pairs(appliance) -> set:
    return {(x["network_id"], x["ip"]) for x in appliance["addresses"]}


def _code(body) -> str:
    return body.get("code") or body["detail"][0]["type"]


# ---- writing the set -------------------------------------------------------

def test_the_gateway_of_every_network(api, lab):
    fw = _router(
        api, lab, port_count=2, management_ip="10.20.0.1", management_network_id=lab["lan"]["id"],
        addresses=[_at(lab["dmz"], "10.40.0.1"), _at(lab["iot"], "10.30.0.1")],
    )
    assert [x["ip"] for x in fw["addresses"]] == ["10.30.0.1", "10.40.0.1"]
    # The gateways are recorded already: nothing on the networks changes.
    assert api.c.get(f"/api/networks/{lab['iot']['id']}").json()["gateway"] == "10.30.0.1"

    port = fw["ports"][1]["id"]
    fw = _put(api, fw, addresses=[_at(lab["iot"], "10.30.0.1", port_id=port), _at(lab["iot"], "10.30.0.2")])
    assert _pairs(fw) == {(lab["iot"]["id"], "10.30.0.1"), (lab["iot"]["id"], "10.30.0.2")}
    assert fw["addresses"][0]["port_id"] == port


def test_omitted_or_null_keeps_the_set_and_empty_clears_it(api, lab):
    fw = _router(api, lab, addresses=[_at(lab["iot"], "10.30.0.1")])
    for body in ({"name": "fw-2"}, {"addresses": None}):
        assert _pairs(_put(api, fw, **body)) == {(lab["iot"]["id"], "10.30.0.1")}
    assert _put(api, fw, addresses=[])["addresses"] == []


def test_a_switch_that_routes_has_them_too(api, lab):
    sw = _router(api, lab, kind="switch", addresses=[_at(lab["iot"], "10.30.0.1")])
    assert len(sw["addresses"]) == 1


def test_one_save_swaps_the_management_address_with_another(api, lab):
    fw = _router(
        api, lab, management_ip="10.20.0.1", management_network_id=lab["lan"]["id"],
        addresses=[_at(lab["iot"], "10.30.0.1")],
    )
    fw = _put(
        api, fw, management_ip="10.30.0.1", management_network_id=lab["iot"]["id"],
        addresses=[_at(lab["lan"], "10.20.0.1")],
    )
    assert (fw["management_ip"], _pairs(fw)) == ("10.30.0.1", {(lab["lan"]["id"], "10.20.0.1")})


def test_the_same_address_twice_is_refused(api, lab):
    twice = [_at(lab["iot"], "10.30.0.1"), _at(lab["iot"], "10.30.0.1")]
    assert _code(_router(api, lab, status=422, addresses=twice)) == "appliance_address_twice"
    own = {"management_ip": "10.20.0.1", "management_network_id": lab["lan"]["id"]}
    body = _router(api, lab, status=422, addresses=[_at(lab["lan"], "10.20.0.1")], **own)
    assert _code(body) == "appliance_address_twice"
    fw = _router(api, lab, addresses=[_at(lab["lan"], "10.20.0.1")])
    # Only the management address is sent: the stored ones count too.
    assert _code(_put(api, fw, status=422, **own)) == "appliance_address_twice"


def test_an_unmanaged_appliance_has_none(api, lab):
    one = [_at(lab["iot"], "10.30.0.1")]
    assert _code(_router(api, lab, status=422, managed=False, addresses=one)) == "appliance_unmanaged_addresses"
    fw = _router(api, lab, addresses=one)
    assert _code(_put(api, fw, status=422, managed=False)) == "appliance_unmanaged_addresses"
    assert _put(api, fw, managed=False, addresses=[])["managed"] is False
    assert _code(_put(api, fw, status=422, addresses=one)) == "appliance_unmanaged_addresses"


@pytest.mark.parametrize("on", ["create", "update"])
@pytest.mark.parametrize(
    "ip, code",
    [
        ("10.99.0.1", "ip_outside_subnet"),
        ("10.30.0.0", "ip_is_network_address"),
        ("10.30.0.255", "ip_is_broadcast_address"),
        ("nonsense", "ip_address_invalid"),
    ],
)
def test_outside_or_reserved_addresses_are_refused(api, lab, on, ip, code):
    addresses = [_at(lab["iot"], ip)]
    if on == "create":
        body = _router(api, lab, status=422, addresses=addresses)
    else:
        body = _put(api, _router(api, lab), status=422, addresses=addresses)
    assert _code(body) == code


def test_never_on_a_mesh(api, lab):
    mesh = api._post("/api/overlays", {"name": "mesh", "provider": "generic", "topology": "mesh", "subnet": "100.64.0.0/24"})
    body = _router(api, lab, status=422, addresses=[{"network_id": mesh["network_id"], "ip": "100.64.0.1"}])
    assert _code(body) == "not_on_mesh_network"


def test_the_port_is_the_appliances_own(api, lab):
    other = _router(api, lab, name="sw-1", kind="switch", port_count=1)
    theirs = [_at(lab["iot"], "10.30.0.1", port_id=other["ports"][0]["id"])]
    assert _code(_router(api, lab, status=404, addresses=theirs)) == "port_not_found"
    fw = _router(api, lab, port_count=1)
    assert _code(_put(api, fw, status=404, addresses=theirs)) == "port_not_found"


def test_a_removed_port_leaves_the_address(api, lab):
    fw = _router(api, lab, port_count=1)
    port = fw["ports"][0]["id"]
    _put(api, fw, addresses=[_at(lab["iot"], "10.30.0.1", port_id=port)])
    assert api.c.delete(f"/api/appliances/{fw['id']}/ports/{port}").status_code == 200
    fw = api.c.get(f"/api/appliances/{fw['id']}").json()
    assert fw["addresses"] == [{"network_id": lab["iot"]["id"], "ip": "10.30.0.1", "port_id": None}]


def test_another_accounts_network_is_not_found(api, lab, make_client):
    from tests.conftest import Api, login, register

    client = make_client()
    register(client, "bob")
    login(client, "bob")
    other = Api(client)
    site = other.site()
    fw = _router(other, {"site": site}, name="fw-2")
    theirs = _at(lab["iot"], "10.30.0.1")
    management = {"management_network_id": theirs["network_id"], "management_ip": theirs["ip"]}
    # Whatever else is wrong with the save, the answer says nothing of it.
    for body, code in (
        ({"addresses": [theirs]}, "network_not_found"),
        ({"addresses": [theirs, theirs]}, "network_not_found"),
        ({"addresses": [{**theirs, "record_as_gateway": True}]}, "network_not_found"),
        ({**management, "addresses": [theirs]}, "network_not_found"),
        ({**management, "management_record_as_gateway": True}, "management_network_not_found"),
    ):
        for refused in (_router(other, {"site": site}, status=404, **body), _put(other, fw, status=404, **body)):
            assert _code(refused) == code
            assert "10.30.0" not in str(refused)


# ---- one owner per address, whoever comes second ----------------------------

def _host(api, lab, ip):
    host = api.host("srv-1")
    return api.c.post("/api/interfaces", json={
        "host_id": host["id"], "name": "eth0", "network_id": lab["iot"]["id"], "ip": ip})


def _vip(api, lab, ip):
    return api.c.post("/api/vips", json={"hostname": "vip-1", "network_id": lab["iot"]["id"], "ip": ip})


def _reservation(api, lab, ip):
    return api.c.post("/api/reservations", json={"network_id": lab["iot"]["id"], "ip": ip, "note": "router"})


def _managed(api, lab, ip):
    return api.c.post("/api/appliances", json={
        "kind": "switch", "name": "sw-1", "site_id": lab["site"]["id"],
        "management_ip": ip, "management_network_id": lab["iot"]["id"]})


def _further(api, lab, ip):
    return api.c.post("/api/appliances", json={
        "kind": "switch", "name": "sw-1", "site_id": lab["site"]["id"], "addresses": [_at(lab["iot"], ip)]})


OWNERS = [_host, _vip, _managed, _further]


@pytest.mark.parametrize("owner", [*OWNERS, _reservation], ids=lambda f: f.__name__)
def test_whoever_writes_second_is_refused(api, lab, owner):
    _router(api, lab, addresses=[_at(lab["iot"], "10.30.0.9")])
    r = owner(api, lab, "10.30.0.9")
    assert (r.status_code, r.json()["code"]) == (409, "ip_used_by_appliance"), r.text


@pytest.mark.parametrize("on", ["create", "update"])
@pytest.mark.parametrize("owner", OWNERS, ids=lambda f: f.__name__)
def test_an_address_already_owned_is_refused(api, lab, owner, on):
    assert owner(api, lab, "10.30.0.9").status_code == 201
    addresses = [_at(lab["iot"], "10.30.0.9")]
    if on == "create":
        body = _router(api, lab, status=409, addresses=addresses)
    else:
        body = _put(api, _router(api, lab), status=409, addresses=addresses)
    assert body["code"].startswith("ip_used_by_")


def test_a_reservation_is_consumed(api, lab):
    assert _reservation(api, lab, "10.30.0.9").status_code == 201
    _router(api, lab, addresses=[_at(lab["iot"], "10.30.0.9")])
    assert api.c.get("/api/reservations").json() == []


@pytest.mark.parametrize("first", ["address", "public"])
def test_a_machines_public_address_is_seen_both_ways(api, first):
    site = api.site()
    net = api.network(site["id"], "203.0.113.0/28")
    lan = api.network(site["id"], "10.20.0.0/24")
    nic = api.interface(api.host("srv-1")["id"], "eth0", network_id=lan["id"], ip="10.20.0.10")
    lab = {"site": site}

    def public():
        return api.c.put(f"/api/interfaces/{nic['id']}", json={"public_addresses": ["203.0.113.5"]})

    if first == "address":
        _router(api, lab, addresses=[_at(net, "203.0.113.5")])
        assert (public().status_code, public().json()["code"]) == (409, "ip_used_by_appliance")
    else:
        assert public().status_code == 200
        _router(api, lab, status=409, addresses=[_at(net, "203.0.113.5")])


def test_the_routers_own_public_address_may_be_one_of_them(api):
    site = api.site()
    net = api.network(site["id"], "203.0.113.0/28")
    fw = _router(api, {"site": site}, port_count=1, addresses=[_at(net, "203.0.113.5")])
    port = fw["ports"][0]["id"]
    assert api.c.put(f"/api/appliances/{fw['id']}/ports/{port}", json={"role": "wan"}).status_code == 200
    line = {"kind": "fiber", "role": "primary", "carrier": None, "public_addresses": ["203.0.113.5"],
            "download_mbps": None, "upload_mbps": None}
    r = api.c.put(f"/api/appliances/{fw['id']}/ports/{port}/uplink", json=line)
    assert r.status_code == 200, r.text
    # And the other way round: saved again, taken off and put back.
    _put(api, fw, addresses=[])
    _put(api, fw, addresses=[_at(net, "203.0.113.5")])


# ---- the network's gateway ---------------------------------------------------

def test_recording_the_gateway_is_asked_for(api, lab):
    def gateway():
        return api.c.get(f"/api/networks/{lab['plain']['id']}").json()["gateway"]

    fw = _router(api, lab, addresses=[_at(lab["plain"], "10.50.0.1")])
    assert gateway() is None
    _put(api, fw, addresses=[_at(lab["plain"], "10.50.0.1", record_as_gateway=True)])
    assert gateway() == "10.50.0.1"
    # Asked again for the same address: nothing to do.
    _put(api, fw, addresses=[_at(lab["plain"], "10.50.0.1", record_as_gateway=True)])


def test_a_recorded_gateway_is_never_rewritten_and_nothing_is_saved(api, lab):
    fw = _router(api, lab)
    body = _put(api, fw, status=409, addresses=[_at(lab["iot"], "10.30.0.7", record_as_gateway=True)])
    assert body["code"] == "network_gateway_recorded"
    assert api.c.get(f"/api/networks/{lab['iot']['id']}").json()["gateway"] == "10.30.0.1"
    assert api.c.get(f"/api/appliances/{fw['id']}").json()["addresses"] == []


def test_the_management_address_too(api, lab):
    assert _code(_router(api, lab, status=422, management_record_as_gateway=True)) == "appliance_gateway_needs_address"
    fw = _router(
        api, lab, management_ip="10.50.0.1", management_network_id=lab["plain"]["id"],
        management_record_as_gateway=True,
    )
    assert api.c.get(f"/api/networks/{lab['plain']['id']}").json()["gateway"] == "10.50.0.1"
    row = api.c.get(f"/api/appliances/overview?appliance_id={fw['id']}").json()[0]
    assert row["management_gateway"] is True


# ---- where they show ---------------------------------------------------------

def test_every_view_of_the_network_has_them(api, lab):
    fw = _router(api, lab, port_count=1)
    port = fw["ports"][0]["id"]
    _put(api, fw, addresses=[
        _at(lab["iot"], "10.30.0.1", port_id=port), _at(lab["iot"], "10.30.0.2"), _at(lab["plain"], "10.50.0.1")])
    nid = lab["iot"]["id"]
    rows = {r["ip"]: r for r in api.c.get(f"/api/networks/{nid}/addresses").json()}
    gateway = rows["10.30.0.1"]
    assert (gateway["kind"], gateway["appliance_id"], gateway["gateway"]) == ("appliance", fw["id"], True)
    assert (gateway["interface"], rows["10.30.0.2"]["interface"]) == ("Port 1", None)
    assert api.c.get(f"/api/networks/{nid}/next-ip").json()["ip"] == "10.30.0.3"

    row = api.c.get("/api/appliances/overview").json()[0]
    assert [(x["ip"], x["gateway"], x["port_id"], x["network"]["vlan"]) for x in row["addresses"]] == [
        ("10.30.0.1", True, port, 30), ("10.30.0.2", False, None, 30), ("10.50.0.1", False, None, 50)]
    assert row["management_gateway"] is False

    graph = api.c.get(f"/api/topology?network_id={nid}").json()
    node = next(n for n in graph["nodes"] if n["type"] == "appliance")
    assert len(node["data"]["addresses"]) == 3
    members = [e for e in graph["edges"] if e["kind"] == "membership" and e["source"] == node["id"]]
    assert [e["target"] for e in members] == [f"network:{nid}"]


def test_a_subnet_edit_checks_them(api, lab):
    _router(api, lab, addresses=[_at(lab["iot"], "10.30.0.200")])
    r = api.c.put(f"/api/networks/{lab['iot']['id']}", json={"subnet": "10.30.0.0/25"})
    assert (r.status_code, r.json()["code"]) == (409, "subnet_address_outside")


def test_moving_the_appliance_keeps_them(api, lab):
    other = api.site("Office")
    fw = _router(api, lab, addresses=[_at(lab["iot"], "10.30.0.1")])
    assert len(_put(api, fw, site_id=other["id"])["addresses"]) == 1


def test_converting_to_a_workspace_keeps_them(api, lab):
    _router(api, lab, addresses=[_at(lab["iot"], "10.30.0.1")])
    r = api.c.post("/api/personal/convert-to-tenant", json={"name": "lab"})
    assert r.status_code == 201, r.text
    tenant = api.c.get("/api/tenants").json()[0]["id"]
    rows = api.c.get("/api/appliances", headers={"X-Tenant-ID": tenant}).json()
    assert len(rows[0]["addresses"]) == 1


# ---- the database takes them along (3.14.0 doesn't know the table) ------------

@pytest.mark.parametrize("table, left", [
    ("appliance_port", 1), ("network", 0), ("network_appliance", 0), ("site", 0), ("user", 0)])
def test_a_plain_delete_never_trips_on_them(api, lab, table, left):
    from dependencies import engine

    fw = _router(api, lab, port_count=1)
    _put(api, fw, addresses=[_at(lab["iot"], "10.30.0.1", port_id=fw["ports"][0]["id"])])
    with engine.begin() as con:
        con.execute(text(f'DELETE FROM "{table}"'))
        rows = con.execute(text("SELECT port_id FROM appliance_address")).all()
    assert [r.port_id for r in rows] == [None] * left


# ---- export and import --------------------------------------------------------

@pytest.fixture
def document(api, lab):
    fw = _router(
        api, lab, port_count=1, management_ip="10.20.0.1", management_network_id=lab["lan"]["id"])
    _put(api, fw, addresses=[
        _at(lab["iot"], "10.30.0.1", port_id=fw["ports"][0]["id"]), _at(lab["dmz"], "10.40.0.1")])
    _router(api, lab, name="sw-1", kind="switch", port_count=1)
    return api.c.get("/api/export").json()


def _import(api, doc, status=200):
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == status, r.text
    return r.json()


def _of(doc, name="fw-1") -> dict:
    return next(a for a in doc["appliances"] if a["name"] == name)


def test_round_trip(api, document):
    assert [x["ip"] for x in _of(document)["addresses"]] == ["10.30.0.1", "10.40.0.1"]
    assert _import(api, document)["warnings"] == []
    again = api.c.get("/api/export").json()
    assert again["appliances"] == document["appliances"]


def test_a_document_without_them_imports_as_before(api, document):
    for a in document["appliances"]:
        del a["addresses"]
    assert _import(api, document)["warnings"] == []
    assert all(a["addresses"] == [] for a in api.c.get("/api/appliances").json())


def test_the_import_keeps_one_outside_its_network(api, document):
    _of(document)["addresses"][0]["ip"] = "10.99.0.1"
    assert len(_import(api, document)["warnings"]) == 1
    fw = next(a for a in api.c.get("/api/appliances").json() if a["name"] == "fw-1")
    assert "10.99.0.1" in {x["ip"] for x in fw["addresses"]}
    # It never blocks a later save of the form, which sends the set whole.
    _put(api, fw, addresses=fw["addresses"])


@pytest.mark.parametrize("case, code", [
    ("own twice", "import_duplicate_ip_management"),
    ("equal to its management one", "import_duplicate_ip_management"),
    ("a host has it", "import_duplicate_ip_management"),
    ("unknown network", "import_network_ref_not_found"),
    ("another appliance's port", "import_port_ref_not_found"),
    ("unmanaged", "import_row_invalid"),
    ("not an address", "import_row_invalid"),
])
def test_the_import_refuses_what_the_api_does(api, lab, document, case, code):
    doc = copy.deepcopy(document)
    fw = _of(doc)
    first = fw["addresses"][0]
    if case == "own twice":
        fw["addresses"].append(dict(first))
    elif case == "equal to its management one":
        fw["addresses"].append({"network_ref": fw["management_network_ref"], "ip": fw["management_ip"]})
    elif case == "a host has it":
        doc["hosts"].append({"_ref": "h_9", "hostname": "srv-9", "kind": "physical"})
        doc["interfaces"].append({
            "_ref": "if_9", "host_ref": "h_9", "name": "eth0", "network_ref": first["network_ref"], "ip": first["ip"]})
    elif case == "unknown network":
        first["network_ref"] = "n_99"
    elif case == "another appliance's port":
        other = _of(doc, "sw-1")["_ref"]
        first["port_ref"] = next(p["_ref"] for p in doc["appliance_ports"] if p["appliance_ref"] == other)
    elif case == "unmanaged":
        fw.update(managed=False, management_ip=None, management_network_ref=None)
    elif case == "not an address":
        first["ip"] = "nonsense"
    assert _import(api, doc, status=422)["code"] == code


def test_an_imported_owner_consumes_the_reservation(api, document):
    network = _of(document)["addresses"][0]["network_ref"]
    document["ip_reservations"].append({"network_ref": network, "ip": "10.30.0.1", "note": "router"})
    _import(api, document)
    assert api.c.get("/api/export").json()["ip_reservations"] == []


def test_a_mesh_in_the_document_takes_none(api, lab, document):
    api._post("/api/overlays", {"name": "mesh", "provider": "generic", "topology": "mesh", "subnet": "100.64.0.0/24"})
    doc = api.c.get("/api/export").json()
    mesh = next(n["_ref"] for n in doc["networks"] if n["kind"] == "mesh")
    _of(doc)["addresses"].append({"network_ref": mesh, "ip": "100.64.0.1", "port_ref": None})
    assert _import(api, doc, status=422)["code"] == "import_row_invalid"


# ---- one order of holds ----------------------------------------------------

def _holds(api, method, url, **kw):
    """The tables a request holds rows of, in order, each once, and its
    answer: on SQLite a hold is an UPDATE that matches nothing (`lock_row`)."""
    from dependencies import engine

    seen = []

    def hook(conn, cur, statement, *a):
        if m := re.match(r'UPDATE "?(\w+)"? SET id=', statement):
            seen.append(m.group(1))

    event.listen(engine, "before_cursor_execute", hook)
    try:
        r = api.c.request(method, url, **kw)
    finally:
        event.remove(engine, "before_cursor_execute", hook)
    assert r.is_success, r.text
    return list(dict.fromkeys(seen)), r.json()


def test_the_site_then_the_networks_then_the_appliances(api, lab):
    """Two requests that hold the same rows in two orders wait for each other
    on PostgreSQL, and one of them is refused."""
    other = api.site("site-b")
    iot = [_at(lab["iot"], "10.30.0.1")]
    held, fw = _holds(api, "POST", "/api/appliances", json={
        "kind": "router", "name": "fw-1", "site_id": lab["site"]["id"], "port_count": 2, "addresses": iot,
    })
    assert held == ["site", "network"]
    url = f"/api/appliances/{fw['id']}"
    for method, path, body, order in (
        ("PUT", url, {"addresses": iot}, ["network", "network_appliance"]),
        ("PUT", url, {"site_id": other["id"], "addresses": iot}, ["site", "network", "network_appliance"]),
        ("PUT", f"{url}/panel", {"panel_layout": None}, ["network_appliance"]),
        ("DELETE", f"{url}/ports/{fw['ports'][0]['id']}", None, ["network_appliance"]),
        ("DELETE", f"/api/networks/{lab['iot']['id']}", None, ["network", "network_appliance"]),
        ("DELETE", f"/api/sites/{lab['site']['id']}", None, ["site", "network", "network_appliance"]),
    ):
        assert _holds(api, method, path, json=body)[0] == order, (method, path)


def test_a_topology_of_everything_names_no_network(api, lab):
    """Its `meta` repeats the filters of the request, whatever is drawn."""
    _router(api, lab, addresses=[_at(lab["lan"], "10.20.0.1"), _at(lab["iot"], "10.30.0.1")])
    assert api.c.get("/api/topology").json()["meta"] == {"scope": "all", "site_id": None, "network_id": None}
