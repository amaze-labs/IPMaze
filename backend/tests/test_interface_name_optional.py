"""An interface name is optional (#201): many devices expose none. An unnamed
interface is called by what IS recorded — its network's VLAN or subnet,
else the tail of its MAC, else `NIC` (`routers/_iface_label.py`) — in every
read model that flattens it into a display string."""

import sqlite3
import uuid

from tests.conftest import login, register
from tests.test_migrations_keep_rows import _alembic, _insert


def _overview_iface(client, host_id, iface_id):
    [row] = [h for h in client.get("/api/hosts/overview").json() if h["id"] == host_id]
    return next(i for i in row["interfaces"] if i["id"] == iface_id)


def test_no_name_is_stored_as_null_and_labelled_by_what_is_recorded(api):
    site = api.site()
    vlan_net = api.network(site["id"], "10.20.0.0/24", vlan=20)
    flat_net = api.network(site["id"], "10.30.0.0/24")
    host = api.host("printer-01")
    cases = {
        "VLAN 20": {"network_id": vlan_net["id"], "ip": "10.20.0.7"},
        "10.30.0.0/24": {"network_id": flat_net["id"], "addressing": "dhcp"},
        "NIC EE:01": {"mac": "aa:bb:cc:dd:ee:01"},
        "NIC": {},
    }
    for label, extra in cases.items():
        r = api.c.post("/api/interfaces", json={"host_id": host["id"], "name": "  ", **extra})
        assert r.status_code == 201, r.text
        assert r.json()["name"] is None
        row = _overview_iface(api.c, host["id"], r.json()["id"])
        assert (row["name"], row["label"]) == (None, label)

    # Omitted entirely is the same; a named one is unchanged.
    r = api.c.post("/api/interfaces", json={"host_id": host["id"]})
    assert r.status_code == 201 and r.json()["name"] is None
    named = api.interface(host["id"], "eth0")
    assert _overview_iface(api.c, host["id"], named["id"])["label"] == "eth0"
    # Clearing a name.
    r = api.c.put(f"/api/interfaces/{named['id']}", json={"name": None})
    assert r.status_code == 200 and r.json()["name"] is None


def test_flat_display_fields_use_the_label(api):
    site = api.site()
    net = api.network(site["id"], "10.20.0.0/24", vlan=20)
    host = api.host("tv-01")
    iface = api._post("/api/interfaces", {"host_id": host["id"], "network_id": net["id"], "ip": "10.20.0.9"})
    sw = api.appliance(site["id"], "sw-core", ports=2)
    port = sw["ports"][0]
    r = api.c.post(f"/api/appliances/{sw['id']}/ports/{port['id']}/link", json={"peer_interface_id": iface["id"]})
    assert r.status_code == 201, r.text

    [ov] = api.c.get("/api/appliances/overview", params={"appliance_id": sw["id"]}).json()
    peer = next(p for p in ov["ports"] if p["id"] == port["id"])["peer"]
    assert (peer["hostname"], peer["interface"]) == ("tv-01", "VLAN 20")
    rows = api.c.get(f"/api/networks/{net['id']}/addresses").json()
    rows = rows["rows"] if isinstance(rows, dict) else rows
    [row] = [x for x in rows if x.get("interface_id") == iface["id"]]
    assert row["interface"] == "VLAN 20"


def test_import_accepts_an_interface_without_a_name(api, make_client):
    host = api.host("phone-01")
    api.interface(host["id"], "wlan0")
    doc = api.c.get("/api/export").json()
    doc["interfaces"][0].pop("name")
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [h] = other.get("/api/hosts/overview").json()
    assert [(i["name"], i["label"]) for i in h["interfaces"]] == [(None, "NIC")]


def test_the_migration_keeps_every_interface_and_what_points_at_it(tmp_path):
    """Making `name` nullable rebuilds `interface`; with foreign keys on, the
    DROP would cascade into cables and bridges (see env.py)."""
    db = tmp_path / "ifaces.db"
    _alembic(db, "upgrade", "3b16ca3d49e6")

    con = sqlite3.connect(db)
    user, site, host, app, port = (uuid.uuid4().hex for _ in range(5))
    a, b, c = (uuid.uuid4().hex for _ in range(3))
    _insert(con, "user", id=user, username="iface-probe")
    _insert(con, "site", id=site, name="site-a", user_id=user, latitude=0.0, longitude=0.0)
    _insert(con, "host", id=host, hostname="pve-01", user_id=user)
    for iid, name in ((a, "eth0"), (b, "vmbr0"), (c, "  ")):
        _insert(con, "interface", id=iid, host_id=host, user_id=user, name=name, ip=None, network_id=None, addressing="none")
    con.execute("UPDATE interface SET bridged_to_interface_id = ? WHERE id = ?", (b, a))
    _insert(con, "network_appliance", id=app, site_id=site, user_id=user, name="sw-core", kind="switch")
    _insert(con, "appliance_port", id=port, appliance_id=app, user_id=user, number=1, role="access")
    _insert(con, "appliance_link", port_id=port, peer_interface_id=a, peer_port_id=None, user_id=user)
    _insert(con, "host_link", interface_a_id=a, interface_b_id=b, user_id=user)
    _insert(con, "interface_bridge", vm_interface_id=a, bridge_interface_id=b, user_id=user)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    names = dict(con.execute("SELECT id, name FROM interface"))
    bridged = con.execute("SELECT bridged_to_interface_id FROM interface WHERE id = ?", (a,)).fetchone()[0]
    counts = {t: con.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in ("appliance_link", "host_link", "interface_bridge")}
    con.close()
    assert names == {a: "eth0", b: "vmbr0", c: None}
    assert bridged == b
    assert counts == {"appliance_link": 1, "host_link": 1, "interface_bridge": 1}
