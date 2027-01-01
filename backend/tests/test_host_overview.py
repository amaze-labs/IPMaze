"""Host overview: the site rule shared with the topology, the aggregated
/api/hosts/overview row, and external_source on host reads."""

from types import SimpleNamespace
from uuid import UUID, uuid4

from sqlmodel import Session

from dependencies import engine
from models import Host
from routers._host_site import derive_host_sites


def _iface(host_id, network_id):
    return SimpleNamespace(id=uuid4(), host_id=host_id, network_id=network_id)


def _net(site_id):
    return SimpleNamespace(id=uuid4(), site_id=site_id)


def test_derive_host_sites_single_many_overlay_and_none():
    a, b = uuid4(), uuid4()
    na, nb, nov = _net(a), _net(b), _net(b)
    nets = {n.id: n for n in (na, nb, nov)}
    h1, h2, h3, h4 = uuid4(), uuid4(), uuid4(), uuid4()
    ifaces = [
        _iface(h1, na.id), _iface(h1, na.id),          # one site
        _iface(h2, na.id), _iface(h2, nb.id),          # two sites → ambiguous
        _iface(h3, na.id), _iface(h3, nov.id),         # overlay does not vote
        _iface(h4, None),                              # no network → no vote
    ]
    got = derive_host_sites(ifaces, nets, {nov.id})
    assert got[h1] == a
    assert got[h2] is None
    assert got[h3] == a
    assert got.get(h4) is None
    # #610: with no network, the site its public addresses come in at; an
    # interface that has a network votes with that alone
    h1_nic, h4_nic = ifaces[0], ifaces[-1]
    got = derive_host_sites(ifaces, nets, {nov.id}, {h4_nic.id: {b}, h1_nic.id: {b}})
    assert (got[h4], got[h1]) == (b, a)
    assert derive_host_sites(ifaces, nets, {nov.id}, {h4_nic.id: {a, b}})[h4] is None


def test_host_reads_carry_external_source(api):
    h = api.host("mirrored", external_source="omada", external_id="abc")
    assert h["external_source"] == "omada"
    one = api.c.get(f"/api/hosts/{h['id']}").json()
    assert one["external_source"] == "omada" and one["external_id"] == "abc"
    listed = {r["id"]: r for r in api.c.get("/api/hosts").json()}
    assert listed[h["id"]]["external_source"] == "omada"


# ---------------------------------------------------------------------
# GET /api/hosts/overview
# ---------------------------------------------------------------------

def _ov(api, **params):
    r = api.c.get("/api/hosts/overview", params=params)
    assert r.status_code == 200, r.text
    return {row["hostname"]: row for row in r.json()}


def test_overview_route_is_not_captured_by_host_id(api):
    assert api.c.get("/api/hosts/overview").status_code == 200


def test_overview_joins_interfaces_network_site_cluster_labels(api):
    site = api.site("A")
    net = api.network(site["id"], subnet="10.60.0.0/24", vlan=60, description="Servers")
    cl = api._post("/api/clusters", {"name": "pve"})
    lb = api._post("/api/labels", {"name": "prod"})
    h = api.host("pve-01", kind="physical", cluster_id=cl["id"], label_ids=[lb["id"]])
    api.interface(h["id"], "eth1", network_id=net["id"], ip="10.60.0.20")
    api.interface(h["id"], "eth0", network_id=net["id"], ip="10.60.0.3")
    api.interface(h["id"], "wlan0", network_id=net["id"], addressing="dhcp")
    row = _ov(api)["pve-01"]
    assert row["site_id"] == site["id"]
    assert row["cluster"] == {"id": cl["id"], "name": "pve"}
    assert row["labels"] == [{"id": lb["id"], "name": "prod"}]
    assert [i["name"] for i in row["interfaces"]] == ["eth0", "eth1", "wlan0"]  # by IP, IP-less last
    i0 = row["interfaces"][0]
    assert i0["network"] == {"id": net["id"], "subnet": "10.60.0.0/24", "vlan": 60,
                             "description": "Servers", "site_id": site["id"]}
    assert i0["cabled_to"] is None and i0["bridges"] == []
    assert row["interfaces"][2]["addressing"] == "dhcp" and row["interfaces"][2]["ip"] is None


def test_overview_site_is_null_when_unplaced_or_ambiguous(api):
    a, b = api.site("A"), api.site("B")
    na, nb = api.network(a["id"], subnet="10.61.0.0/24"), api.network(b["id"], subnet="10.62.0.0/24")
    lonely = api.host("lonely")
    two = api.host("two")
    api.interface(two["id"], "e0", network_id=na["id"], ip="10.61.0.2")
    api.interface(two["id"], "e1", network_id=nb["id"], ip="10.62.0.2")
    rows = _ov(api)
    assert rows["lonely"]["site_id"] is None and rows["lonely"]["interfaces"] == []
    assert rows["two"]["site_id"] is None


def test_overview_site_overlay_does_not_vote_dhcp_does(api):
    a, b = api.site("A"), api.site("B")
    lan = api.network(a["id"], subnet="10.66.0.0/24")
    r = api.c.post("/api/overlays", json={"name": "mesh", "provider": "p", "subnet": "100.64.0.0/16"})
    assert r.status_code == 201, r.text
    ovnet = {"id": r.json()["network_id"]}
    h = api.host("roamer")
    api.interface(h["id"], "eth0", network_id=lan["id"], addressing="dhcp")
    api.interface(h["id"], "wt0", network_id=ovnet["id"], ip="100.64.0.9")
    assert _ov(api)["roamer"]["site_id"] == a["id"]


def test_overview_placement_guests_and_derived_cluster(api):
    site = api.site()
    net = api.network(site["id"], subnet="10.63.0.0/24")
    pve = api._post("/api/clusters", {"name": "pve"})
    k8s = api._post("/api/clusters", {"name": "k8s"})
    n1 = api.host("n1", kind="physical", cluster_id=pve["id"])
    n2 = api.host("n2", kind="physical", cluster_id=pve["id"])
    vm = api.host("vm", kind="virtual", cluster_id=k8s["id"],
                  parent_host_ids=[n1["id"], n2["id"]], parent_host_id=None)
    rows = _ov(api)
    assert sorted(rows["vm"]["parent_host_ids"]) == sorted([n1["id"], n2["id"]])
    assert rows["vm"]["parent_host_id"] is None
    assert rows["vm"]["derived_cluster"] == {"id": pve["id"], "name": "pve"}
    assert rows["vm"]["cluster"]["name"] == "k8s"
    assert rows["n1"]["guest_ids"] == [vm["id"]] and rows["n2"]["guest_ids"] == [vm["id"]]
    assert rows["n1"]["derived_cluster"] is None


def test_overview_guest_ids_sorted_by_hostname_even_when_filtered(api):
    n1 = api.host("n1", kind="physical")
    zz = api.host("zz-vm", kind="virtual", parent_host_ids=[n1["id"]], parent_host_id=n1["id"])
    aa = api.host("aa-vm", kind="virtual", parent_host_ids=[n1["id"]], parent_host_id=n1["id"])
    rows = _ov(api, host_id=n1["id"])
    assert list(rows) == ["n1"]
    assert rows["n1"]["guest_ids"] == [aa["id"], zz["id"]]


def test_overview_cabling_to_appliance_port_and_host(api):
    site = api.site()
    net = api.network(site["id"], subnet="10.64.0.0/24")
    sw = api.appliance(site["id"], name="sw-core", ports=4)
    port = sw["ports"][0]
    h1, h2 = api.host("a"), api.host("b")
    e1 = api.interface(h1["id"], "eth0", network_id=net["id"], ip="10.64.0.2")
    e2 = api.interface(h1["id"], "eth1")
    e3 = api.interface(h2["id"], "eth0")
    api._post(f"/api/appliances/{sw['id']}/ports/{port['id']}/link", {"peer_interface_id": e1["id"]})
    api._post(f"/api/interfaces/{e2['id']}/link", {"peer_interface_id": e3["id"]})
    rows = _ov(api)
    by = {i["name"]: i for i in rows["a"]["interfaces"]}
    c = by["eth0"]["cabled_to"]
    assert c["kind"] == "appliance" and c["appliance_name"] == "sw-core"
    assert c["port_number"] == port["number"] and c["appliance_id"] == sw["id"]
    assert c["appliance_kind"] == "switch"
    assert c["port_label"] == port["label"] and c["port_role"] == port["role"]
    assert c["hostname"] is None
    h = by["eth1"]["cabled_to"]
    assert h["kind"] == "host" and h["hostname"] == "b" and h["interface"] == "eth0"
    assert h["host_id"] == h2["id"] and h["interface_id"] == e3["id"]
    assert h["appliance_id"] is None
    assert set(c) == set(h) == {"kind", "appliance_id", "appliance_name", "appliance_kind",
                                "port_number", "port_label", "port_role",
                                "port_printed_number", "port_number_prefix", "port_media", "port_unnumbered_index",
                                "port_poe", "port_poe_standard", "media", "speed",
                                "host_id", "hostname", "interface_id", "interface"}
    assert {i["name"]: i for i in rows["b"]["interfaces"]}["eth0"]["cabled_to"]["hostname"] == "a"


def test_overview_cabled_peer_outside_the_host_id_filter(api):
    h1, h2 = api.host("a"), api.host("b")
    e1 = api.interface(h1["id"], "eth0")
    e2 = api.interface(h2["id"], "eth0")
    api._post(f"/api/interfaces/{e1['id']}/link", {"peer_interface_id": e2["id"]})
    for me, peer in (("a", "b"), ("b", "a")):
        hid = h1["id"] if me == "a" else h2["id"]
        row = _ov(api, host_id=hid)[me]
        assert row["interfaces"][0]["cabled_to"]["hostname"] == peer


def test_overview_bonds_ordered_members(api):
    site = api.site()
    h = api.host("bonded")
    m1 = api.interface(h["id"], "eno2")
    m2 = api.interface(h["id"], "eno1")
    b = api.bond(host_id=h["id"], name="bond0", mode="active-backup", member_ids=[m2["id"], m1["id"]])
    row = _ov(api)["bonded"]
    assert row["bonds"] == [{"id": b["id"], "name": "bond0", "mode": "active-backup",
                             "member_ids": [m2["id"], m1["id"]], "interface_id": b["interface_id"]}]
    names = {i["name"]: i for i in row["interfaces"]}
    assert names["eno1"]["bond_id"] == b["id"]
    assert names["bond0"]["represents_bond_id"] == b["id"]


def test_overview_orders_several_labels_and_bonds_by_name(api):
    # Attached / created in reverse order: the row sorts both by name.
    zeta = api._post("/api/labels", {"name": "zeta"})
    alpha = api._post("/api/labels", {"name": "alpha"})
    h = api.host("multi", label_ids=[zeta["id"], alpha["id"]])
    m1 = api.interface(h["id"], "eno1")
    m2 = api.interface(h["id"], "eno2")
    b1 = api.bond(host_id=h["id"], name="bond1", mode="active-backup", member_ids=[m2["id"]])
    b0 = api.bond(host_id=h["id"], name="bond0", mode="active-backup", member_ids=[m1["id"]])
    row = _ov(api)["multi"]
    assert row["labels"] == [{"id": alpha["id"], "name": "alpha"}, {"id": zeta["id"], "name": "zeta"}]
    assert [(b["id"], b["name"], b["member_ids"]) for b in row["bonds"]] == [
        (b0["id"], "bond0", [m1["id"]]),
        (b1["id"], "bond1", [m2["id"]]),
    ]


def test_overview_vm_bridges(api):
    n1 = api.host("n1", kind="physical")
    vmbr = api.interface(n1["id"], "vmbr0")
    vm = api.host("vm", kind="virtual", parent_host_ids=[n1["id"]], parent_host_id=n1["id"])
    net0 = api.interface(vm["id"], "net0")
    api._post(f"/api/interfaces/{net0['id']}/bridge", {"bridge_interface_id": vmbr["id"]})
    rows = _ov(api, host_id=vm["id"])
    assert rows["vm"]["interfaces"][0]["bridges"] == [
        {"bridge_interface_id": vmbr["id"], "host_id": n1["id"], "hostname": "n1", "interface": "vmbr0"}
    ]
    assert _ov(api)["n1"]["interfaces"][0]["bridges"] == []


def test_overview_carries_external_source(api):
    api.host("mirrored", external_source="omada", external_id="abc")
    row = _ov(api)["mirrored"]
    assert row["external_source"] == "omada" and row["external_id"] == "abc"


def test_host_update_keeps_or_changes_external_source(api):
    h = api.host("mirrored", external_source="omada", external_id="abc")
    # The SPA's editor never sends the tag: an edit keeps it.
    r = api.c.put(f"/api/hosts/{h['id']}", json={"hostname": "mirrored", "description": "edited"})
    assert r.status_code == 200, r.text
    assert (r.json()["external_source"], r.json()["external_id"]) == ("omada", "abc")
    assert _ov(api)["mirrored"]["external_source"] == "omada"
    # An integration can re-tag it...
    r = api.c.put(f"/api/hosts/{h['id']}", json={"external_source": "netbird", "external_id": "peer-1"})
    assert r.status_code == 200, r.text
    row = _ov(api)["mirrored"]
    assert (row["external_source"], row["external_id"]) == ("netbird", "peer-1")
    # ...and an explicit null hands it back to manual management.
    r = api.c.put(f"/api/hosts/{h['id']}", json={"external_source": None, "external_id": None})
    assert r.status_code == 200, r.text
    row = _ov(api)["mirrored"]
    assert row["external_source"] is None and row["external_id"] is None
    assert row["description"] == "edited"


def test_overview_host_id_filter_and_scope(api, make_client):
    h = api.host("mine")
    r = api.c.get("/api/hosts/overview", params={"host_id": h["id"]})
    assert r.status_code == 200 and [x["id"] for x in r.json()] == [h["id"]]
    from tests.conftest import register, login
    other = make_client()
    register(other, "eve")
    login(other, "eve")
    assert other.get("/api/hosts/overview").json() == []
    assert other.get("/api/hosts/overview", params={"host_id": h["id"]}).status_code == 404


def test_overview_row_carries_every_key(api):
    site = api.site()
    net = api.network(site["id"], subnet="10.65.0.0/24")
    h = api.host("keys")
    api.interface(h["id"], "eth0", network_id=net["id"], ip="10.65.0.2")
    row = _ov(api)["keys"]
    assert set(row) == {"id", "hostname", "description", "kind", "role", "ssh_options", "ssh", "external_source",
                        "external_id", "created_at", "updated_at", "site_id", "cluster", "derived_cluster", "labels",
                        "parent_host_id", "parent_host_ids", "guest_ids", "interfaces", "bonds",
                        "public_addresses", "appliances"}
    assert set(row["interfaces"][0]) == {"id", "name", "label", "ip", "mac", "addressing", "tagged", "network",
                                          "bond_id", "represents_bond_id", "bridged_to_interface_id",
                                          "cabled_to", "wifi", "bridges", "poe_needed", "poe_in", "media", "speed", "link_speed",
                                          "uplink", "public_addresses", "path", "poe_injector"}
    assert row["ssh"] == {"command": None, "url": None, "unavailable": "no_options"}


def test_overview_ssh_goes_to_the_address_of_the_ssh_config_file(api):
    """#618: the first static or reserved address that isn't a mesh's."""
    lan = api.network(api.site()["id"], "10.20.0.0/24")
    r = api.c.post("/api/overlays", json={"name": "mesh", "provider": "p", "subnet": "100.64.0.0/24"})
    assert r.status_code == 201, r.text
    mesh_id = r.json()["network_id"]
    label = api._post("/api/labels", {"name": "ssh"})

    def host(name):
        return api.host(name, label_ids=[label["id"]], ssh_options="User pi")["id"]

    leased, meshed, reserved, both = host("leased"), host("meshed"), host("reserved"), host("both")
    api.interface(leased, "eth0", network_id=lan["id"], addressing="dhcp")
    api.interface(meshed, "wt0", network_id=mesh_id, ip="100.64.0.5")
    api.interface(reserved, "eth0", network_id=lan["id"], ip="10.20.0.21", addressing="reserved")
    api.interface(both, "wt0", network_id=mesh_id, ip="100.64.0.6")
    first = api.interface(both, "eth0", network_id=lan["id"], ip="10.20.0.31")
    second = api.interface(both, "eth1", network_id=lan["id"], ip="10.20.0.32")
    wt0 = next(i["id"] for i in _ov(api)["both"]["interfaces"] if i["name"] == "wt0")
    r = api.c.put(f"/api/hosts/{both}/interfaces/order", json={"interface_ids": [wt0, second["id"], first["id"]]})
    assert r.status_code in (200, 204), r.text

    rows = _ov(api)
    no_address = {"command": None, "url": None, "unavailable": "no_address"}
    assert rows["leased"]["ssh"] == no_address
    assert rows["meshed"]["ssh"] == no_address
    assert rows["reserved"]["ssh"]["command"] == "ssh pi@10.20.0.21"
    assert rows["both"]["ssh"] == {"command": "ssh pi@10.20.0.32", "url": "ssh://pi@10.20.0.32", "unavailable": None}
    file = api.c.get("/api/inventory/ssh-config", params={"label": "ssh"}).text
    assert "Host both\n    HostName 10.20.0.32\n" in file
    assert "Host reserved\n    HostName 10.20.0.21\n" in file
    assert "Host leased" not in file and "Host meshed" not in file


def test_overview_ssh_has_no_command_when_a_stored_line_is_not_allowed(api):
    """The row may have been changed outside the app (#618)."""
    lan = api.network(api.site()["id"], "10.20.0.0/24")
    h = api.host("srv-01", ssh_options="User pi")
    api.interface(h["id"], "eth0", network_id=lan["id"], ip="10.20.0.11")
    with Session(engine) as s:
        row = s.get(Host, UUID(h["id"]))
        row.ssh_options = "User pi\nProxyCommand x"
        s.add(row)
        s.commit()
    assert _ov(api)["srv-01"]["ssh"] == {"command": None, "url": None, "unavailable": "options_invalid"}


def _count_overview_queries(api) -> int:
    from sqlalchemy import event

    from dependencies import engine

    seen = []

    def _on(conn, cursor, statement, *a):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", _on)
    try:
        _ov(api)
    finally:
        event.remove(engine, "before_cursor_execute", _on)
    return len(seen)


def _cabled_host(api, site, net, sw, n, port):
    h = api.host(f"h{n}", kind="physical")
    e0 = api.interface(h["id"], "eth0", network_id=net["id"], ip=f"10.67.0.{n + 10}")
    api._post(f"/api/appliances/{sw['id']}/ports/{port['id']}/link", {"peer_interface_id": e0["id"]})
    vm = api.host(f"vm{n}", kind="virtual", parent_host_ids=[h["id"]], parent_host_id=h["id"])
    br = api.interface(h["id"], "vmbr0")
    v0 = api.interface(vm["id"], "net0")
    api._post(f"/api/interfaces/{v0['id']}/bridge", {"bridge_interface_id": br["id"]})


def test_overview_query_count_does_not_grow_with_hosts(api):
    site = api.site()
    net = api.network(site["id"], subnet="10.67.0.0/24")
    sw = api.appliance(site["id"], name="sw", ports=8)
    _cabled_host(api, site, net, sw, 1, sw["ports"][0])
    one = _count_overview_queries(api)
    for n in range(2, 6):
        _cabled_host(api, site, net, sw, n, sw["ports"][n - 1])
    assert _count_overview_queries(api) == one


def test_overview_of_one_network(api):
    site = api.site("site-a")["id"]
    here, there = api.network(site, "10.20.0.0/24"), api.network(site, "10.30.0.0/24")
    both, other = api.host("nas-01"), api.host("nas-02")
    api.interface(both["id"], name="eth0", network_id=here["id"], ip="10.20.0.5")
    api.interface(both["id"], name="eth1", network_id=there["id"], ip="10.30.0.5")
    api.interface(other["id"], name="eth0", network_id=there["id"], ip="10.30.0.6")
    rows = _ov(api, network_id=here["id"])
    assert list(rows) == ["nas-01"]
    assert [i["name"] for i in rows["nas-01"]["interfaces"]] == ["eth0", "eth1"]  # the whole row
    assert set(_ov(api, network_id=there["id"])) == {"nas-01", "nas-02"}
    assert _ov(api, network_id=str(uuid4())) == {}
