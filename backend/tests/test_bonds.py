"""Bonds (link aggregation): member order, and host bonds' logical
interface carrying network + IP."""

import pytest


@pytest.fixture
def host_with_ifaces(api):
    """A host with three interfaces whose names sort DIFFERENTLY from the
    creation order, so any name-based ordering is caught."""
    host = api.host("pve1")
    eth2 = api.interface(host["id"], "eth2")
    eth0 = api.interface(host["id"], "eth0")
    eth1 = api.interface(host["id"], "eth1")
    return host, [eth2, eth0, eth1]


# ---------------------------------------------------------------------
# Member order
# ---------------------------------------------------------------------

def test_host_bond_keeps_member_order_as_given(api, host_with_ifaces):
    host, (eth2, eth0, eth1) = host_with_ifaces
    bond = api.bond(
        name="bond0", mode="active-backup", host_id=host["id"],
        member_ids=[eth1["id"], eth2["id"], eth0["id"]],
    )
    assert bond["member_ids"] == [eth1["id"], eth2["id"], eth0["id"]]


def test_appliance_bond_keeps_member_order_as_given(api):
    site = api.site()
    sw = api.appliance(site["id"], ports=4)
    port = {p["number"]: p["id"] for p in sw["ports"]}
    bond = api.bond(
        name="lag1", mode="active-backup", appliance_id=sw["id"],
        member_ids=[port[3], port[1]],
    )
    assert bond["member_ids"] == [port[3], port[1]]


def test_member_order_survives_a_reread(api, host_with_ifaces):
    host, (eth2, eth0, eth1) = host_with_ifaces
    bond = api.bond(
        name="bond0", host_id=host["id"],
        member_ids=[eth1["id"], eth0["id"]],
    )
    r = api.c.get(f"/api/bonds/{bond['id']}")
    assert r.status_code == 200
    assert r.json()["member_ids"] == [eth1["id"], eth0["id"]]


def test_put_member_ids_reorders(api, host_with_ifaces):
    host, (eth2, eth0, eth1) = host_with_ifaces
    bond = api.bond(
        name="bond0", host_id=host["id"],
        member_ids=[eth0["id"], eth1["id"]],
    )
    r = api.c.put(
        f"/api/bonds/{bond['id']}", json={"member_ids": [eth1["id"], eth0["id"]]}
    )
    assert r.status_code == 200, r.text
    assert r.json()["member_ids"] == [eth1["id"], eth0["id"]]


def test_removed_member_rejoins_at_its_new_position(api, host_with_ifaces):
    host, (eth2, eth0, eth1) = host_with_ifaces
    bond = api.bond(
        name="bond0", host_id=host["id"],
        member_ids=[eth0["id"], eth1["id"], eth2["id"]],
    )
    # Drop eth0, then re-add it LAST: its old position must not leak back.
    r = api.c.put(
        f"/api/bonds/{bond['id']}", json={"member_ids": [eth2["id"], eth1["id"]]}
    )
    assert r.json()["member_ids"] == [eth2["id"], eth1["id"]]
    r = api.c.put(
        f"/api/bonds/{bond['id']}",
        json={"member_ids": [eth2["id"], eth1["id"], eth0["id"]]},
    )
    assert r.json()["member_ids"] == [eth2["id"], eth1["id"], eth0["id"]]


def test_export_import_round_trip_preserves_member_order(api, make_client):
    from tests.conftest import register, login

    host = api.host("pve1")
    eth2 = api.interface(host["id"], "eth2")
    eth0 = api.interface(host["id"], "eth0")
    eth1 = api.interface(host["id"], "eth1")
    api.bond(
        name="bond0", mode="active-backup", host_id=host["id"],
        member_ids=[eth1["id"], eth2["id"], eth0["id"]],
    )
    doc = api.c.get("/api/export").json()

    # A second user imports the document; the bond must come back in the
    # same order, resolved to that user's fresh interface ids.
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    bonds = other.get("/api/bonds").json()
    assert len(bonds) == 1
    ifaces = {i["id"]: i["name"] for i in other.get("/api/interfaces").json()}
    assert [ifaces[m] for m in bonds[0]["member_ids"]] == ["eth1", "eth2", "eth0"]


# ---------------------------------------------------------------------
# Host bonds carry network + IP through a logical interface ("bond0")
# ---------------------------------------------------------------------

@pytest.fixture
def lan(api):
    """A site + /24 network + host with two IP-less NICs."""
    site = api.site()
    net = api.network(site["id"], "10.0.0.0/24")
    host = api.host("pve1")
    eth0 = api.interface(host["id"], "eth0")
    eth1 = api.interface(host["id"], "eth1")
    return {"site": site, "net": net, "host": host, "eth0": eth0, "eth1": eth1}


def _iface(api, iface_id):
    r = api.c.get(f"/api/interfaces/{iface_id}")
    assert r.status_code == 200, r.text
    return r.json()


def test_host_bond_creates_its_logical_interface_with_ip(api, lan):
    bond = api.bond(
        name="bond0", host_id=lan["host"]["id"],
        member_ids=[lan["eth0"]["id"], lan["eth1"]["id"]],
        network_id=lan["net"]["id"], ip="10.0.0.5",
    )
    assert bond["ip"] == "10.0.0.5"
    assert bond["network_id"] == lan["net"]["id"]
    assert bond["interface_id"]
    dev = _iface(api, bond["interface_id"])
    assert dev["name"] == "bond0"
    assert dev["host_id"] == lan["host"]["id"]
    assert dev["ip"] == "10.0.0.5"
    assert dev["represents_bond_id"] == bond["id"]
    # The device is NOT a member of its own bond.
    assert dev["bond_id"] is None
    assert bond["interface_id"] not in bond["member_ids"]


def test_host_bond_without_ip_still_gets_a_logical_interface(api, lan):
    bond = api.bond(name="bond0", host_id=lan["host"]["id"], member_ids=[lan["eth0"]["id"]])
    assert bond["ip"] is None and bond["network_id"] is None
    dev = _iface(api, bond["interface_id"])
    assert dev["name"] == "bond0" and dev["ip"] is None


def test_bond_ip_collision_is_409(api, lan):
    api.interface(lan["host"]["id"], "eth9", network_id=lan["net"]["id"], ip="10.0.0.5")
    r = api.c.post("/api/bonds", json={
        "name": "bond0", "host_id": lan["host"]["id"],
        "network_id": lan["net"]["id"], "ip": "10.0.0.5",
    })
    assert r.status_code == 409, r.text
    # Nothing half-created: no bond, no dangling bond0 interface.
    assert api.c.get("/api/bonds").json() == []
    # Nothing created, nothing lost (order is #199's, not the point here).
    assert sorted(i["name"] for i in api.c.get("/api/interfaces").json()) == ["eth0", "eth1", "eth9"]


def test_bond_ip_outside_subnet_is_422(api, lan):
    r = api.c.post("/api/bonds", json={
        "name": "bond0", "host_id": lan["host"]["id"],
        "network_id": lan["net"]["id"], "ip": "192.168.1.5",
    })
    assert r.status_code == 422, r.text


def test_bond_ip_requires_network(api, lan):
    r = api.c.post("/api/bonds", json={
        "name": "bond0", "host_id": lan["host"]["id"], "ip": "10.0.0.5",
    })
    assert r.status_code == 422, r.text


def test_appliance_bond_rejects_network_and_ip(api, lan):
    sw = api.appliance(lan["site"]["id"], ports=2)
    r = api.c.post("/api/bonds", json={
        "name": "lag1", "appliance_id": sw["id"],
        "network_id": lan["net"]["id"], "ip": "10.0.0.5",
    })
    assert r.status_code == 422, r.text
    bond = api.bond(name="lag1", appliance_id=sw["id"])
    assert bond["interface_id"] is None


def test_renaming_bond_renames_its_interface(api, lan):
    bond = api.bond(name="bond0", host_id=lan["host"]["id"])
    r = api.c.put(f"/api/bonds/{bond['id']}", json={"name": "bond1"})
    assert r.status_code == 200, r.text
    assert _iface(api, bond["interface_id"])["name"] == "bond1"


def test_updating_bond_ip_updates_its_interface(api, lan):
    bond = api.bond(name="bond0", host_id=lan["host"]["id"])
    r = api.c.put(
        f"/api/bonds/{bond['id']}",
        json={"network_id": lan["net"]["id"], "ip": "10.0.0.7"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["ip"] == "10.0.0.7"
    assert _iface(api, bond["interface_id"])["ip"] == "10.0.0.7"
    # Clear it again.
    r = api.c.put(f"/api/bonds/{bond['id']}", json={"network_id": None, "ip": None})
    assert r.status_code == 200, r.text
    assert _iface(api, bond["interface_id"])["ip"] is None
    assert _iface(api, bond["interface_id"])["network_id"] is None


def test_bond_interface_cannot_be_a_member_of_any_bond(api, lan):
    a = api.bond(name="bond0", host_id=lan["host"]["id"], member_ids=[lan["eth0"]["id"]])
    # ...of another bond
    r = api.c.post("/api/bonds", json={
        "name": "bond1", "host_id": lan["host"]["id"], "member_ids": [a["interface_id"]],
    })
    assert r.status_code == 422, r.text
    # ...or of itself
    r = api.c.put(f"/api/bonds/{a['id']}", json={"member_ids": [a["interface_id"]]})
    assert r.status_code == 422, r.text


def test_deleting_bond_deletes_its_interface(api, lan):
    bond = api.bond(name="bond0", host_id=lan["host"]["id"], member_ids=[lan["eth0"]["id"]])
    r = api.c.delete(f"/api/bonds/{bond['id']}")
    assert r.status_code == 200
    assert api.c.get(f"/api/interfaces/{bond['interface_id']}").status_code == 404
    # Members survive, ungrouped.
    assert _iface(api, lan["eth0"]["id"])["bond_id"] is None


def test_deleting_bond_interface_directly_is_409(api, lan):
    bond = api.bond(name="bond0", host_id=lan["host"]["id"])
    r = api.c.delete(f"/api/interfaces/{bond['interface_id']}")
    assert r.status_code == 409, r.text
    assert api.c.get(f"/api/bonds/{bond['id']}").status_code == 200


def test_renaming_bond_interface_renames_the_bond(api, lan):
    bond = api.bond(name="bond0", host_id=lan["host"]["id"])
    r = api.c.put(f"/api/interfaces/{bond['interface_id']}", json={"name": "bond7"})
    assert r.status_code == 200, r.text
    assert api.c.get(f"/api/bonds/{bond['id']}").json()["name"] == "bond7"


def test_bond_interface_cannot_move_to_another_host(api, lan):
    bond = api.bond(name="bond0", host_id=lan["host"]["id"])
    other = api.host("pve2")
    r = api.c.put(
        f"/api/interfaces/{bond['interface_id']}", json={"host_id": other["id"]}
    )
    assert r.status_code == 422, r.text


def test_bond_interface_can_be_a_bridge_target(api, lan):
    """The Proxmox shape: vmbr0 (IP) bridged to bond0 (no IP)."""
    bond = api.bond(name="bond0", host_id=lan["host"]["id"], member_ids=[lan["eth0"]["id"]])
    vmbr0 = api.interface(
        lan["host"]["id"], "vmbr0", network_id=lan["net"]["id"], ip="10.0.0.2"
    )
    r = api.c.put(
        f"/api/interfaces/{vmbr0['id']}",
        json={"bridged_to_interface_id": bond["interface_id"]},
    )
    assert r.status_code == 200, r.text
    assert r.json()["bridged_to_interface_id"] == bond["interface_id"]


def test_legacy_host_bond_gets_an_interface_on_next_update(api, lan):
    """Bonds created before this feature have no device row. The first PUT
    materialises one so they can take an IP without being recreated."""
    from uuid import UUID

    from sqlmodel import Session, select

    from dependencies import engine
    from models import Interface

    bond = api.bond(name="bond0", host_id=lan["host"]["id"], member_ids=[lan["eth0"]["id"]])
    # Simulate the pre-migration state: drop the device row.
    with Session(engine) as s:
        dev = s.exec(
            select(Interface).where(Interface.represents_bond_id == UUID(bond["id"]))
        ).one()
        s.delete(dev)
        s.commit()
    assert api.c.get(f"/api/bonds/{bond['id']}").json()["interface_id"] is None

    r = api.c.put(
        f"/api/bonds/{bond['id']}",
        json={"network_id": lan["net"]["id"], "ip": "10.0.0.9"},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["interface_id"] and body["ip"] == "10.0.0.9"
    assert _iface(api, body["interface_id"])["name"] == "bond0"


def test_export_import_round_trip_keeps_bond_interface_and_ip(api, lan, make_client):
    from tests.conftest import register, login

    api.bond(
        name="bond0", host_id=lan["host"]["id"],
        member_ids=[lan["eth0"]["id"], lan["eth1"]["id"]],
        network_id=lan["net"]["id"], ip="10.0.0.5",
    )
    doc = api.c.get("/api/export").json()

    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [bond] = other.get("/api/bonds").json()
    assert bond["ip"] == "10.0.0.5"
    dev = other.get(f"/api/interfaces/{bond['interface_id']}").json()
    assert dev["name"] == "bond0" and dev["represents_bond_id"] == bond["id"]
    # Exactly one bond0 on the imported host — the importer linked the
    # exported device row instead of creating a second one.
    names = [i["name"] for i in other.get("/api/interfaces").json()]
    assert sorted(names) == ["bond0", "eth0", "eth1"]


def _drop_device_row(bond_id: str) -> None:
    """Simulate a bond from before device interfaces existed."""
    from uuid import UUID

    from sqlmodel import Session, select

    from dependencies import engine
    from models import Interface

    with Session(engine) as s:
        dev = s.exec(
            select(Interface).where(Interface.represents_bond_id == UUID(bond_id))
        ).one()
        s.delete(dev)
        s.commit()


def test_startup_backfill_gives_legacy_host_bonds_a_device(api, lan):
    """Bonds created before the device interface existed must get one when
    the app starts, not on their next edit — otherwise `vmbr1 → bond0`
    can't be set up until the user happens to re-save the bond."""
    from sqlmodel import Session

    from dependencies import engine
    from routers.bonds import backfill_bond_devices

    bond = api.bond(name="bond0", host_id=lan["host"]["id"], member_ids=[lan["eth0"]["id"]])
    _drop_device_row(bond["id"])
    assert api.c.get(f"/api/bonds/{bond['id']}").json()["interface_id"] is None

    with Session(engine) as s:
        assert backfill_bond_devices(s) == 1
        assert backfill_bond_devices(s) == 0   # idempotent

    body = api.c.get(f"/api/bonds/{bond['id']}").json()
    assert body["interface_id"]
    dev = _iface(api, body["interface_id"])
    assert dev["name"] == "bond0" and dev["host_id"] == lan["host"]["id"]
    assert dev["user_id"] == bond["user_id"]          # same owner as the bond
    assert dev["represents_bond_id"] == bond["id"]
    # And it is a valid bridge target now.
    vmbr1 = api.interface(lan["host"]["id"], "vmbr1", network_id=lan["net"]["id"], ip="10.0.0.4")
    r = api.c.put(
        f"/api/interfaces/{vmbr1['id']}",
        json={"bridged_to_interface_id": body["interface_id"]},
    )
    assert r.status_code == 200, r.text


def test_a_member_stays_on_the_bond_host(api, user_client, host_with_ifaces):
    """Moving one member alone would split the bond across two hosts (#395)."""
    host, (eth2, eth0, eth1) = host_with_ifaces
    other = api.host("pve2")
    api.bond(name="bond0", mode="active-backup", host_id=host["id"], member_ids=[eth0["id"], eth1["id"]])
    r = user_client.put(f"/api/interfaces/{eth0['id']}", json={"host_id": other["id"]})
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "bond_member_host_fixed"
    # Not in a bond: it moves.
    r = user_client.put(f"/api/interfaces/{eth2['id']}", json={"host_id": other["id"]})
    assert r.status_code == 200, r.text


def test_connecting_bonds_skips_a_member_cabled_to_another_host(api, host_with_ifaces):
    """#552: a host-to-host cable is a cable too."""
    host, (_, eth0, eth1) = host_with_ifaces
    peer = api.interface(api.host("nas")["id"], "eth0")
    r = api.c.post(f"/api/interfaces/{eth0['id']}/link", json={"peer_interface_id": peer["id"]})
    assert r.status_code == 201, r.text
    bond = api.bond(name="bond0", host_id=host["id"], member_ids=[eth0["id"], eth1["id"]])
    sw = api.appliance(api.site()["id"], ports=2)
    lag = api.bond(name="lag1", appliance_id=sw["id"], member_ids=[p["id"] for p in sw["ports"]])
    r = api.c.post(f"/api/bonds/{bond['id']}/connect", json={"peer_bond_id": lag["id"]})
    assert r.status_code == 200, r.text
    assert [link["peer_interface_id"] for link in r.json()["created"]] == [eth1["id"]]
    assert [s["a_member_id"] for s in r.json()["skipped"]] == [eth0["id"]]


@pytest.mark.parametrize("body", [{"name": "bond9"}, {"name": "bond9", "ip": None}])
def test_renaming_a_bond_keeps_its_dhcp(api, lan, body):
    """#552: `dhcp` is a decision, never re-inferred from the empty IP."""
    bond = api.bond(name="bond0", host_id=lan["host"]["id"], member_ids=[lan["eth0"]["id"]])
    r = api.c.put(
        f"/api/interfaces/{bond['interface_id']}",
        json={"network_id": lan["net"]["id"], "addressing": "dhcp"},
    )
    assert r.status_code == 200, r.text
    r = api.c.put(f"/api/bonds/{bond['id']}", json=body)
    assert r.status_code == 200, r.text
    dev = _iface(api, bond["interface_id"])
    assert (dev["name"], dev["addressing"], dev["network_id"]) == ("bond9", "dhcp", lan["net"]["id"])
    # off the network there is no DHCP server; an address makes it static
    assert api.c.put(f"/api/bonds/{bond['id']}", json={"ip": "10.0.0.9"}).status_code == 200
    assert _iface(api, bond["interface_id"])["addressing"] == "static"


def test_a_dhcp_bond_taken_off_its_network_has_no_addressing(api, lan):
    bond = api.bond(name="bond0", host_id=lan["host"]["id"], member_ids=[lan["eth0"]["id"]])
    api.c.put(f"/api/interfaces/{bond['interface_id']}", json={"network_id": lan["net"]["id"], "addressing": "dhcp"})
    r = api.c.put(f"/api/bonds/{bond['id']}", json={"network_id": None})
    assert r.status_code == 200, r.text
    assert _iface(api, bond["interface_id"])["addressing"] == "none"


# ---- The device and its address (#554, #557) ---------------------------

def _host_bond(api, **kw):
    site = api.site()
    net = api.network(site["id"])
    host = api.host("srv1")
    nics = [api.interface(host["id"], n)["id"] for n in ("eth0", "eth1")]
    bond = api.bond(name="bond0", host_id=host["id"], member_ids=nics, network_id=net["id"], **kw)
    return site, net, host, bond


def test_a_bond_on_the_gateway_address_can_be_renamed(api):
    _, net, _, bond = _host_bond(api, ip="10.0.0.1")
    assert api.c.put(f"/api/networks/{net['id']}", json={"gateway": "10.0.0.1"}).status_code == 200
    r = api.c.put(f"/api/bonds/{bond['id']}", json={"name": "bond1"})
    assert r.status_code == 200, r.text
    assert (r.json()["name"], r.json()["ip"]) == ("bond1", "10.0.0.1")


@pytest.mark.parametrize("what", ["network", "site"])
def test_the_device_outlives_its_network(api, what):
    """`interface.network_id` cascades: the bond lost its bond0, and the
    bridge on top of it its target, until the next restart."""
    site, net, host, bond = _host_bond(api, ip="10.0.0.5")
    br = api.interface(host["id"], "vmbr0")
    r = api.c.put(f"/api/interfaces/{br['id']}", json={"bridged_to_interface_id": bond["interface_id"]})
    assert r.status_code == 200, r.text
    plain = api.interface(host["id"], "eth9", network_id=net["id"], ip="10.0.0.6")
    target = net if what == "network" else site
    assert api.c.delete(f"/api/{what}s/{target['id']}").status_code == 200

    after = api.c.get(f"/api/bonds/{bond['id']}").json()
    assert after["interface_id"] == bond["interface_id"]
    assert (after["network_id"], after["ip"]) == (None, None)
    rows = {i["id"]: i for i in api.c.get("/api/interfaces").json()}
    assert rows[bond["interface_id"]]["addressing"] == "none"
    assert rows[br["id"]]["bridged_to_interface_id"] == bond["interface_id"]
    assert plain["id"] not in rows                     # the rest still goes


def test_the_device_outlives_its_mesh(api):
    host = api.host("srv1")
    mesh = api.c.post("/api/overlays", json={"name": "m", "provider": "x", "subnet": "100.64.0.0/24"}).json()
    bond = api.bond(name="bond0", host_id=host["id"], member_ids=[], network_id=mesh["network_id"], ip="100.64.0.5")
    assert api.c.delete(f"/api/overlays/{mesh['id']}").status_code == 200
    after = api.c.get(f"/api/bonds/{bond['id']}").json()
    assert (after["interface_id"], after["ip"]) == (bond["interface_id"], None)


# ---- The lists don't query per row (#564) ------------------------------

def _statements(call):
    from sqlalchemy import event

    from dependencies import engine

    seen = []
    hook = lambda conn, cur, statement, *a: seen.append(statement)  # noqa: E731
    event.listen(engine, "before_cursor_execute", hook)
    try:
        r = call()
    finally:
        event.remove(engine, "before_cursor_execute", hook)
    assert r.status_code == 200, r.text
    return len(seen), r.json()


def test_the_lists_take_a_fixed_number_of_queries(api):
    site = api.site()
    sws = []

    def add(n):
        for k in range(n):
            i = len(sws)
            sw = api.appliance(site["id"], f"sw{i}", ports=4)
            host = api.host(f"h{i}")
            nics = [api.interface(host["id"], x)["id"] for x in ("eth1", "eth0")]
            api.bond(name="bond0", host_id=host["id"], member_ids=nics)
            ports = [p["id"] for p in sw["ports"]]
            api.bond(name="lag", appliance_id=sw["id"], member_ids=[ports[2], ports[1]])
            api._post(f"/api/appliances/{sw['id']}/ports/{ports[0]}/link", {"peer_interface_id": nics[0]})
            if sws:
                api._post(f"/api/appliances/{sw['id']}/ports/{ports[3]}/link", {"peer_port_id": sws[-1]["ports"][1]["id"]})
            sws.append(sw)

    add(2)
    few = {p: _statements(lambda p=p: api.c.get(p))[0] for p in ("/api/bonds", "/api/appliances")}
    add(4)
    for path, before in few.items():
        now, rows = _statements(lambda p=path: api.c.get(p))
        assert now == before, path
        # The list says of each row what its own page says.
        for row in rows:
            one = api.c.get(f"{path}/{row['id']}").json()
            assert {k: v for k, v in row.items() if k != "links"} == {k: v for k, v in one.items() if k != "links"}
            assert sorted(l["id"] for l in row.get("links", [])) == sorted(l["id"] for l in one.get("links", []))
    assert any(len(r["links"]) == 3 for r in api.c.get("/api/appliances").json())


def test_a_bond_on_a_dhcp_reservation_keeps_it(api, lan):
    """#607: a rename or a new address leaves it reserved; without an address
    there is no reservation."""
    bond = api.bond(name="bond0", host_id=lan["host"]["id"], member_ids=[lan["eth0"]["id"]])
    r = api.c.put(
        f"/api/interfaces/{bond['interface_id']}",
        json={"network_id": lan["net"]["id"], "ip": "10.0.0.9", "addressing": "reserved"},
    )
    assert r.status_code == 200, r.text
    for body, expected in (
        ({"name": "bond9"}, ("10.0.0.9", "reserved")),
        ({"ip": "10.0.0.10"}, ("10.0.0.10", "reserved")),
        ({"ip": None}, (None, "none")),
    ):
        r = api.c.put(f"/api/bonds/{bond['id']}", json=body)
        assert r.status_code == 200, r.text
        dev = _iface(api, bond["interface_id"])
        assert (dev["ip"], dev["addressing"]) == expected
