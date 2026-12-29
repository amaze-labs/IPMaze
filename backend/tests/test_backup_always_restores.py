"""What the app lets a user do must export into a document it can import
(#538): an import refuses the whole backup for one bad row, so the edits
don't leave such rows — and a backup taken when they did still restores,
the stale part dropped or kept as it was and said in `warnings`."""

from __future__ import annotations

import pytest


def _reimport(api) -> dict:
    doc = api.c.get("/api/export").json()
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    return r.json()


def _bridges(api) -> list:
    return api.c.get("/api/interface-bridges").json()


@pytest.fixture
def ha(api):
    """A VM on node pve1 (pve2 its alternative), its NIC on pve1's bridge."""
    site = api.site()
    net = api.network(site["id"])
    nodes = [api.host(n) for n in ("pve1", "pve2")]
    bridges = [api.interface(n["id"], "vmbr0") for n in nodes]
    vm = api.host("vm1", kind="virtual", parent_host_ids=[nodes[0]["id"]])
    nic = api.interface(vm["id"], "eth0", network_id=net["id"], ip="10.0.0.10")
    r = api.c.post(f"/api/interfaces/{nic['id']}/bridge", json={"bridge_interface_id": bridges[0]["id"]})
    assert r.status_code == 201, r.text
    return {"net": net, "nodes": nodes, "bridges": bridges, "vm": vm, "nic": nic}


def _put_host(api, host, **body):
    r = api.c.put(f"/api/hosts/{host['id']}", json=body)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.parametrize("change", ["moved", "cleared", "physical"])
def test_a_vm_leaving_a_node_leaves_its_bridge(api, ha, change):
    body = {
        "moved": {"parent_host_ids": [ha["nodes"][1]["id"]]},
        "cleared": {"parent_host_ids": []},
        "physical": {"kind": "physical"},
    }[change]
    _put_host(api, ha["vm"], **body)
    assert _bridges(api) == []
    assert _reimport(api)["warnings"] == []


def test_a_vm_keeps_the_bridge_of_a_node_it_can_still_run_on(api, ha):
    _put_host(api, ha["vm"], parent_host_ids=[n["id"] for n in ha["nodes"]])
    assert len(_bridges(api)) == 1
    assert _reimport(api)["imported"]["interface_bridges"] == 1


@pytest.mark.parametrize("which", ["nic", "bridge"])
def test_an_interface_moved_to_another_host_leaves_the_bridge(api, ha, which):
    iface, host = {
        "nic": (ha["nic"], api.host("vm2", kind="virtual")),
        "bridge": (ha["bridges"][0], ha["nodes"][1]),
    }[which]
    r = api.c.put(f"/api/interfaces/{iface['id']}", json={"host_id": host["id"]})
    assert r.status_code == 200, r.text
    assert _bridges(api) == []
    _reimport(api)


@pytest.mark.parametrize("through", ["host", "new cluster"])
def test_a_node_leaving_the_placement_takes_its_bridge_along(api, ha, through):
    _put_host(api, ha["vm"], parent_host_ids=[n["id"] for n in ha["nodes"]])
    if through == "host":
        cluster = api._post("/api/clusters", {"name": "lab"})
        _put_host(api, ha["nodes"][0], cluster_id=cluster["id"])
    else:
        api._post("/api/clusters", {"name": "lab", "host_ids": [ha["nodes"][0]["id"]]})
    vm = api.c.get(f"/api/hosts/{ha['vm']['id']}").json()
    assert vm["parent_host_ids"] == [ha["nodes"][1]["id"]]
    assert _bridges(api) == []
    _reimport(api)


def test_a_vm_made_physical_with_a_null_primary_has_no_nodes(api, ha):
    host = _put_host(api, ha["vm"], kind="physical", parent_host_id=None)
    assert host["parent_host_ids"] == [] and host["parent_host_id"] is None
    _reimport(api)


def test_a_host_on_a_wifi_cannot_become_virtual(api):
    site = api.site()
    wifi = api._post("/api/wifis", {"ssid": "home-wifi"})
    net = api.network(site["id"], wifi_id=wifi["id"])
    host = api.host("laptop-01")
    nic = api.interface(host["id"], "wlan0", network_id=net["id"], wifi_id=wifi["id"])
    r = api.c.put(f"/api/hosts/{host['id']}", json={"kind": "virtual"})
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "host_on_wifi"
    # disconnected, it can
    assert api.c.put(f"/api/interfaces/{nic['id']}", json={"wifi_id": None}).status_code == 200
    _put_host(api, host, kind="virtual")
    _reimport(api)


def _owner(api, kind: str, net: dict, site: dict) -> None:
    ip = "10.0.0.200"
    if kind == "interface":
        api.interface(api.host("nas")["id"], "eth0", network_id=net["id"], ip=ip)
    elif kind == "vip":
        api._post("/api/vips", {"hostname": "vip-a", "network_id": net["id"], "ip": ip})
    elif kind == "reservation":
        api._post("/api/reservations", {"network_id": net["id"], "ip": ip, "note": "printer"})
    elif kind == "address":
        ap = api.appliance(site["id"])
        r = api.c.put(f"/api/appliances/{ap['id']}", json={"addresses": [{"network_id": net["id"], "ip": ip}]})
        assert r.status_code == 200, r.text
    else:
        ap = api.appliance(site["id"])
        r = api.c.put(f"/api/appliances/{ap['id']}", json={"management_network_id": net["id"], "management_ip": ip})
        assert r.status_code == 200, r.text


@pytest.mark.parametrize("kind", ["interface", "vip", "reservation", "management", "address"])
def test_a_subnet_cannot_leave_its_addresses_outside(api, kind):
    site = api.site()
    net = api.network(site["id"])
    _owner(api, kind, net, site)
    url = f"/api/networks/{net['id']}"
    r = api.c.put(url, json={"subnet": "10.0.0.0/25"})
    assert r.status_code == 409, r.text
    assert (r.json()["code"], r.json()["params"]["ip"]) == ("subnet_address_outside", "10.0.0.200")
    # wider is fine, and so is a narrower one that still holds the address
    assert api.c.put(url, json={"subnet": "10.0.0.0/23"}).status_code == 200
    assert api.c.put(url, json={"subnet": "10.0.0.128/25"}).status_code == 200
    _reimport(api)


# ---- Backups taken before the edits were closed ----------------------


def _ref(doc, table, **match):
    return next(r for r in doc[table] if all(r.get(k) == v for k, v in match.items()))


def _import(api, doc) -> dict:
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    return r.json()


def test_an_old_backup_with_a_stale_bridge_restores_without_it(api, ha):
    doc = api.c.get("/api/export").json()
    vm, other = _ref(doc, "hosts", hostname="vm1"), _ref(doc, "hosts", hostname="pve2")
    vm["parent_host_refs"], vm["parent_host_ref"] = [other["_ref"]], None
    out = _import(api, doc)
    assert out["imported"]["interface_bridges"] == 0
    assert len(out["warnings"]) == 1 and "vm1" in out["warnings"][0]
    assert _bridges(api) == []


def test_an_old_backup_with_nodes_on_a_physical_host_restores_without_them(api, ha):
    doc = api.c.get("/api/export").json()
    _ref(doc, "hosts", hostname="vm1")["kind"] = "physical"
    out = _import(api, doc)
    vm = next(h for h in api.c.get("/api/hosts").json() if h["hostname"] == "vm1")
    assert vm["kind"] == "physical" and vm["parent_host_ids"] == []
    assert any("vm1" in w for w in out["warnings"])


def test_an_old_backup_with_a_vm_on_a_wifi_restores_without_it(api):
    site = api.site()
    wifi = api._post("/api/wifis", {"ssid": "home-wifi"})
    net = api.network(site["id"], wifi_id=wifi["id"])
    host = api.host("laptop-01")
    api.interface(host["id"], "wlan0", network_id=net["id"], wifi_id=wifi["id"])
    doc = api.c.get("/api/export").json()
    doc["hosts"][0]["kind"] = "virtual"
    out = _import(api, doc)
    [nic] = api.c.get("/api/interfaces").json()
    assert nic["wifi_id"] is None and nic["network_id"] is not None
    assert len(out["warnings"]) == 1 and "laptop-01" in out["warnings"][0]


@pytest.mark.parametrize("kind", ["interface", "vip", "reservation", "management", "address"])
def test_an_old_backup_with_an_address_outside_keeps_it(api, kind):
    """The address is the user's data: restored as it was, and said."""
    site = api.site()
    net = api.network(site["id"])
    _owner(api, kind, net, site)
    doc = api.c.get("/api/export").json()
    doc["networks"][0]["subnet"] = "10.0.0.0/25"
    out = _import(api, doc)
    assert len(out["warnings"]) == 1 and "10.0.0.200" in out["warnings"][0]
    again = api.c.get("/api/export").json()
    assert "10.0.0.200" in str(again)
    # and the row is still there to be corrected
    assert api.c.put(
        f"/api/networks/{api.c.get('/api/networks').json()[0]['id']}", json={"subnet": "10.0.0.0/24"}
    ).status_code == 200


def test_an_old_backup_with_an_interface_cabled_twice_keeps_one_cable(api):
    site = api.site()
    sw = api.appliance(site["id"], ports=2)
    port = api.c.get(f"/api/appliances/{sw['id']}").json()["ports"][0]
    a, b = (api.interface(api.host(n)["id"], "eth0") for n in ("srv-a", "srv-b"))
    r = api.c.post(f"/api/appliances/{sw['id']}/ports/{port['id']}/link", json={"peer_interface_id": a["id"]})
    assert r.status_code == 201, r.text
    doc = api.c.get("/api/export").json()
    refs = [i["_ref"] for i in doc["interfaces"]]
    doc["host_links"] = [{"interface_a_ref": refs[0], "interface_b_ref": refs[1]}]
    out = _import(api, doc)
    assert (out["imported"]["appliance_links"], out["imported"]["host_links"]) == (1, 0)
    assert len(out["warnings"]) == 1


@pytest.mark.parametrize("twice", ["same", "port", "interface", "host links"])
def test_an_old_backup_with_two_cables_in_one_socket_keeps_the_first(api, twice):
    """#726: two requests at once could each cable the same port, or the same
    interface."""
    site = api.site()
    sw = api.appliance(site["id"], ports=3)
    for name in ("srv-a", "srv-b", "srv-c"):
        api.interface(api.host(name)["id"], "eth0")
    ports = [p["id"] for p in api.c.get(f"/api/appliances/{sw['id']}").json()["ports"]]
    r = api.c.post(f"/api/appliances/{sw['id']}/ports/{ports[0]}/link", json={"peer_port_id": ports[1]})
    assert r.status_code == 201, r.text
    doc = api.c.get("/api/export").json()
    [first] = doc["appliance_links"]
    spare = next(p["_ref"] for p in doc["appliance_ports"] if p["_ref"] not in (first["port_ref"], first["peer_port_ref"]))
    nic, other, third = (i["_ref"] for i in doc["interfaces"])
    to_nic = {**first, "peer_port_ref": None, "peer_interface_ref": nic}
    if twice == "host links":
        doc["appliance_links"] = []
        doc["host_links"] = [{"interface_a_ref": nic, "interface_b_ref": other},
                             {"interface_a_ref": other, "interface_b_ref": third}]
    else:
        doc["appliance_links"] = {
            "same": [first, first],
            # its peer in the first cable, its port in the second
            "port": [first, {**to_nic, "port_ref": first["peer_port_ref"]}],
            "interface": [to_nic, {**to_nic, "port_ref": spare}],
        }[twice]
    kept = (doc["appliance_links"] or doc["host_links"])[0]
    out = _import(api, doc)
    assert out["imported"]["appliance_links"] + out["imported"]["host_links"] == 1
    assert len(out["warnings"]) == 1 and "able" in out["warnings"][0]
    again = api.c.get("/api/export").json()
    [cable] = again["appliance_links"] + again["host_links"]
    # The two ends of a host link have no order.
    assert {v for k, v in cable.items() if k.endswith("_ref")} == {v for k, v in kept.items() if k.endswith("_ref")}


def test_an_old_backup_with_a_bond_member_on_a_wifi_keeps_the_bond(api):
    """#726: the bond took it while it was joining the Wi-Fi."""
    wifi = api._post("/api/wifis", {"ssid": "home-wifi"})
    net = api.network(api.site()["id"], wifi_id=wifi["id"])
    host = api.host("nas-01")["id"]
    nics = [api.interface(host, n, network_id=net["id"], addressing="dhcp")["id"] for n in ("eth0", "eth1")]
    api.bond(name="bond0", host_id=host, member_ids=nics)
    doc = api.c.get("/api/export").json()
    next(i for i in doc["interfaces"] if i["name"] == "eth0")["wifi_ref"] = doc["wifis"][0]["_ref"]
    out = _import(api, doc)
    assert len(out["warnings"]) == 1 and "Wi-Fi dropped" in out["warnings"][0]
    nics = {i["name"]: i for i in api.c.get("/api/interfaces").json()}
    assert nics["eth0"]["wifi_id"] is None and nics["eth0"]["bond_id"] is not None


def test_an_old_backup_with_a_cable_and_a_wifi_keeps_the_cable(api):
    """#726: the same two requests, one of them joining a Wi-Fi."""
    site = api.site()
    wifi = api._post("/api/wifis", {"ssid": "home-wifi"})
    net = api.network(site["id"], wifi_id=wifi["id"])
    sw = api.appliance(site["id"], ports=1)
    port = api.c.get(f"/api/appliances/{sw['id']}").json()["ports"][0]
    nic = api.interface(api.host("laptop-01")["id"], "eth0", network_id=net["id"], addressing="dhcp", speed="1G")
    r = api.c.post(f"/api/appliances/{sw['id']}/ports/{port['id']}/link", json={"peer_interface_id": nic["id"]})
    assert r.status_code == 201, r.text
    doc = api.c.get("/api/export").json()
    doc["interfaces"][0]["wifi_ref"] = doc["wifis"][0]["_ref"]
    out = _import(api, doc)
    assert out["imported"]["appliance_links"] == 1
    assert len(out["warnings"]) == 1 and "laptop-01" in out["warnings"][0] and "Wi-Fi dropped" in out["warnings"][0]
    [nic] = api.c.get("/api/interfaces").json()
    assert (nic["wifi_id"], nic["speed"]) == (None, "1G")
