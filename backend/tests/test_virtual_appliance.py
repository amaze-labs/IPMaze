"""A router or a switch that runs as a VM (#584): a network appliance with no
front panel, placed on nodes with a VM's rules, its ports virtual NICs on the
bridges of those nodes. The routers of one VIP are a pair."""

from __future__ import annotations

from uuid import uuid4

import pytest

from tests.conftest import Api, login, register

MAC = "AA:BB:CC:00:00:01"


def _refused(r, status, code):
    assert (r.status_code, r.json().get("code")) == (status, code), r.text


@pytest.fixture
def lab(api):
    """Two nodes of one cluster with a bridge each, a third on its own."""
    site = api.site("site-a")
    cluster = api._post("/api/clusters", {"name": "virt-a", "type": "proxmox"})
    a, b = (api.host(n, kind="physical", cluster_id=cluster["id"]) for n in ("node-a", "node-b"))
    alone = api.host("node-c", kind="physical")
    return {
        "site": site, "cluster": cluster, "a": a, "b": b, "alone": alone, "vm": api.host("vm-1", kind="virtual"),
        "br_a": api.interface(a["id"], "vmbr0"), "br_b": api.interface(b["id"], "vmbr0"),
        "br_c": api.interface(alone["id"], "vmbr0"),
    }


def _virtual(api, lab, name="fw-a", kind="router", **kw):
    return api._post("/api/appliances", {
        "site_id": lab["site"]["id"], "name": name, "kind": kind, "virtual": True, **kw})


def _placed(api, lab, name="fw-a", **kw):
    return _virtual(api, lab, name, parent_host_ids=[lab["a"]["id"], lab["b"]["id"]], **kw)


def _port(api, appliance, **body):
    return api._post(f"/api/appliances/{appliance['id']}/ports", body)


def _edit(api, appliance, **body):
    return api.c.put(f"/api/appliances/{appliance['id']}", json=body)


def _edit_port(api, appliance, port, **body):
    return api.c.put(f"/api/appliances/{appliance['id']}/ports/{port['id']}", json=body)


def _ov(api, appliance):
    r = api.c.get("/api/appliances/overview", params={"appliance_id": appliance["id"]})
    assert r.status_code == 200, r.text
    whole = next(a for a in api.c.get("/api/appliances/overview").json() if a["id"] == appliance["id"])
    assert whole == r.json()[0]  # alone or with the others, the same
    return whole


def _bridges(port):
    return {b["interface_id"] for b in port["bridges"]}


# ---------------------------------------------------------------------
#  Where it runs
# ---------------------------------------------------------------------

def test_created_with_its_placement(api, lab):
    fw = _placed(api, lab, parent_host_id=lab["b"]["id"])
    assert fw["virtual"] is True and fw["parent_host_id"] == lab["b"]["id"]
    assert fw["parent_host_ids"] == [lab["a"]["id"], lab["b"]["id"]]
    assert api.c.get(f"/api/appliances/{fw['id']}").json() == fw
    row = _ov(api, fw)
    assert row["parents"] == [
        {"id": lab["a"]["id"], "hostname": "node-a"}, {"id": lab["b"]["id"], "hostname": "node-b"}]
    assert row["cluster"] == {"id": lab["cluster"]["id"], "name": "virt-a"}
    # the node says who may run on it, and who does
    hosts = {h["hostname"]: h for h in api.c.get("/api/hosts/overview").json()}
    assert hosts["node-a"]["appliances"] == [{"id": fw["id"], "name": "fw-a", "kind": "router", "current": False}]
    assert hosts["node-b"]["appliances"] == [{"id": fw["id"], "name": "fw-a", "kind": "router", "current": True}]
    assert hosts["node-c"]["appliances"] == []


def test_the_current_node_is_never_guessed(api, lab):
    fw = _placed(api, lab)
    assert (fw["parent_host_id"], len(fw["parent_host_ids"])) == (None, 2)
    # naming only the current one places it there
    r = _edit(api, _virtual(api, lab, "fw-b"), parent_host_id=lab["a"]["id"])
    assert r.status_code == 200, r.text
    assert (r.json()["parent_host_ids"], r.json()["parent_host_id"]) == ([lab["a"]["id"]], lab["a"]["id"])


def test_what_the_placement_refuses(api, lab):
    base = {"site_id": lab["site"]["id"], "name": "fw-x", "kind": "router"}

    def create(**body):
        return api.c.post("/api/appliances", json={**base, **body})

    a, b, alone, vm = (lab[k]["id"] for k in ("a", "b", "alone", "vm"))
    r = create(parent_host_ids=[a])
    assert r.status_code == 422 and "appliance_not_virtual" in r.text, r.text
    for status, code, body in (
        (404, "parent_host_ref_not_found", {"virtual": True, "parent_host_ids": [str(uuid4())]}),
        (404, "parent_host_ref_not_found", {"virtual": True, "parent_host_id": str(uuid4())}),
        (422, "parent_not_physical", {"virtual": True, "parent_host_ids": [vm]}),
        (422, "placement_mixed_clusters", {"virtual": True, "parent_host_ids": [a, alone]}),
        (422, "primary_parent_not_eligible", {"virtual": True, "parent_host_ids": [a], "parent_host_id": b}),
    ):
        _refused(create(**body), status, code)
    r = create(kind="ap", virtual=True)
    assert r.status_code == 422 and "appliance_virtual_ap" in r.text, r.text
    assert api.c.get("/api/appliances").json() == []


def test_an_unknown_current_node_changes_nothing(api, lab):
    fw = _placed(api, lab)
    _refused(_edit(api, fw, parent_host_id=str(uuid4())), 404, "parent_host_ref_not_found")
    assert api.c.get(f"/api/appliances/{fw['id']}").json() == fw


def test_another_accounts_nodes_and_bridges_are_not_found(api, lab, make_client):
    other = make_client()
    register(other, "mallory")
    login(other, "mallory")
    theirs = Api(other)
    node = theirs.host("their-node", kind="physical")
    bridge = theirs.interface(node["id"], "vmbr9")
    fw = _placed(api, lab)
    r = _edit(api, fw, parent_host_ids=[node["id"]])
    assert r.status_code == 404 and "their-node" not in r.text, r.text
    r = api.c.post(f"/api/appliances/{fw['id']}/ports", json={"bridge_interface_ids": [bridge["id"]]})
    assert r.status_code == 404 and "vmbr9" not in r.text, r.text


def test_what_happens_to_its_nodes(api, lab):
    """Everything that looks at a VM's placement looks at this one."""
    a, b = lab["a"]["id"], lab["b"]["id"]
    fw = _placed(api, lab, parent_host_id=a)
    port = _port(api, fw, bridge_interface_ids=[lab["br_a"]["id"], lab["br_b"]["id"]])
    # a node can't become a VM under it
    assert api.c.put(f"/api/hosts/{a}", json={"kind": "virtual"}).status_code == 409
    # a node leaves the cluster: the placement stays coherent, as for a VM
    vm = api.host("vm-2", kind="virtual", parent_host_ids=[a, b], parent_host_id=a)
    assert api.c.put(f"/api/hosts/{b}", json={"cluster_id": None}).status_code == 200
    row, twin = _ov(api, fw), api.c.get(f"/api/hosts/{vm['id']}").json()
    assert (row["parent_host_ids"], row["parent_host_id"]) == (twin["parent_host_ids"], twin["parent_host_id"])
    kept = {lab["br_a"]["id"] if n == a else lab["br_b"]["id"] for n in row["parent_host_ids"]}
    assert _bridges(row["ports"][0]) == kept and len(kept) == 1
    # a node deleted: gone from the placement, its bridge from the port
    for node in list(row["parent_host_ids"]):
        assert api.c.delete(f"/api/hosts/{node}").status_code == 200
    row = _ov(api, fw)
    assert (row["parent_host_ids"], row["parent_host_id"], row["ports"][0]["bridges"]) == ([], None, [])
    assert row["ports"][0]["id"] == port["id"]


# ---------------------------------------------------------------------
#  Its ports
# ---------------------------------------------------------------------

def test_a_port_is_a_virtual_nic(api, lab):
    fw = _placed(api, lab)
    one = _port(api, fw, label="wan", role="wan", mac="aa-bb-cc-00-00-01", bridge_interface_ids=[lab["br_a"]["id"]])
    two = _port(api, fw, label="lan")
    assert (one["number"], two["number"]) == (1, 2)
    assert (one["mac"], two["mac"]) == (MAC, None)
    assert one["bridges"] == [{
        "interface_id": lab["br_a"]["id"], "label": "vmbr0", "host_id": lab["a"]["id"], "hostname": "node-a"}]
    # the next free place, not the count
    assert api.c.delete(f"/api/appliances/{fw['id']}/ports/{one['id']}").status_code == 200
    three = _port(api, fw)
    assert three["number"] not in (two["number"],)
    # the set is replaced, omitted or null keeps it, [] empties it
    both = [lab["br_a"]["id"], lab["br_b"]["id"]]
    assert _bridges(_edit_port(api, fw, two, bridge_interface_ids=both).json()) == set(both)
    assert _bridges(_edit_port(api, fw, two, label="lan0").json()) == set(both)
    assert _bridges(_edit_port(api, fw, two, bridge_interface_ids=None).json()) == set(both)
    assert _bridges(_edit_port(api, fw, two, bridge_interface_ids=both[:1]).json()) == set(both[:1])
    listed = {p["id"]: p for p in api.c.get(f"/api/appliances/{fw['id']}/ports").json()}
    assert _bridges(listed[two["id"]]) == _bridges(next(p for p in _ov(api, fw)["ports"] if p["id"] == two["id"]))
    assert _edit_port(api, fw, two, bridge_interface_ids=[]).json()["bridges"] == []


def test_a_bridge_is_of_a_node_it_may_run_on(api, lab):
    fw = _virtual(api, lab, parent_host_ids=[lab["a"]["id"]])
    port = _port(api, fw, bridge_interface_ids=[lab["br_a"]["id"]])
    r = _edit_port(api, fw, port, bridge_interface_ids=[lab["br_c"]["id"]])
    assert r.json().get("code") == "bridge_not_on_parent", r.text
    # moved to another node: the bridge of the one it left is dropped
    assert _edit(api, fw, parent_host_ids=[lab["b"]["id"]]).status_code == 200
    assert _ov(api, fw)["ports"][0]["bridges"] == []


def test_a_bridge_deleted_or_moved_leaves_the_port(api, lab):
    fw = _placed(api, lab)
    _port(api, fw, bridge_interface_ids=[lab["br_a"]["id"], lab["br_b"]["id"]])
    assert api.c.delete(f"/api/interfaces/{lab['br_a']['id']}").status_code == 200
    assert api.c.put(f"/api/interfaces/{lab['br_b']['id']}", json={"host_id": lab["alone"]["id"]}).status_code == 200
    assert _ov(api, fw)["ports"][0]["bridges"] == []
    doc = api.c.get("/api/export").json()
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200 and r.json()["warnings"] == [], r.text


def test_no_cable_no_bond_no_panel_no_poe(api, lab):
    fw, sw = _placed(api, lab), api.appliance(lab["site"]["id"], "sw-core", ports=4)
    ports = [_port(api, fw) for _ in range(2)]
    far = api.c.get(f"/api/appliances/{sw['id']}/ports").json()
    link = f"/api/appliances/{fw['id']}/ports/{ports[0]['id']}/link"
    _refused(api.c.post(link, json={"peer_port_id": far[0]["id"]}), 409, "port_virtual")
    _refused(api.c.post(link, json={"peer_interface_id": lab["br_a"]["id"]}), 409, "port_virtual")
    # from the other end too
    r = api.c.post(f"/api/appliances/{sw['id']}/ports/{far[0]['id']}/link", json={"peer_port_id": ports[0]["id"]})
    _refused(r, 409, "port_virtual")
    r = api.c.post("/api/bonds", json={
        "name": "lag1", "mode": "lacp", "appliance_id": fw["id"], "member_ids": [p["id"] for p in ports]})
    _refused(r, 409, "port_virtual")
    for body in ({"speed": "1G"}, {"media": "RJ45"}, {"poe": True}, {"poe_needed": "at"},
                 {"untagged_vlan": 10}, {"tagged_vlans": "20,30"}, {"disabled": True}):
        _refused(_edit_port(api, fw, ports[0], **body), 409, "port_virtual")
        _refused(api.c.post(f"/api/appliances/{fw['id']}/ports", json=body), 409, "port_virtual")
    poe = {"port_ids": [ports[0]["id"]], "poe": True}
    _refused(api.c.put(f"/api/appliances/{fw['id']}/ports-poe", json=poe), 409, "appliance_virtual")
    vlans = {"port_ids": [ports[0]["id"]], "untagged_vlan": 10}
    _refused(api.c.put(f"/api/appliances/{fw['id']}/ports-vlans", json=vlans), 409, "appliance_virtual")
    off = {"port_ids": [ports[0]["id"]], "disabled": True}
    _refused(api.c.put(f"/api/appliances/{fw['id']}/ports-disabled", json=off), 409, "appliance_virtual")
    # saying none is fine
    assert _edit_port(api, fw, ports[0], untagged_vlan=None, tagged_vlans=None, disabled=False).status_code == 200
    layout = {"blocks": [{"first": 1, "last": 2}]}
    _refused(_edit(api, fw, panel_layout=layout), 409, "appliance_virtual")


def test_what_only_a_virtual_one_has(api, lab):
    sw = api.appliance(lab["site"]["id"], "sw-core", ports=1)
    [port] = api.c.get(f"/api/appliances/{sw['id']}/ports").json()
    assert (port["mac"], port["bridges"]) == (None, [])
    for body in ({"mac": MAC}, {"bridge_interface_ids": [lab["br_a"]["id"]]}):
        _refused(_edit_port(api, sw, port, **body), 422, "appliance_not_virtual")
        r = api.c.post(f"/api/appliances/{sw['id']}/ports", json={"number": 9, **body})
        _refused(r, 422, "appliance_not_virtual")
    _refused(api.c.post(f"/api/appliances/{sw['id']}/ports", json={}), 422, "port_number_required")


# ---------------------------------------------------------------------
#  Changing it later
# ---------------------------------------------------------------------

def test_becoming_virtual_clears_the_front_panel(api, lab):
    gw = api.appliance(lab["site"]["id"], "gw-a", kind="router", ports=None)
    port = _port(api, gw, number=1, label="lan", speed="1G", media="RJ45", poe=True, poe_standard="at")
    powered = _port(api, gw, number=3, media="RJ45", poe_needed="at", untagged_vlan=10, tagged_vlans="20,30")
    cabled = _port(api, gw, number=2)
    link = api._post(f"/api/appliances/{gw['id']}/ports/{cabled['id']}/link", {"peer_interface_id": lab["br_a"]["id"]})
    assert link
    place = {"virtual": True, "parent_host_ids": [lab["a"]["id"]]}
    r = _edit(api, gw, **place)
    _refused(r, 409, "appliance_cabled")
    assert _ov(api, gw)["virtual"] is False
    assert api.c.delete(f"/api/appliances/{gw['id']}/ports/{cabled['id']}/link").status_code == 200
    assert _edit(api, gw, **place).status_code == 200
    row = _ov(api, gw)
    one = next(p for p in row["ports"] if p["id"] == port["id"])
    assert (row["virtual"], row["panel_layout"], len(row["ports"])) == (True, None, 3)
    assert (one["label"], one["speed"], one["media"], one["poe"], one["poe_standard"]) == ("lan", None, None, False, None)
    was_powered = next(p for p in row["ports"] if p["id"] == powered["id"])
    assert [was_powered[k] for k in ("poe_needed", "untagged_vlan", "tagged_vlans")] == [None] * 3


def test_a_bond_keeps_it_physical(api, lab):
    sw = api.appliance(lab["site"]["id"], "sw-core", ports=2)
    ports = api.c.get(f"/api/appliances/{sw['id']}/ports").json()
    api.bond(name="lag1", mode="lacp", appliance_id=sw["id"], member_ids=[p["id"] for p in ports])
    _refused(_edit(api, sw, virtual=True), 409, "appliance_cabled")


def test_becoming_physical_drops_the_placement(api, lab):
    fw = _placed(api, lab, parent_host_id=lab["a"]["id"])
    _port(api, fw, label="wan", mac=MAC, bridge_interface_ids=[lab["br_a"]["id"]])
    assert _edit(api, fw, virtual=False).status_code == 200
    row = _ov(api, fw)
    assert (row["virtual"], row["parent_host_ids"], row["parent_host_id"], row["cluster"]) == (False, [], None, None)
    [port] = row["ports"]
    assert (port["label"], port["mac"], port["bridges"]) == ("wan", None, [])


def test_a_save_that_names_nothing_of_it_changes_nothing(api, lab):
    fw = _placed(api, lab, parent_host_id=lab["a"]["id"])
    r = _edit(api, fw, description="edge")
    assert r.status_code == 200
    assert {k: r.json()[k] for k in ("virtual", "parent_host_ids", "parent_host_id")} == {
        k: fw[k] for k in ("virtual", "parent_host_ids", "parent_host_id")}


# ---------------------------------------------------------------------
#  Everything else is an appliance's
# ---------------------------------------------------------------------

def test_it_has_a_line_and_the_gateway(api, lab):
    net = api.network(lab["site"]["id"])
    fw = _placed(
        api, lab, management_network_id=net["id"], management_ip="10.0.0.1", management_record_as_gateway=True)
    assert api.c.get(f"/api/networks/{net['id']}").json()["gateway"] == "10.0.0.1"
    port = _port(api, fw, role="wan")
    url = f"/api/appliances/{fw['id']}/ports/{port['id']}/uplink"
    assert api.c.put(url, json={"kind": "fiber", "public_addresses": ["198.51.100.25"]}).status_code == 200
    [line] = api.c.get("/api/sites/overview").json()[0]["uplinks"]
    assert (line["appliance_name"], line["shared_with"]) == ("fw-a", [])


@pytest.mark.parametrize("second", ["virtual", "physical"])
def test_a_pair_behind_a_vip(api, lab, second):
    net = api.network(lab["site"]["id"], gateway="10.0.0.1")
    one = _placed(api, lab, management_network_id=net["id"], management_ip="10.0.0.2")
    # with its address among the further ones
    two = api._post("/api/appliances", {
        "site_id": lab["site"]["id"], "name": "fw-b", "kind": "router", "virtual": second == "virtual",
        "addresses": [{"network_id": net["id"], "ip": "10.0.0.3"}]})
    elsewhere = _virtual(api, lab, "fw-c")
    api._post("/api/appliances", {  # a switch is no router
        "site_id": lab["site"]["id"], "name": "sw-core", "kind": "switch", "management_network_id": net["id"],
        "management_ip": "10.0.0.4"})
    port = _port(api, one, role="wan")
    url = f"/api/appliances/{one['id']}/ports/{port['id']}/uplink"
    assert api.c.put(url, json={"kind": "fiber"}).status_code == 200

    def pair(appliance):
        return [p["name"] for p in _ov(api, appliance)["pair"]]

    def shared():
        return api.c.get("/api/sites/overview").json()[0]["uplinks"][0]["shared_with"]

    assert (pair(one), pair(two), shared()) == ([], [], [])
    vip = api._post("/api/vips", {
        "hostname": "fw-vip", "network_id": net["id"], "ip": "10.0.0.1", "appliance_ids": [one["id"], two["id"]]})
    assert (pair(one), pair(two), pair(elsewhere)) == (["fw-b"], ["fw-a"], [])
    assert shared() == [{"appliance_id": two["id"], "name": "fw-b"}]
    assert api.c.put(f"/api/vips/{vip['id']}", json={"appliance_ids": []}).status_code == 200
    assert (pair(one), shared()) == ([], [])


def test_the_convert_and_the_delete_of_a_workspace_take_it(api, lab):
    fw = _placed(api, lab, parent_host_id=lab["a"]["id"])
    _port(api, fw, bridge_interface_ids=[lab["br_a"]["id"]])
    before = _ov(api, fw)
    r = api.c.post("/api/personal/convert-to-tenant", json={"name": "lab-team"})
    assert r.status_code in (200, 201), r.text
    tenant = r.json().get("id") or r.json()["tenant"]["id"]
    rows = api.c.get("/api/appliances/overview", headers={"X-Tenant-ID": tenant}).json()
    after = next(x for x in rows if x["id"] == fw["id"])
    assert (after["parents"], after["ports"][0]["bridges"]) == (before["parents"], before["ports"][0]["bridges"])


# ---------------------------------------------------------------------
#  Export and import
# ---------------------------------------------------------------------

@pytest.fixture
def doc(api, lab):
    fw = _placed(api, lab, parent_host_id=lab["b"]["id"])
    _port(api, fw, label="wan", mac=MAC, role="wan", bridge_interface_ids=[lab["br_a"]["id"], lab["br_b"]["id"]])
    _port(api, fw, label="lan")
    api.appliance(lab["site"]["id"], "sw-core", ports=2)
    return api.c.get("/api/export").json()


def _of(doc, name):
    return next(a for a in doc["appliances"] if a["name"] == name)


def _ports_of(doc, name):
    return [p for p in doc["appliance_ports"] if p["appliance_ref"] == _of(doc, name)["_ref"]]


def test_round_trip(api, doc):
    hosts = {h["_ref"]: h["hostname"] for h in doc["hosts"]}
    a = _of(doc, "fw-a")
    assert (a["virtual"], [hosts[r] for r in a["parent_refs"]], hosts[a["parent_ref"]]) == (
        True, ["node-a", "node-b"], "node-b")
    assert (_of(doc, "sw-core")["virtual"], _of(doc, "sw-core")["parent_refs"]) == (False, [])
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200 and r.json()["warnings"] == [], r.text
    again = api.c.get("/api/export").json()
    assert (again["appliances"], again["appliance_ports"]) == (doc["appliances"], doc["appliance_ports"])
    row = next(x for x in api.c.get("/api/appliances/overview").json() if x["name"] == "fw-a")
    wan = next(p for p in row["ports"] if p["label"] == "wan")
    assert (wan["mac"], [b["hostname"] for b in wan["bridges"]]) == (MAC, ["node-a", "node-b"])


def test_an_imported_mac_is_written_one_way(api, doc):
    _ports_of(doc, "fw-a")[0]["mac"] = MAC.lower().replace(":", "-")
    assert api.c.post("/api/import", json=doc).status_code == 200
    assert _ports_of(api.c.get("/api/export").json(), "fw-a")[0]["mac"] == MAC


def test_a_document_from_before_has_physical_ones(api, doc):
    for a in doc["appliances"]:
        for k in ("virtual", "parent_refs", "parent_ref"):
            del a[k]
    for p in doc["appliance_ports"]:
        for k in ("mac", "bridge_refs"):
            del p[k]
    assert api.c.post("/api/import", json=doc).status_code == 200
    assert not any(a["virtual"] for a in api.c.get("/api/appliances").json())


def test_what_the_import_refuses(api, doc):
    vm = next(h["_ref"] for h in doc["hosts"] if h["hostname"] == "vm-1")
    alone = next(h["_ref"] for h in doc["hosts"] if h["hostname"] == "node-c")

    def load(change):
        import copy

        d = copy.deepcopy(doc)
        change(d)
        return api.c.post("/api/import", json=d)

    def bond(d):
        d["bonds"].append({
            "_ref": "b_x", "name": "lag1", "mode": "lacp", "appliance_ref": _of(d, "fw-a")["_ref"],
            "member_refs": [p["_ref"] for p in _ports_of(d, "fw-a")]})

    for code, change in (
        ("import_row_invalid", lambda d: (
            _of(d, "fw-a").update(kind="ap"), _ports_of(d, "fw-a")[0].update(role="access"))),
        ("import_row_invalid", lambda d: _of(d, "sw-core").update(parent_refs=[alone])),
        ("import_host_ref_not_found", lambda d: _of(d, "fw-a").update(parent_refs=["h_nope"], parent_ref=None)),
        ("import_parent_not_physical", lambda d: _of(d, "fw-a").update(parent_refs=[vm], parent_ref=None)),
        ("import_primary_parent_not_eligible", lambda d: _of(d, "fw-a").update(parent_ref=alone)),
        ("import_row_invalid", lambda d: _of(d, "sw-core").update(panel_layout={"blocks": []})),
        ("import_row_invalid", lambda d: _of(d, "fw-a").update(panel_layout={"blocks": [{"first": 1, "last": 2}]})),
        ("import_row_invalid", lambda d: _ports_of(d, "fw-a")[0].update(media="RJ45")),
        ("import_row_invalid", lambda d: _ports_of(d, "fw-a")[0].update(poe_needed="at")),
        ("import_row_invalid", lambda d: _ports_of(d, "fw-a")[0].update(tagged_vlans="20")),
        ("import_row_invalid", lambda d: _ports_of(d, "sw-core")[0].update(mac=MAC)),
        ("import_row_invalid", lambda d: _ports_of(d, "fw-a")[0].update(mac="not-a-mac")),
        ("import_interface_ref_not_found", lambda d: _ports_of(d, "fw-a")[0].update(bridge_refs=["i_nope"])),
        ("import_row_invalid", lambda d: d["appliance_links"].append(
            {"port_ref": _ports_of(d, "sw-core")[0]["_ref"], "peer_port_ref": _ports_of(d, "fw-a")[0]["_ref"]})),
        ("import_row_invalid", bond),
    ):
        r = load(change)
        assert (r.status_code, r.json().get("code")) == (422, code), r.text


def test_a_link_that_means_nothing_is_dropped(api, doc):
    alone = next(h["_ref"] for h in doc["hosts"] if h["hostname"] == "node-c")
    _of(doc, "fw-a")["parent_refs"].append(alone)
    r = api.c.post("/api/import", json=doc)
    # the nodes span two clusters, and with them go the bridges
    assert r.status_code == 200 and len(r.json()["warnings"]) == 3, r.text
    row = next(x for x in api.c.get("/api/appliances/overview").json() if x["name"] == "fw-a")
    assert (row["virtual"], row["parents"], row["parent_host_id"]) == (True, [], None)
    assert all(p["bridges"] == [] for p in row["ports"])


# ---------------------------------------------------------------------
#  An access point with only its uplink (#642)
# ---------------------------------------------------------------------

EMPTY = {"panel_layout": {"blocks": []}}


def _panel(api, appliance, body=EMPTY):
    return api.c.put(f"/api/appliances/{appliance['id']}/panel", json=body)


def test_an_access_points_panel_can_be_empty(api):
    site = api.site()
    ap = api.appliance(site["id"], "ap-hall", kind="ap", ports=None)
    assert _panel(api, ap).status_code == 200
    [uplink] = _ov(api, ap)["ports"]
    assert uplink["number"] == 0
    # the ports left out are deleted, its uplink never
    r = _panel(api, ap, {"panel_layout": {"blocks": [{"first": 1, "last": 2}]}, "port_defaults": {}})
    assert r.status_code == 200, r.text
    assert [p["number"] for p in _ov(api, ap)["ports"]] == [0, 1, 2]
    assert _panel(api, ap).status_code == 200
    assert [p["number"] for p in _ov(api, ap)["ports"]] == [0]
    assert _ov(api, ap)["panel_layout"] == {"blocks": []}
    # the edit form sends the stored layout back
    assert _edit(api, ap, description="hall", panel_layout={"blocks": []}).status_code == 200
    r = api.c.post("/api/import", json=api.c.get("/api/export").json())
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("kind", ["router", "switch"])
def test_a_router_or_a_switch_has_ports(api, kind):
    site = api.site()
    sw = api.appliance(site["id"], "sw-core", kind=kind, ports=2)
    _refused(_panel(api, sw), 422, "panel_layout_empty")
    _refused(_edit(api, sw, **EMPTY), 422, "panel_layout_empty")
    r = api.c.post("/api/appliances", json={"site_id": site["id"], "name": "sw-2", "kind": kind, **EMPTY})
    assert r.status_code == 422 and "panel_layout_empty" in r.text, r.text
    assert len(_ov(api, sw)["ports"]) == 2


def test_a_virtual_one_has_no_panel_to_save(api, lab):
    _refused(_panel(api, _virtual(api, lab), {"panel_layout": None}), 409, "appliance_virtual")
