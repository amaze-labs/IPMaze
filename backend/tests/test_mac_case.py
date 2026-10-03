"""MAC addresses are stored upper case, canonical AA:BB:CC:DD:EE:FF (#194).
Every write path normalises them (`models._normalize_mac`: the CRUD models,
and the import through the same *Base schemas); rows written before the
normaliser existed are rewritten by migration d5cb5d399e8f."""

import sqlite3
import uuid

from tests.conftest import login, register
from tests.test_migrations_keep_rows import _alembic, _insert

LOWER = "aa-bb-cc-dd-ee-0f"
CANON = "AA:BB:CC:DD:EE:0F"


def test_the_crud_path_stores_it_upper_case(api):
    site = api.site()
    net = api.network(site["id"], "10.20.0.0/24")
    host = api.host("srv-01")
    iface = api.interface(host["id"], "eth0", network_id=net["id"], ip="10.20.0.10", mac=LOWER)
    vip = api._post("/api/vips", {"hostname": "vip-01", "ip": "10.20.0.20", "network_id": net["id"], "mac": LOWER})
    app = api.appliance(site["id"], "sw-01")
    r = api.c.put(f"/api/appliances/{app['id']}", json={"management_mac": "aa:bb:cc:dd:ee:0f"})
    assert r.status_code == 200, r.text
    assert (iface["mac"], vip["mac"], r.json()["management_mac"]) == (CANON, CANON, CANON)


def test_import_stores_it_upper_case(api, make_client):
    site = api.site()
    net = api.network(site["id"], "10.20.0.0/24")
    host = api.host("srv-01")
    api.interface(host["id"], "eth0", network_id=net["id"], ip="10.20.0.10", mac=CANON)
    api.interface(host["id"], "eth1", mac=CANON)
    api._post("/api/vips", {"hostname": "vip-01", "ip": "10.20.0.20", "network_id": net["id"], "mac": CANON})
    api.appliance(site["id"], "sw-01")

    doc = api.c.get("/api/export").json()
    # A hand-edited document: dashes, lower case.
    for i in doc["interfaces"]:
        i["mac"] = LOWER
    doc["vips"][0]["mac"] = "aa:bb:cc:dd:ee:0f"
    doc["appliances"][0]["management_mac"] = LOWER

    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text

    [h] = other.get("/api/hosts/overview").json()
    assert {i["mac"] for i in h["interfaces"]} == {CANON}
    [v] = other.get("/api/vips").json()
    assert v["mac"] == CANON
    [a] = other.get("/api/appliances/overview").json()
    assert a["management_mac"] == CANON


def test_the_migration_rewrites_stored_macs(tmp_path):
    db = tmp_path / "macs.db"
    _alembic(db, "upgrade", "083ac310176c")

    con = sqlite3.connect(db)
    user, site, net, host = (uuid.uuid4().hex for _ in range(4))
    _insert(con, "user", id=user, username="mac-probe")
    _insert(con, "site", id=site, name="site-a", user_id=user, latitude=0.0, longitude=0.0)
    _insert(con, "network", id=net, site_id=site, user_id=user, subnet="10.20.0.0/24")
    _insert(con, "host", id=host, hostname="srv-01", user_id=user)
    rows = {
        "lower": "aa:bb:cc:dd:ee:01",
        "dashes": "aa-bb-cc-dd-ee-02",
        "junk": " not-a-mac ",
        "canon": "AA:BB:CC:DD:EE:04",
        "none": None,
    }
    for name, mac in rows.items():
        _insert(con, "interface", host_id=host, user_id=user, name=name, mac=mac, ip=None, network_id=None, addressing="none")
    _insert(con, "vip", network_id=net, user_id=user, hostname="vip-01", ip="10.20.0.20", mac="aa:bb:cc:dd:ee:05")
    _insert(con, "network_appliance", site_id=site, user_id=user, name="sw-01", kind="switch", management_mac="aa-bb-cc-dd-ee-06")
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    ifaces = dict(con.execute("SELECT name, mac FROM interface"))
    vip = con.execute("SELECT mac, hostname FROM vip").fetchone()
    app = con.execute("SELECT management_mac, name FROM network_appliance").fetchone()
    con.close()
    assert ifaces == {
        "lower": "AA:BB:CC:DD:EE:01",
        "dashes": "AA:BB:CC:DD:EE:02",
        "junk": "NOT-A-MAC",
        "canon": "AA:BB:CC:DD:EE:04",
        "none": None,
    }
    assert vip == ("AA:BB:CC:DD:EE:05", "vip-01")
    assert app == ("AA:BB:CC:DD:EE:06", "sw-01")
