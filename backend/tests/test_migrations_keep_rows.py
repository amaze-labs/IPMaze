"""Migrating a POPULATED SQLite database keeps every row.

The rest of the suite migrates an empty database, so it can't see this:
a batch migration that rebuilds a table DROPs the original, and with
foreign keys on that DROP runs every ON DELETE CASCADE / SET NULL that
points at it. `alembic/env.py` turns SQLite foreign keys off for the
migrations; this test pins it by rebuilding `site` (083ac310176c alters
its server_default) under a site that owns a network, an appliance and
a site VPN.

Alembic runs in a subprocess: the app engine is built at import time
from DATABASE_FILE, and this process's engine already points at the
session's test database.
"""

from __future__ import annotations

import hashlib
import json
import os
import pathlib
import sqlite3
import subprocess
import sys
import uuid

import pytest

import mfa
from models import split_public_address

BACKEND = pathlib.Path(__file__).resolve().parent.parent
BEFORE = "ef615e72d86d"  # the revision before the `site` rebuild


def _alembic(db: pathlib.Path, *args: str) -> None:
    env = {**os.environ, "DATABASE_FILE": str(db)}
    env.pop("DATABASE_URL", None)
    subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=BACKEND,
        env=env,
        check=True,
        capture_output=True,
    )


def _insert(con: sqlite3.Connection, table: str, **values: object) -> None:
    """Insert a row, filling every other NOT NULL column without a default
    with a neutral value — the test is about rows surviving, not about the
    columns' content."""
    for _, name, type_, notnull, default, pk in con.execute(f"PRAGMA table_info({table})"):
        if name in values or not notnull or default is not None:
            continue
        t = (type_ or "").upper()
        if pk or t.startswith("CHAR(32)"):
            values[name] = uuid.uuid4().hex
        elif "INT" in t or "BOOL" in t:
            values[name] = 0
        elif "FLOAT" in t or "REAL" in t or "NUMERIC" in t:
            values[name] = 0.0
        elif "DATETIME" in t:
            values[name] = "2026-01-01 00:00:00.000000"
        else:
            values[name] = f"{table}-{name}"
    cols = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    con.execute(f"INSERT INTO {table} ({cols}) VALUES ({marks})", list(values.values()))


def test_rebuilding_site_keeps_its_children(tmp_path):
    db = tmp_path / "populated.db"
    _alembic(db, "upgrade", BEFORE)

    con = sqlite3.connect(db)
    user, site_a, site_b = (uuid.uuid4().hex for _ in range(3))
    _insert(con, "user", id=user, username="migration-probe")
    _insert(con, "site", id=site_a, name="A", user_id=user, latitude=0.0, longitude=0.0)
    _insert(con, "site", id=site_b, name="B", user_id=user, latitude=0.0, longitude=0.0)
    _insert(con, "network", site_id=site_a, user_id=user, subnet="10.0.10.0/24")
    _insert(con, "network_appliance", site_id=site_a, user_id=user, name="sw-probe", kind="switch")
    _insert(con, "site_vpn", site_a_id=site_a, site_b_id=site_b, user_id=user, ip_a="198.51.100.1", ip_b="198.51.100.2")
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    counts = {t: con.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in ("site", "network", "network_appliance", "site_vpn")}
    con.close()
    assert counts == {"site": 2, "network": 1, "network_appliance": 1, "site_vpn": 1}


def test_user_api_token_becomes_a_hashed_row(tmp_path):
    """#319: the old `user.api_token` column becomes one `user_api_token`
    row — hashed, read-write — and rebuilding `user` keeps what it owns."""
    import hashlib

    db = tmp_path / "tokens.db"
    _alembic(db, "upgrade", "20854a26b29e")  # the revision before #319

    con = sqlite3.connect(db)
    user, idle = uuid.uuid4().hex, uuid.uuid4().hex
    token = "ipmz_" + "x" * 39 + "a3f9"
    _insert(con, "user", id=user, username="token-probe", api_token=token)
    _insert(con, "user", id=idle, username="no-token-probe")
    _insert(con, "site", id=uuid.uuid4().hex, name="A", user_id=user, latitude=0.0, longitude=0.0)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    rows = con.execute("SELECT user_id, name, scope, token_hash, hint FROM user_api_token").fetchall()
    cols = [r[1] for r in con.execute("PRAGMA table_info(user)")]
    sites = con.execute("SELECT count(*) FROM site").fetchone()[0]
    con.close()
    assert rows == [(user, "API token", "read-write", hashlib.sha256(token.encode()).hexdigest(), "a3f9")]
    assert "api_token" not in cols
    assert sites == 1


def test_tenant_token_is_hashed_in_place(tmp_path):
    """#323: a service token becomes its hash + hint in place, and rebuilding
    `tenant_token` keeps the rows it created (created_by_token_id SET NULL
    would fire with foreign keys on)."""
    import hashlib

    db = tmp_path / "tenant-tokens.db"
    _alembic(db, "upgrade", "30fae5e360dc")  # the revision before #323

    con = sqlite3.connect(db)
    user, tenant, tok = (uuid.uuid4().hex for _ in range(3))
    token = "ipmzt_" + "y" * 38 + "b7c2"
    _insert(con, "user", id=user, username="tenant-probe")
    _insert(con, "tenant", id=tenant, name="acme")
    _insert(con, "tenant_token", id=tok, tenant_id=tenant, name="prom", role="viewer", token=token)
    _insert(con, "site", id=uuid.uuid4().hex, name="A", tenant_id=tenant, created_by_token_id=tok,
            latitude=0.0, longitude=0.0)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    rows = con.execute("SELECT id, token_hash, hint FROM tenant_token").fetchall()
    cols = [r[1] for r in con.execute("PRAGMA table_info(tenant_token)")]
    sites = con.execute("SELECT created_by_token_id FROM site").fetchall()
    con.close()
    assert rows == [(tok, hashlib.sha256(token.encode()).hexdigest(), "b7c2")]
    assert "token" not in cols
    assert sites == [(tok,)]


MESH_BEFORE = "1b4cec221085"  # the revision before mesh networks (#343)


def _overlay_network(db: pathlib.Path) -> dict[str, str]:
    """A site network carrying an overlay's range, with a peer's `wt0` on
    it — the shape every overlay had before #343."""
    _alembic(db, "upgrade", MESH_BEFORE)
    ids = {k: uuid.uuid4().hex for k in ("user", "site", "network", "overlay", "host", "iface")}
    con = sqlite3.connect(db)
    _insert(con, "user", id=ids["user"], username="mesh-probe")
    _insert(con, "site", id=ids["site"], name="site-a", user_id=ids["user"], latitude=0.0, longitude=0.0)
    _insert(con, "network", id=ids["network"], site_id=ids["site"], user_id=ids["user"],
            subnet="100.64.0.0/10", gateway="100.64.0.1")
    _insert(con, "overlay", id=ids["overlay"], name="mesh-a", provider="probe", topology="mesh",
            network_id=ids["network"], user_id=ids["user"])
    _insert(con, "host", id=ids["host"], hostname="peer-a", user_id=ids["user"])
    _insert(con, "interface", id=ids["iface"], host_id=ids["host"], network_id=ids["network"],
            name="wt0", ip="100.64.0.5", addressing="static", user_id=ids["user"])
    con.commit()
    con.close()
    return ids


def test_overlay_network_becomes_a_mesh(tmp_path):
    db = tmp_path / "mesh.db"
    ids = _overlay_network(db)

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    net = con.execute("SELECT kind, site_id, gateway FROM network WHERE id = ?", (ids["network"],)).fetchone()
    ifaces = con.execute("SELECT id FROM interface WHERE network_id = ?", (ids["network"],)).fetchall()
    subnet = con.execute("SELECT subnet FROM overlay WHERE id = ?", (ids["overlay"],)).fetchone()[0]
    con.close()
    assert net == ("mesh", None, None)
    assert ifaces == [(ids["iface"],)]
    assert subnet == "100.64.0.0/10"


def test_overlay_network_with_a_vip_stays_a_site_network(tmp_path):
    db = tmp_path / "mesh-vip.db"
    ids = _overlay_network(db)
    con = sqlite3.connect(db)
    _insert(con, "vip", network_id=ids["network"], hostname="vip-a", ip="100.64.0.9", user_id=ids["user"])
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    net = con.execute("SELECT kind, site_id, gateway FROM network WHERE id = ?", (ids["network"],)).fetchone()
    vips = con.execute("SELECT count(*) FROM vip WHERE network_id = ?", (ids["network"],)).fetchone()[0]
    con.close()
    assert net == ("site", ids["site"], "100.64.0.1")
    assert vips == 1


def test_rebuilding_network_keeps_its_children(tmp_path):
    """Making `network.site_id` nullable rebuilds `network`: with foreign keys
    on, the DROP would cascade into its interfaces and reservations."""
    db = tmp_path / "network-rebuild.db"
    _alembic(db, "upgrade", MESH_BEFORE)
    user, site, net, host = (uuid.uuid4().hex for _ in range(4))
    con = sqlite3.connect(db)
    _insert(con, "user", id=user, username="rebuild-probe")
    _insert(con, "site", id=site, name="site-a", user_id=user, latitude=0.0, longitude=0.0)
    _insert(con, "network", id=net, site_id=site, user_id=user, subnet="10.20.0.0/24")
    _insert(con, "host", id=host, hostname="sw-core", user_id=user)
    _insert(con, "interface", host_id=host, network_id=net, name="eth0", ip="10.20.0.5",
            addressing="static", user_id=user)
    _insert(con, "ip_reservation", network_id=net, ip="10.20.0.9", note="printer", user_id=user)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    counts = {t: con.execute(f"SELECT count(*) FROM {t} WHERE network_id = ?", (net,)).fetchone()[0]
              for t in ("interface", "ip_reservation")}
    kind = con.execute("SELECT kind, site_id FROM network WHERE id = ?", (net,)).fetchone()
    con.close()
    assert counts == {"interface": 1, "ip_reservation": 1}
    assert kind == ("site", site)


def test_downgrade_drops_a_bond_whose_device_is_on_a_mesh(tmp_path):
    """Downgrading deletes mesh networks with their interfaces. A bond whose
    device row (`represents_bond_id`) is among them goes too, and its members
    are ungrouped — the bond's SET NULL, done by hand with foreign keys off —
    rather than left pointing at a bond with no device."""
    db = tmp_path / "mesh-downgrade.db"
    _alembic(db, "upgrade", "head")
    user, site, lan, mesh, host, bond, dev, m0, m1 = (uuid.uuid4().hex for _ in range(9))
    con = sqlite3.connect(db)
    _insert(con, "user", id=user, username="downgrade-probe")
    _insert(con, "site", id=site, name="site-a", user_id=user, latitude=0.0, longitude=0.0)
    _insert(con, "network", id=lan, site_id=site, user_id=user, subnet="10.20.0.0/24", kind="site")
    _insert(con, "network", id=mesh, site_id=None, user_id=user, subnet="100.64.0.0/10", kind="mesh")
    _insert(con, "host", id=host, hostname="vpn-a", user_id=user)
    _insert(con, "bond", id=bond, name="bond0", mode="active-backup", host_id=host, user_id=user)
    _insert(con, "interface", id=dev, host_id=host, network_id=mesh, name="bond0", ip="100.64.0.5",
            addressing="static", represents_bond_id=bond, user_id=user)
    for iid, name, order in ((m0, "eth0", 0), (m1, "eth1", 1)):
        _insert(con, "interface", id=iid, host_id=host, network_id=lan, name=name,
                addressing="none", bond_id=bond, bond_order=order, user_id=user)
    con.commit()
    con.close()

    _alembic(db, "downgrade", MESH_BEFORE)

    con = sqlite3.connect(db)
    bonds = con.execute("SELECT count(*) FROM bond WHERE id = ?", (bond,)).fetchone()[0]
    members = con.execute(
        "SELECT name, bond_id, bond_order FROM interface WHERE host_id = ? ORDER BY name", (host,)
    ).fetchall()
    con.close()
    assert bonds == 0
    assert members == [("eth0", None, None), ("eth1", None, None)]


def test_printed_number_copies_the_number(tmp_path):
    """#519: every port prints its number after the upgrade, so no panel
    changes, except an access point's intrinsic uplink, which has none.
    A switch's port 0 is an ordinary port (#135) and prints 0."""
    db = tmp_path / "populated.db"
    _alembic(db, "upgrade", "ae471d3c4e07")  # the revision before #519

    con = sqlite3.connect(db)
    user, site, sw, ap = (uuid.uuid4().hex for _ in range(4))
    _insert(con, "user", id=user, username="migration-probe")
    _insert(con, "site", id=site, name="A", user_id=user, latitude=0.0, longitude=0.0)
    _insert(con, "network_appliance", id=sw, site_id=site, user_id=user, name="sw-probe", kind="switch")
    _insert(con, "network_appliance", id=ap, site_id=site, user_id=user, name="ap-probe", kind="ap")
    ports = {}
    for appliance, number, role in ((sw, 0, "access"), (sw, 1, "access"), (sw, 5, "access"), (ap, 0, "uplink"), (ap, 1, "access")):
        pid = uuid.uuid4().hex
        ports[pid] = (appliance, number)
        _insert(con, "appliance_port", id=pid, appliance_id=appliance, user_id=user, number=number, role=role, poe=0)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    printed = {
        (ports[pid][0], ports[pid][1]): value
        for pid, value in con.execute("SELECT id, printed_number FROM appliance_port")
    }
    con.close()
    assert printed == {(sw, 0): 0, (sw, 1): 1, (sw, 5): 5, (ap, 0): None, (ap, 1): 1}


def test_number_prefix_starts_empty_and_its_numbers_go_with_it(tmp_path):
    """#636: no port has a prefix after the upgrade; going back, the numbers
    that had one are dropped, since two ports may share one."""
    db = tmp_path / "populated.db"
    _alembic(db, "upgrade", "c7f3a9e1d468")  # the revision before #636

    con = sqlite3.connect(db)
    user, site, sw = (uuid.uuid4().hex for _ in range(3))
    _insert(con, "user", id=user, username="migration-probe")
    _insert(con, "site", id=site, name="A", user_id=user)
    _insert(con, "network_appliance", id=sw, site_id=site, user_id=user, name="sw-probe", kind="switch")
    for number in (1, 2, 3):
        _insert(con, "appliance_port", appliance_id=sw, user_id=user, number=number, printed_number=number, poe=0)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "8620360f56fe")
    con = sqlite3.connect(db)
    rows = con.execute("SELECT number, number_prefix, printed_number FROM appliance_port ORDER BY number").fetchall()
    con.execute("UPDATE appliance_port SET number_prefix = '1/2/', printed_number = 1 WHERE number = 3")
    con.commit()
    con.close()
    assert rows == [(1, "", 1), (2, "", 2), (3, "", 3)]

    _alembic(db, "downgrade", "c7f3a9e1d468")
    con = sqlite3.connect(db)
    rows = con.execute("SELECT number, printed_number FROM appliance_port ORDER BY number").fetchall()
    con.close()
    assert rows == [(1, 1), (2, 2), (3, None)]


def test_an_access_point_from_before_the_uplink_port_upgrades(tmp_path):
    """#547: the data migration writes the columns of ITS time — the live
    model has ones later migrations add."""
    db = tmp_path / "old-ap.db"
    _alembic(db, "upgrade", "0a9542be5150")  # the revision before it

    con = sqlite3.connect(db)
    user, site, ap, ready, sw = (uuid.uuid4().hex for _ in range(5))
    _insert(con, "user", id=user, username="ap-probe")
    _insert(con, "site", id=site, name="A", user_id=user, latitude=0.0, longitude=0.0)
    for id_, kind in ((ap, "ap"), (ready, "ap"), (sw, "switch")):
        _insert(con, "network_appliance", id=id_, site_id=site, user_id=user, name=f"{kind}-{id_[:4]}", kind=kind)
    _insert(con, "appliance_port", appliance_id=ready, user_id=user, number=0, label="Uplink", role="uplink")
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    rows = con.execute(
        "SELECT appliance_id, number, label, role, printed_number, user_id FROM appliance_port"
    ).fetchall()
    con.close()
    assert sorted(rows) == sorted((a, 0, "Uplink", "uplink", None, user) for a in (ap, ready))


_KILLED_UPGRADE = """
import os, sys
from sqlalchemy import event
from dependencies import engine
left = [int(sys.argv[1])]
@event.listens_for(engine, "after_cursor_execute")
def _(conn, cursor, statement, *a):
    if statement.lstrip().upper().startswith(("CREATE", "ALTER", "DROP", "INSERT", "UPDATE")):
        left[0] -= 1
        if left[0] == 0:
            os._exit(9)  # like a kill: no rollback, no cleanup
from alembic import command
from alembic.config import Config
command.upgrade(Config("alembic.ini"), "head")
"""


def test_an_upgrade_killed_halfway_completes_at_the_next_start(tmp_path):
    """#546: applied whole or not at all. `BEFORE` → head, killed after its
    n-th statement, then started again."""
    base = tmp_path / "base.db"
    _alembic(base, "upgrade", BEFORE)
    for n in (2, 9, 40):
        db = tmp_path / f"killed-{n}.db"
        db.write_bytes(base.read_bytes())
        env = {**os.environ, "DATABASE_FILE": str(db)}
        env.pop("DATABASE_URL", None)
        killed = subprocess.run(
            [sys.executable, "-c", _KILLED_UPGRADE, str(n)], cwd=BACKEND, env=env, capture_output=True
        )
        assert killed.returncode == 9, killed.stderr.decode()
        _alembic(db, "upgrade", "head")
        con = sqlite3.connect(db)
        assert con.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        con.close()


def test_a_stored_infinite_bandwidth_is_dropped(tmp_path):
    """#548: it made every export fail."""
    db = tmp_path / "infinite.db"
    _alembic(db, "upgrade", "22043c298fbf")
    con = sqlite3.connect(db)
    user = uuid.uuid4().hex
    _insert(con, "user", id=user, username="inf-probe")
    _insert(
        con, "site", name="A", user_id=user, latitude=0.0, longitude=0.0,
        download_mbps=float("inf"), upload_mbps=100.0,
    )
    con.commit()
    con.close()
    _alembic(db, "upgrade", "head")
    con = sqlite3.connect(db)
    assert con.execute("SELECT download_mbps, upload_mbps FROM site").fetchall() == [(None, 100.0)]
    con.close()


def test_the_site_position_becomes_optional_and_back(tmp_path):
    """#572: rebuilding `site` keeps its children and its partial unique
    indexes, both ways; the downgrade puts a site without a position at 0,0."""
    db = tmp_path / "position.db"
    _alembic(db, "upgrade", "c4e8a1f7d203")
    con = sqlite3.connect(db)
    user, placed, unplaced = (uuid.uuid4().hex for _ in range(3))
    _insert(con, "user", id=user, username="position-probe")
    _insert(con, "site", id=placed, name="A", user_id=user, latitude=45.0, longitude=9.0)
    _insert(con, "network", site_id=placed, user_id=user, subnet="10.20.0.0/24")

    def state():
        return (
            dict(con.execute("SELECT name, latitude || ',' || longitude FROM site").fetchall()),
            con.execute("SELECT count(*) FROM network WHERE site_id = ?", [placed]).fetchone()[0],
            sorted(con.execute("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'site'"
                               " AND sql IS NOT NULL").fetchall()),
        )

    con.commit()
    before = state()
    assert any("WHERE" in sql for _, sql in before[2])
    con.close()

    _alembic(db, "upgrade", "head")
    con = sqlite3.connect(db)
    assert state() == before
    _insert(con, "site", id=unplaced, name="B", user_id=user, latitude=None, longitude=None)
    con.commit()
    con.close()

    _alembic(db, "downgrade", "c4e8a1f7d203")
    con = sqlite3.connect(db)
    assert state() == ({"A": "45.0,9.0", "B": "0.0,0.0"}, 1, before[2])
    con.close()


def test_a_networks_wifi_becomes_a_set_and_back(tmp_path):
    """#576: every link is carried over, `network` keeps its children and its
    partial unique index both ways; the downgrade keeps one Wi-Fi per network
    and takes off the air an interface on another."""
    db = tmp_path / "network-wifis.db"
    _alembic(db, "upgrade", "b3d7e9a15c42")
    con = sqlite3.connect(db)
    user, site, host, ap = (uuid.uuid4().hex for _ in range(4))
    home, guest, lan, iot, wired, nic = (uuid.uuid4().hex for _ in range(6))
    _insert(con, "user", id=user, username="wifi-probe")
    _insert(con, "site", id=site, name="site-a", user_id=user)
    _insert(con, "wifi", id=home, ssid="a-home", user_id=user)
    _insert(con, "wifi", id=guest, ssid="b-guest", user_id=user)
    for net, subnet, wifi in ((lan, "10.20.0.0/24", home), (iot, "10.20.1.0/24", home), (wired, "10.20.2.0/24", None)):
        _insert(con, "network", id=net, site_id=site, user_id=user, subnet=subnet, wifi_id=wifi)
    _insert(con, "ip_reservation", network_id=lan, ip="10.20.0.9", note="printer", user_id=user)
    _insert(con, "host", id=host, hostname="laptop-01", user_id=user)
    _insert(con, "network_appliance", id=ap, site_id=site, user_id=user, name="ap-hall", kind="ap")
    _insert(con, "interface", id=nic, host_id=host, network_id=lan, wifi_id=home, name="wlan0",
            addressing="dhcp", user_id=user)
    _insert(con, "interface_wifi_ap", interface_id=nic, appliance_id=ap)

    def indexes():
        return sorted(con.execute("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'network'"
                                  " AND sql IS NOT NULL AND name NOT IN ('ix_network_wifi_id', 'ix_network_way_out_id',"
                                  " 'ix_network_cloud_network_id')").fetchall())

    def children():
        return [con.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
                for t in ("network", "interface", "ip_reservation", "interface_wifi_ap")]

    con.commit()
    before = indexes()
    assert any("WHERE" in sql for _, sql in before)
    con.close()

    _alembic(db, "upgrade", "head")
    con = sqlite3.connect(db)
    assert set(con.execute("SELECT network_id, wifi_id FROM network_wifi")) == {(lan, home), (iot, home)}
    assert "wifi_id" not in {c[1] for c in con.execute("PRAGMA table_info(network)")}
    # #724 dropped this one since.
    assert indexes() == [i for i in before if i[0] != "uq_network_personal_subnet"]
    assert children() == [3, 1, 1, 1]
    # a second Wi-Fi, and the interface moves to it
    _insert(con, "network_wifi", network_id=lan, wifi_id=guest)
    con.execute("UPDATE interface SET wifi_id = ?", [guest])
    con.commit()
    con.close()

    _alembic(db, "downgrade", "b3d7e9a15c42")
    con = sqlite3.connect(db)
    assert dict(con.execute("SELECT id, wifi_id FROM network")) == {lan: home, iot: home, wired: None}
    assert con.execute("SELECT wifi_id FROM interface").fetchone() == (None,)
    assert (indexes(), children()) == (before, [3, 1, 1, 0])
    assert "network_wifi" not in {r[0] for r in con.execute("SELECT name FROM sqlite_master")}
    con.close()


def test_two_hosts_may_share_a_hostname_after_the_upgrade(tmp_path):
    """#656: only the two unique indexes on the hostname go; the hosts, what
    hangs on them and the other indexes stay. The way back works as long as
    no hostname is there twice."""
    db = tmp_path / "hostnames.db"
    _alembic(db, "upgrade", "0006aa76b710")
    con = sqlite3.connect(db)
    user, host = uuid.uuid4().hex, uuid.uuid4().hex
    _insert(con, "user", id=user, username="hostname-probe")
    _insert(con, "host", id=host, hostname="web", user_id=user)
    _insert(con, "interface", host_id=host, name="eth0", addressing="none", user_id=user)

    def indexes():
        return dict(con.execute("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'host'"
                                " AND sql IS NOT NULL").fetchall())

    con.commit()
    before = indexes()
    unique = {"uq_host_personal_hostname", "uq_host_tenant_hostname"}
    assert unique <= set(before)
    con.close()

    _alembic(db, "upgrade", "head")
    con = sqlite3.connect(db)
    assert indexes() == {name: sql for name, sql in before.items() if name not in unique}
    assert con.execute("SELECT count(*) FROM interface WHERE host_id = ?", [host]).fetchone() == (1,)
    con.close()

    _alembic(db, "downgrade", "0006aa76b710")
    con = sqlite3.connect(db)
    assert indexes() == before
    assert con.execute("SELECT hostname FROM host").fetchall() == [("web",)]
    con.close()


def test_a_shared_email_goes_to_the_oldest_account(tmp_path):
    """#612: nobody loses the address they typed; one account holds the key."""
    db = tmp_path / "ipmaze.db"
    _alembic(db, "upgrade", "d4a6f2b81e73")
    with sqlite3.connect(db) as con:
        for name, email, password, day in (
            ("young", "Team@example.com", "x", 3),
            ("old", "team@example.com", "x", 2),
            ("sso", "team@example.com", None, 1),
            ("alone", "alone@example.com", "x", 1),
            ("ascii", "user@xn--bcher-kva.example", "x", 2),
            ("unicode", "user@bücher.example", "x", 1),
            ("padded", " Pad@example.com ", "x", 1),
            ("none", None, "x", 1),
        ):
            _insert(con, "user", username=name, email=email, password_hash=password,
                    created_at=f"2026-01-0{day} 00:00:00.000000")
    _alembic(db, "upgrade", "a7d2c5e81f36")
    with sqlite3.connect(db) as con:
        rows = {n: (e, k) for n, e, k in con.execute("SELECT username, email, email_key FROM user")}
    assert rows == {
        "young": ("Team@example.com", None),
        "old": ("team@example.com", "team@example.com"),
        "sso": ("team@example.com", None),
        "alone": ("alone@example.com", "alone@example.com"),
        "ascii": ("user@xn--bcher-kva.example", None),
        "unicode": ("user@bücher.example", "user@xn--bcher-kva.example"),
        "padded": (" Pad@example.com ", "pad@example.com"),
        "none": (None, None),
    }
    _alembic(db, "downgrade", "d4a6f2b81e73")
def test_a_poe_port_keeps_poe_with_no_standard(tmp_path):
    """#583: what a port supplies was a yes / no; the yes stays, its standard
    not recorded, and going back loses only the standard."""
    db = tmp_path / "poe.db"
    _alembic(db, "upgrade", "684b393df751")
    con = sqlite3.connect(db)
    user, site, sw = (uuid.uuid4().hex for _ in range(3))
    _insert(con, "user", id=user, username="migration-probe")
    _insert(con, "site", id=site, name="A", user_id=user)
    _insert(con, "network_appliance", id=sw, site_id=site, user_id=user, name="sw-probe", kind="switch")
    _insert(con, "appliance_port", appliance_id=sw, number=1, poe=1)
    _insert(con, "appliance_port", appliance_id=sw, number=2, poe=0)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "1299909385ef")
    con = sqlite3.connect(db)
    rows = con.execute("SELECT number, poe, poe_standard FROM appliance_port ORDER BY number").fetchall()
    con.execute("UPDATE appliance_port SET poe_standard = 'at' WHERE number = 1")
    con.commit()
    con.close()
    assert rows == [(1, 1, None), (2, 0, None)]

    _alembic(db, "downgrade", "684b393df751")
    con = sqlite3.connect(db)
    rows = con.execute("SELECT number, poe FROM appliance_port ORDER BY number").fetchall()
    con.close()
    assert rows == [(1, 1), (2, 0)]


def test_a_port_starts_with_no_vlan_recorded(tmp_path):
    """#632: nothing is filled in, and going back loses only the two columns."""
    db = tmp_path / "vlans.db"
    _alembic(db, "upgrade", "a6e2d4b8c057")
    con = sqlite3.connect(db)
    user, site, sw = (uuid.uuid4().hex for _ in range(3))
    _insert(con, "user", id=user, username="migration-probe")
    _insert(con, "site", id=site, name="A", user_id=user)
    _insert(con, "network_appliance", id=sw, site_id=site, user_id=user, name="sw-probe", kind="switch")
    _insert(con, "appliance_port", appliance_id=sw, number=1, label="lan", speed="1G", poe=1, role="uplink")
    con.commit()
    con.close()

    _alembic(db, "upgrade", "c4e19a7d3b62")
    con = sqlite3.connect(db)
    kept = "SELECT number, label, speed, poe, role FROM appliance_port"
    before = con.execute(kept).fetchall()
    assert con.execute("SELECT untagged_vlan, tagged_vlans FROM appliance_port").fetchall() == [(None, None)]
    con.execute("UPDATE appliance_port SET untagged_vlan = 10, tagged_vlans = '20-30'")
    con.commit()
    con.close()
    assert before == [(1, "lan", "1G", 1, "uplink")]

    _alembic(db, "downgrade", "a6e2d4b8c057")
    con = sqlite3.connect(db)
    assert con.execute(kept).fetchall() == before
    con.close()


def test_no_port_is_disabled_after_the_upgrade(tmp_path):
    """#707: and going back loses only the column."""
    db = tmp_path / "disabled.db"
    _alembic(db, "upgrade", "afd2b8622ab7")
    con = sqlite3.connect(db)
    user, site, sw = (uuid.uuid4().hex for _ in range(3))
    _insert(con, "user", id=user, username="migration-probe")
    _insert(con, "site", id=site, name="A", user_id=user)
    _insert(con, "network_appliance", id=sw, site_id=site, user_id=user, name="sw-probe", kind="switch")
    _insert(con, "appliance_port", appliance_id=sw, number=1, label="lan", speed="1G", poe=1, role="uplink")
    con.commit()
    con.close()

    _alembic(db, "upgrade", "96fbd1ef4a2d")
    con = sqlite3.connect(db)
    kept = "SELECT number, label, speed, poe, role FROM appliance_port"
    assert con.execute(kept).fetchall() == [(1, "lan", "1G", 1, "uplink")]
    assert con.execute("SELECT disabled FROM appliance_port").fetchall() == [(0,)]
    con.execute("UPDATE appliance_port SET disabled = 1")
    con.commit()
    con.close()

    _alembic(db, "downgrade", "afd2b8622ab7")
    con = sqlite3.connect(db)
    assert con.execute(kept).fetchall() == [(1, "lan", "1G", 1, "uplink")]
    con.close()


def test_an_internet_line_on_an_interface_and_back(tmp_path):
    """#597: a port's line survives both ways; a line has exactly one of the
    port and the interface; the downgrade drops only the interface's."""
    db = tmp_path / "uplink-interface.db"
    _alembic(db, "upgrade", "a74ac0de9d32")
    con = sqlite3.connect(db)
    user, site, gw, port, host, nic, line, vm_line = (uuid.uuid4().hex for _ in range(8))
    _insert(con, "user", id=user, username="uplink-probe")
    _insert(con, "site", id=site, name="site-a", user_id=user)
    _insert(con, "network_appliance", id=gw, site_id=site, user_id=user, name="gw-a", kind="router")
    _insert(con, "appliance_port", id=port, appliance_id=gw, number=1, role="wan", user_id=user)
    _insert(con, "uplink", id=line, port_id=port, kind="fiber", role="primary", carrier="ISP One", user_id=user)
    _insert(con, "host", id=host, hostname="fw-a", user_id=user)
    _insert(con, "interface", id=nic, host_id=host, name="wan0", addressing="none", user_id=user)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")
    con = sqlite3.connect(db)
    assert con.execute("SELECT id, port_id, interface_id, carrier FROM uplink").fetchall() == [(line, port, None, "ISP One")]
    _insert(con, "uplink", id=vm_line, interface_id=nic, kind="dsl", role="failover", user_id=user)
    con.commit()
    for both_or_neither in ({"port_id": port, "interface_id": nic}, {}):
        with pytest.raises(sqlite3.IntegrityError, match="CHECK"):
            _insert(con, "uplink", kind="dsl", role="primary", user_id=user, **both_or_neither)
    con.rollback()
    con.close()

    _alembic(db, "downgrade", "a74ac0de9d32")
    con = sqlite3.connect(db)
    assert con.execute("SELECT id, port_id, carrier FROM uplink").fetchall() == [(line, port, "ISP One")]
    assert "interface_id" not in {c[1] for c in con.execute("PRAGMA table_info(uplink)")}
    con.close()


BEFORE_PUBLIC_ADDRESSES = "e7c1b4d95a20"


def _old_addresses(con) -> dict:
    """One site per case, each `site value + the values of its lines`. Returns
    the rows by name."""
    rows = {"user": uuid.uuid4().hex}
    _insert(con, "user", id=rows["user"], username="address-probe")
    cases = {
        "host-bits": ("198.51.100.25/30", []),
        "ipv6": ("2001:DB8:0::/48", []),
        "private": ("10.0.0.1", []),
        "words": ("not-an-address", ["ask the carrier"]),
        "equal": ("198.51.100.25", ["198.51.100.25"]),
        "holding": ("198.51.100.24/29", ["198.51.100.25"]),
        "inside": ("198.51.100.26", ["198.51.100.24/29"]),
        "two-lines": ("198.51.100.24/29", ["198.51.100.25", "198.51.100.26"]),
        "nested": ("198.51.100.0/24", ["198.51.100.0/25"]),
        "beside": ("192.0.2.25/30", ["192.0.2.26"]),
        "both": ("198.51.100.25/30", ["198.51.100.30/29"]),
        "none": (None, [None]),
    }
    for name, (value, lines) in cases.items():
        site = rows[name] = uuid.uuid4().hex
        _insert(con, "site", id=site, name=name, public_subnet=value, user_id=rows["user"])
        gw = uuid.uuid4().hex
        _insert(con, "network_appliance", id=gw, site_id=site, user_id=rows["user"], name=f"gw-{name}", kind="router")
        for n, address in enumerate(lines, 1):
            port, line = uuid.uuid4().hex, uuid.uuid4().hex
            rows[f"{name}/{n}"] = line
            _insert(con, "appliance_port", id=port, appliance_id=gw, number=n, role="wan", user_id=rows["user"])
            _insert(con, "uplink", id=line, port_id=port, kind="fiber", role="primary", public_address=address, user_id=rows["user"])
    # a router that runs as a VM: its line is at the site of its networks
    site, net, host, wan, lan, line = (uuid.uuid4().hex for _ in range(6))
    rows |= {"vm": site, "vm/1": line}
    _insert(con, "site", id=site, name="vm", public_subnet="203.0.113.8/29", user_id=rows["user"])
    _insert(con, "network", id=net, site_id=site, subnet="10.20.0.0/24", kind="site", user_id=rows["user"])
    _insert(con, "host", id=host, hostname="fw-a", role="router", user_id=rows["user"])
    _insert(con, "interface", id=wan, host_id=host, name="wan0", addressing="none", user_id=rows["user"])
    _insert(con, "interface", id=lan, host_id=host, name="lan0", addressing="none", network_id=net, user_id=rows["user"])
    _insert(con, "uplink", id=line, interface_id=wan, kind="fiber", role="primary", public_address="203.0.113.10", user_id=rows["user"])
    con.commit()
    return rows


def _moved(con, rows) -> dict[str, list[str]]:
    """What each site and line of `rows` has now, by its name there."""
    name_of, out = {v: k for k, v in rows.items()}, {}
    for site, line, address in con.execute("SELECT site_id, uplink_id, address FROM public_address ORDER BY address"):
        out.setdefault(name_of[site or line], []).append(address)
    return out


def _old_values(con) -> tuple[dict, dict]:
    return (dict(con.execute("SELECT id, public_subnet FROM site")), dict(con.execute("SELECT id, public_address FROM uplink")))


def _said(con, rows) -> dict[str, set[str]]:
    """What the old columns of each site and its lines say, subnet by subnet
    and IP by IP."""
    values, out = {k: v for part in _old_values(con) for k, v in part.items()}, {}
    for name, row in rows.items():
        if value := values.get(row):
            out.setdefault(name.split("/")[0], set()).update(split_public_address(value) or [value])
    return out


def test_public_addresses_are_all_carried_over(tmp_path):
    """#610: each old value is on its line or its site afterwards, the version
    still running reads the old ones and can't change them, and back."""
    db = tmp_path / "public-address.db"
    _alembic(db, "upgrade", BEFORE_PUBLIC_ADDRESSES)
    con = sqlite3.connect(db)
    rows = _old_addresses(con)
    before, said = _old_values(con), _said(con, rows)
    con.close()

    _alembic(db, "upgrade", "head")
    con = sqlite3.connect(db)
    moved = {
        "host-bits": ["198.51.100.24/30", "198.51.100.25"],
        "ipv6": ["2001:db8::/48"],
        "private": ["10.0.0.1"],
        "words": ["not-an-address"], "words/1": ["ask the carrier"],
        "equal/1": ["198.51.100.25"],
        "holding/1": ["198.51.100.24/29", "198.51.100.25"],
        "inside/1": ["198.51.100.24/29", "198.51.100.26"],
        "two-lines": ["198.51.100.24/29"], "two-lines/1": ["198.51.100.25"], "two-lines/2": ["198.51.100.26"],
        "nested/1": ["198.51.100.0/24", "198.51.100.0/25"],
        "beside/1": ["192.0.2.24/30", "192.0.2.25", "192.0.2.26"],
        "both/1": ["198.51.100.24/29", "198.51.100.24/30", "198.51.100.25", "198.51.100.30"],
        "vm": ["203.0.113.8/29"], "vm/1": ["203.0.113.10"],
    }
    # the line of the VM holds the site's subnet around its address
    moved["vm/1"] = ["203.0.113.10", *moved.pop("vm")]
    assert _moved(con, rows) == moved
    assert con.execute("SELECT DISTINCT user_id, tenant_id, interface_id, vip_id FROM public_address").fetchall() == [
        (rows["user"], None, None, None)]
    # the version before reads and exports what it did; a save that leaves an
    # address alone passes, one that changes, removes or adds one is refused
    assert _old_values(con) == before
    for table, column in (("site", "public_subnet"), ("uplink", "public_address")):
        con.execute(f"UPDATE {table} SET updated_at = updated_at, {column} = {column}")
        for value in ("'198.51.100.99'", "NULL"):
            with pytest.raises(sqlite3.IntegrityError, match="retired"):
                con.execute(f"UPDATE {table} SET {column} = {value} WHERE {column} IS NOT NULL")
    _insert(con, "site", id=uuid.uuid4().hex, name="new", user_id=rows["user"])
    with pytest.raises(sqlite3.IntegrityError, match="retired"):
        _insert(con, "site", id=uuid.uuid4().hex, name="new-too", public_subnet="198.51.100.99", user_id=rows["user"])
    con.rollback()
    con.close()
    _alembic(db, "check")

    _alembic(db, "downgrade", BEFORE_PUBLIC_ADDRESSES)
    con = sqlite3.connect(db)
    sites, lines = _old_values(con)
    assert (sites[rows["host-bits"]], sites[rows["words"]], sites[rows["none"]]) == ("198.51.100.25/30", "not-an-address", None)
    assert (lines[rows["equal/1"]], lines[rows["words/1"]]) == ("198.51.100.25", "ask the carrier")
    # the site's subnet and the IP of its line are two values again
    assert (sites[rows["holding"]], lines[rows["holding/1"]]) == ("198.51.100.24/29", "198.51.100.25")
    assert (sites[rows["vm"]], lines[rows["vm/1"]]) == ("203.0.113.8/29", "203.0.113.10")
    assert (sites[rows["nested"]], lines[rows["nested/1"]]) == ("198.51.100.0/24", "198.51.100.0/25")
    assert (sites[rows["beside"]], lines[rows["beside/1"]]) == ("192.0.2.25/30", "192.0.2.26")
    # nothing the old columns could say is missing, and no copy is left
    assert _said(con, rows) == said
    assert not con.execute("SELECT 1 FROM sqlite_master WHERE name IN ('site', 'uplink') AND sql LIKE '%_was%'").fetchall()
    con.close()
    # and up again: nothing the upgrade had moved is missing
    _alembic(db, "upgrade", "head")
    con = sqlite3.connect(db)
    assert {k: sorted(v) for k, v in _moved(con, rows).items()} == {k: sorted(v) for k, v in moved.items()}
    con.close()


def test_a_public_address_that_would_be_lost_stops_the_upgrade(tmp_path):
    """#610: the values are read back before the upgrade is done."""
    db = tmp_path / "public-address-lost.db"
    _alembic(db, "upgrade", BEFORE_PUBLIC_ADDRESSES)
    con = sqlite3.connect(db)
    _old_addresses(con)
    before = _old_values(con)
    con.close()

    # an upgrade that writes one row less than it read
    script = (
        "import sqlalchemy as sa\n"
        "from alembic import command, op\n"
        "from alembic.config import Config\n"
        "write = op.bulk_insert\n"
        "op.bulk_insert = lambda table, rows, **kw: write(table, rows[1:] if table.name == 'public_address' else rows, **kw)\n"
        "command.upgrade(Config('alembic.ini'), 'head')\n"
    )
    env = {**os.environ, "DATABASE_FILE": str(db)}
    env.pop("DATABASE_URL", None)
    r = subprocess.run([sys.executable, "-c", script], cwd=BACKEND, env=env, capture_output=True, text=True)
    assert r.returncode != 0
    assert "1 public addresses were not carried over" in r.stderr, r.stderr[-2000:]
    con = sqlite3.connect(db)
    assert _old_values(con) == before
    assert con.execute("SELECT version_num FROM alembic_version").fetchall() == [(BEFORE_PUBLIC_ADDRESSES,)]
    assert con.execute("SELECT count(*) FROM sqlite_master WHERE name = 'public_address'").fetchone() == (0,)
    con.close()


def test_an_access_point_keeps_everything_around_the_wireless_uplink(tmp_path):
    """#580: the new self-reference rebuilds `network_appliance`; its ports
    stay, and nothing is uplinked over the air until someone says so."""
    db = tmp_path / "air.db"
    _alembic(db, "upgrade", "1299909385ef")
    con = sqlite3.connect(db)
    user, site, ap = (uuid.uuid4().hex for _ in range(3))
    _insert(con, "user", id=user, username="migration-probe")
    _insert(con, "site", id=site, name="A", user_id=user)
    _insert(con, "network_appliance", id=ap, site_id=site, user_id=user, name="ap-probe", kind="ap")
    _insert(con, "appliance_port", appliance_id=ap, number=0)
    con.commit()
    con.close()

    for step, target in (("upgrade", "a74ac0de9d32"), ("downgrade", "1299909385ef")):
        _alembic(db, step, target)
        con = sqlite3.connect(db)
        assert con.execute("SELECT name FROM network_appliance").fetchall() == [("ap-probe",)]
        assert con.execute("SELECT number FROM appliance_port").fetchall() == [(0,)]
        if step == "upgrade":
            assert con.execute("SELECT wireless_uplink_id FROM network_appliance").fetchall() == [(None,)]
        con.close()


def test_a_router_host_keeps_everything_but_its_role(tmp_path):
    """#584: from a database a preview build already ran. The host role
    `router` goes; the host, its line and its public addresses stay, and so
    does every appliance, physical until someone says otherwise."""
    db = tmp_path / "virtual.db"
    _alembic(db, "upgrade", "c5d9e3a1f784")
    con = sqlite3.connect(db)
    ids = {k: uuid.uuid4().hex for k in (
        "user", "site", "net", "gw", "port", "fw", "nas", "nic", "vip", "line", "own", "shared", "spare")}
    user = {"user_id": ids["user"]}
    _insert(con, "user", id=ids["user"], username="virtual-probe")
    _insert(con, "site", id=ids["site"], name="site-a", **user)
    _insert(con, "network", id=ids["net"], site_id=ids["site"], subnet="10.20.0.0/24", **user)
    _insert(con, "network_appliance", id=ids["gw"], site_id=ids["site"], name="gw-a", kind="router", **user)
    _insert(con, "appliance_port", id=ids["port"], appliance_id=ids["gw"], number=1, role="wan", label="WAN", **user)
    _insert(con, "appliance_address", network_id=ids["net"], ip="10.20.0.1", appliance_id=ids["gw"], port_id=ids["port"])
    _insert(con, "host", id=ids["fw"], hostname="fw-a", role="router", **user)
    _insert(con, "host", id=ids["nas"], hostname="nas-a", role="storage", **user)
    _insert(con, "interface", id=ids["nic"], host_id=ids["fw"], name="wan0", addressing="none", **user)
    _insert(con, "vip", id=ids["vip"], network_id=ids["net"], ip="10.20.0.9", **user)
    _insert(con, "uplink", id=ids["line"], interface_id=ids["nic"], kind="fiber", role="primary", **user)
    places = {"own": {"uplink_id": ids["line"], "interface_id": ids["nic"]},
              "shared": {"uplink_id": ids["line"], "vip_id": ids["vip"]},
              "spare": {"site_id": ids["site"]}}
    for n, (name, place) in enumerate(places.items(), start=10):
        _insert(con, "public_address", id=ids[name], address=f"203.0.113.{n}", **place, **user)
    con.commit()

    def kept(con):
        return (
            con.execute("SELECT id, interface_id, kind FROM uplink").fetchall(),
            sorted(con.execute("SELECT id, site_id, uplink_id, interface_id, vip_id FROM public_address"),
                   key=lambda row: row[0]),
            con.execute("SELECT network_id, ip, appliance_id, port_id FROM appliance_address").fetchall(),
            con.execute("SELECT id, label, role FROM appliance_port").fetchall(),
        )
    before = kept(con)
    con.close()

    _alembic(db, "upgrade", "head")
    _alembic(db, "check")
    con = sqlite3.connect(db)
    assert kept(con) == before
    assert dict(con.execute("SELECT hostname, role FROM host")) == {"fw-a": None, "nas-a": "storage"}
    assert con.execute("SELECT virtual, parent_host_id FROM network_appliance").fetchall() == [(0, None)]
    assert con.execute("PRAGMA foreign_key_check").fetchall() == []
    con.execute("PRAGMA foreign_keys = ON")
    _insert(con, "appliance_parent", appliance_id=ids["gw"], host_id=ids["nas"])
    _insert(con, "appliance_port_bridge", port_id=ids["port"], bridge_interface_id=ids["nic"])
    con.execute("UPDATE public_address SET port_id = ? WHERE id = ?", (ids["port"], ids["spare"]))
    con.commit()
    # Still one place, and now one holder of three.
    for broken in ("port_id = '%s'" % ids["port"], "site_id = '%s'" % ids["site"]):
        for name in ("own", "shared"):
            with pytest.raises(sqlite3.IntegrityError, match="CHECK"):
                con.execute(f"UPDATE public_address SET {broken} WHERE id = ?", (ids[name],))
            con.rollback()
    con.execute("PRAGMA foreign_keys = ON")
    # What the version before deletes takes the new rows with it.
    con.execute("DELETE FROM host WHERE id = ?", (ids["nas"],))
    assert con.execute("SELECT count(*) FROM appliance_parent").fetchone() == (0,)
    con.commit()
    con.close()

    _alembic(db, "downgrade", "c5d9e3a1f784")
    con = sqlite3.connect(db)
    assert kept(con) == before
    with pytest.raises(sqlite3.IntegrityError, match="CHECK"):
        con.execute("UPDATE public_address SET vip_id = ? WHERE id = ?", (ids["vip"], ids["own"]))
    con.close()


def test_a_vip_from_before_the_external_tag_belongs_to_nobody(tmp_path):
    """#650: the VIPs already there carry no tag, so no script takes one
    typed by a person for its own; their public address stays on them."""
    db = tmp_path / "vip-tag.db"
    _alembic(db, "upgrade", "a1faca1ccde3")
    con = sqlite3.connect(db)
    user, site, net, vip = (uuid.uuid4().hex for _ in range(4))
    _insert(con, "user", id=user, username="migration-probe")
    _insert(con, "site", id=site, name="A", user_id=user)
    _insert(con, "network", id=net, site_id=site, user_id=user, subnet="10.20.0.0/24")
    _insert(con, "vip", id=vip, network_id=net, user_id=user, hostname="vip-a", ip="10.20.0.9")
    _insert(con, "public_address", site_id=site, vip_id=vip, user_id=user, address="203.0.113.9")
    con.commit()
    con.close()

    for step, target in (("upgrade", "a33387aa9302"), ("downgrade", "a1faca1ccde3")):
        _alembic(db, step, target)
        con = sqlite3.connect(db)
        assert con.execute("SELECT id, network_id, hostname, ip FROM vip").fetchall() == [(vip, net, "vip-a", "10.20.0.9")]
        assert con.execute("SELECT vip_id, address FROM public_address").fetchall() == [(vip, "203.0.113.9")]
        if step == "upgrade":
            assert con.execute("SELECT external_source, external_id FROM vip").fetchall() == [(None, None)]
        con.close()


def _everything(db: pathlib.Path) -> dict[str, list]:
    con = sqlite3.connect(db)
    tables = [name for (name,) in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
    rows = {t: sorted(con.execute(f'SELECT * FROM "{t}"').fetchall(), key=repr) for t in tables}
    con.close()
    return rows


def test_issued_recovery_codes_keep_working(tmp_path):
    """The stored hash changes, the printed codes don't: each still works,
    once, and nothing else in the database moves."""
    db = tmp_path / "recovery.db"
    _alembic(db, "upgrade", "a33387aa9302")
    codes = ["abcde-fghjk", "mnpqr-stuvw", "xyz23-45678"]
    old = [hashlib.sha256(c.replace("-", "").encode()).hexdigest() for c in codes]
    con = sqlite3.connect(db)
    enrolled, spent, without = (uuid.uuid4().hex for _ in range(3))
    _insert(con, "user", id=enrolled, username="a", mfa_enabled=1, mfa_secret="S", mfa_recovery_codes=json.dumps(old))
    _insert(con, "user", id=spent, username="b", mfa_enabled=1, mfa_secret="T", mfa_recovery_codes="[]")
    _insert(con, "user", id=without, username="c")
    _insert(con, "site", name="A", user_id=enrolled)
    con.commit()
    con.close()
    before = _everything(db)

    _alembic(db, "upgrade", "9487c80cd054")
    con = sqlite3.connect(db)
    stored = dict(con.execute("SELECT id, mfa_recovery_codes FROM user"))
    assert (stored[spent], stored[without]) == ("[]", None)
    raw = stored[enrolled]
    assert not any(digest in raw for digest in old)
    left = raw
    for code in codes:
        left = mfa.consume_recovery_code(left, code)
        assert left is not None
        assert mfa.consume_recovery_code(left, code) is None
    assert left == "[]"

    # Everything but that one value and the version is as it was.
    con.execute("UPDATE user SET mfa_recovery_codes = ? WHERE id = ?", (json.dumps(old), enrolled))
    con.commit()
    con.close()
    after = _everything(db)
    assert {t for t in before if before[t] != after[t]} == {"alembic_version"}


def test_going_back_and_forth_keeps_the_recovery_codes(tmp_path):
    """A hash can't be turned back, so a downgrade leaves the list alone and
    the next upgrade finds it as it was."""
    db = tmp_path / "recovery-back.db"
    _alembic(db, "upgrade", "a33387aa9302")
    con = sqlite3.connect(db)
    digest = hashlib.sha256(b"abcdefghjk").hexdigest()
    _insert(con, "user", username="a", mfa_recovery_codes=json.dumps([digest]))
    con.commit()
    con.close()
    _alembic(db, "upgrade", "head")
    converted = _everything(db)
    _alembic(db, "downgrade", "a33387aa9302")
    _alembic(db, "upgrade", "head")
    assert _everything(db) == converted


def test_a_conversion_of_recovery_codes_killed_halfway_changes_nothing(tmp_path):
    db = tmp_path / "recovery-killed.db"
    _alembic(db, "upgrade", "a33387aa9302")
    con = sqlite3.connect(db)
    for name in ("a", "b"):
        digest = hashlib.sha256(name.encode()).hexdigest()
        _insert(con, "user", username=name, mfa_recovery_codes=json.dumps([digest]))
    con.commit()
    con.close()
    before = _everything(db)
    env = {**os.environ, "DATABASE_FILE": str(db)}
    env.pop("DATABASE_URL", None)
    killed = subprocess.run(
        [sys.executable, "-c", _KILLED_UPGRADE, "1"], cwd=BACKEND, env=env, capture_output=True
    )
    assert killed.returncode == 9, killed.stderr.decode()
    assert _everything(db) == before
    _alembic(db, "upgrade", "head")
    con = sqlite3.connect(db)
    stored = dict(con.execute("SELECT username, mfa_recovery_codes FROM user"))
    con.close()
    assert [mfa.consume_recovery_code(stored[name], name) for name in ("a", "b")] == ["[]", "[]"]


BEFORE_MFA_ENCRYPTION = "9487c80cd054"


def _populated_account(db: pathlib.Path) -> str:
    """An account with two-factor on and a row in what points at it."""
    _alembic(db, "upgrade", BEFORE_MFA_ENCRYPTION)
    con = sqlite3.connect(db)
    user, idle, tenant, site = (uuid.uuid4().hex for _ in range(4))
    _insert(con, "user", id=user, username="a", mfa_enabled=1, mfa_secret="S" * 32, mfa_recovery_codes="[]", mfa_last_used_step=7)
    _insert(con, "user", id=idle, username="b")
    _insert(con, "tenant", id=tenant, name="acme")
    _insert(con, "tenant_membership", tenant_id=tenant, user_id=user, role="admin")
    _insert(con, "user_api_token", user_id=user, name="ci", scope="read", token_hash="h" * 64, hint="a3f9")
    _insert(con, "site", id=site, name="A", user_id=user)
    _insert(con, "site", name="B", tenant_id=tenant)
    _insert(con, "host", hostname="h", user_id=user)
    con.commit()
    con.close()
    return user


def _schema(db: pathlib.Path) -> dict:
    """What `user` is made of, however the CREATE TABLE is written."""
    con = sqlite3.connect(db)
    found = {
        "columns": sorted(c[1:] for c in con.execute("PRAGMA table_info(user)")),
        "indexes": sorted(s for (s,) in con.execute(
            "SELECT sql FROM sqlite_master WHERE tbl_name = 'user' AND type != 'table' AND sql IS NOT NULL")),
        "unique": sorted(
            [tuple(c[2] for c in con.execute(f'PRAGMA index_info("{i[1]}")')) for i in con.execute("PRAGMA index_list(user)") if i[2]]),
        "references": sorted(k[2:] for k in con.execute("PRAGMA foreign_key_list(user)")),
        "checks": con.execute("SELECT sql FROM sqlite_master WHERE name = 'user'").fetchone()[0].upper().count("CHECK"),
        "broken": con.execute("PRAGMA foreign_key_check").fetchall(),
    }
    con.close()
    return found


def test_room_for_an_encrypted_secret_changes_no_row(tmp_path):
    """#657: `user` is rebuilt to widen one column, and most tables point at it."""
    db = tmp_path / "mfa-width.db"
    _populated_account(db)
    rows, schema = _everything(db), _schema(db)
    _alembic(db, "upgrade", "c4e81b7d2f36")
    after = _schema(db)
    assert {t for t in rows if rows[t] != _everything(db)[t]} == {"alembic_version"}
    wider = [c[:1] + ("VARCHAR(255)",) + c[2:] if c[0] == "mfa_secret" else c for c in schema["columns"]]
    assert after == {**schema, "columns": wider}


def test_an_upgrade_that_fails_after_the_rebuild_changes_nothing(tmp_path):
    db = tmp_path / "mfa-width-fails.db"
    _populated_account(db)
    con = sqlite3.connect(db)
    # The version is the last thing written, once the table is rebuilt.
    con.execute("CREATE TRIGGER stop BEFORE UPDATE ON alembic_version BEGIN SELECT RAISE(ABORT, 'stop'); END")
    con.commit()
    con.close()
    rows, schema = _everything(db), _schema(db)
    with pytest.raises(subprocess.CalledProcessError) as e:
        _alembic(db, "upgrade", "head")
    assert b"stop" in e.value.stderr
    assert (_everything(db), _schema(db)) == (rows, schema)


def test_going_back_is_refused_while_a_secret_is_encrypted(tmp_path):
    db = tmp_path / "mfa-width-back.db"
    user = _populated_account(db)
    before = _everything(db)
    _alembic(db, "upgrade", "head")
    con = sqlite3.connect(db)
    con.execute("UPDATE user SET mfa_secret = ? WHERE id = ?", ("v1:" + "x" * 89, user))
    con.commit()
    con.close()
    encrypted = _everything(db)
    with pytest.raises(subprocess.CalledProcessError) as e:
        _alembic(db, "downgrade", BEFORE_MFA_ENCRYPTION)
    assert b"encrypted" in e.value.stderr
    assert _everything(db) == encrypted

    con = sqlite3.connect(db)
    con.execute("UPDATE user SET mfa_secret = ? WHERE id = ?", ("S" * 32, user))
    con.commit()
    con.close()
    _alembic(db, "downgrade", BEFORE_MFA_ENCRYPTION)
    assert _everything(db) == before


def test_no_account_is_deleted_by_the_two_dates(tmp_path):
    """#681: `user` is rebuilt for its CHECK. Every account stays, with no date,
    and going back loses nothing else."""
    db = tmp_path / "deletion-dates.db"
    _populated_account(db)
    _alembic(db, "upgrade", "abc361189a2f")
    rows, schema = _everything(db), _schema(db)
    _alembic(db, "upgrade", "9e252afe01c4")
    after = _everything(db)
    assert {t for t in rows if rows[t] != after[t]} == {"alembic_version", "user"}
    con = sqlite3.connect(db)
    assert con.execute("SELECT DISTINCT suspended_from, delete_after FROM user").fetchall() == [(None, None)]
    con.close()
    _alembic(db, "downgrade", "abc361189a2f")
    assert (_everything(db), _schema(db)) == (rows, schema)


def test_going_back_leaves_nothing_pointing_at_a_cloud_component(tmp_path):
    """#717: the version before knows no VPN gateway. Its place on a mesh and
    the routes it advertises go with it, as the cascade would do."""
    db = tmp_path / "cloud-downgrade.db"
    _alembic(db, "upgrade", "9227ee86a491")
    user, site, net, gw, router, mesh, on_gw, on_router = (uuid.uuid4().hex for _ in range(8))
    con = sqlite3.connect(db)
    _insert(con, "user", id=user, username="cloud-probe")
    _insert(con, "site", id=site, name="site-a", user_id=user)
    _insert(con, "network", id=net, site_id=site, user_id=user, subnet="10.20.0.0/24", kind="site", way_out_id=router)
    _insert(con, "network_appliance", id=gw, name="vpn-a", kind="vpngw", site_id=site, user_id=user)
    _insert(con, "network_appliance", id=router, name="gw-a", kind="router", site_id=site, user_id=user)
    _insert(con, "appliance_address", network_id=net, ip="10.20.0.4", appliance_id=gw)
    _insert(con, "overlay", id=mesh, name="mesh-a", user_id=user)
    for member, appliance in ((on_gw, gw), (on_router, router)):
        _insert(con, "overlay_member", id=member, overlay_id=mesh, appliance_id=appliance, is_router=1, user_id=user)
        _insert(con, "overlay_route", id=uuid.uuid4().hex, overlay_id=mesh, site_id=site, network_id=net,
                router_member_id=member, user_id=user)
    con.commit()
    assert con.execute("PRAGMA foreign_key_check").fetchall() == []
    con.close()

    _alembic(db, "downgrade", "c0ae8cfde6c1")

    con = sqlite3.connect(db)
    assert con.execute("PRAGMA foreign_key_check").fetchall() == []
    assert con.execute("SELECT id FROM network_appliance").fetchall() == [(router,)]
    assert con.execute("SELECT id FROM overlay_member").fetchall() == [(on_router,)]
    assert con.execute("SELECT router_member_id FROM overlay_route").fetchall() == [(on_router,)]
    con.close()


def test_a_subnet_records_the_virtual_network_it_was_in(tmp_path):
    """#717: read off the ranges until here, by hand from now on."""
    db = tmp_path / "populated.db"
    _alembic(db, "upgrade", "9227ee86a491")
    con = sqlite3.connect(db)
    site, other, vnet, igw = (uuid.uuid4().hex for _ in range(4))
    for id_ in (site, other):
        _insert(con, "site", id=id_, name=id_, cloud=1)
    ranges = json.dumps(["10.60.0.0/16", "10.70.0.0/24"])
    _insert(con, "network_appliance", id=vnet, site_id=site, name="vnet-main", kind="vnet", ranges=ranges)
    _insert(con, "network_appliance", id=igw, site_id=site, name="igw-main", kind="igw", ranges="null")
    expected = {}
    for site_id, subnet, inside in (
        (site, "10.60.1.0/24", vnet), (site, "10.70.0.0/24", vnet), (site, "10.70.0.0/16", None),
        (site, "10.80.0.0/24", None), (other, "10.60.2.0/24", None),
    ):
        expected[subnet] = inside
        _insert(con, "network", id=uuid.uuid4().hex, site_id=site_id, subnet=subnet, kind="site")
    _insert(con, "network", id=uuid.uuid4().hex, site_id=None, subnet="10.60.3.0/24", kind="mesh")
    expected["10.60.3.0/24"] = None
    con.commit()
    con.close()

    _alembic(db, "upgrade", "4be1d7c06a52")
    con = sqlite3.connect(db)
    assert dict(con.execute("SELECT subnet, cloud_network_id FROM network")) == expected
    con.close()
    _alembic(db, "downgrade", "9227ee86a491")
    con = sqlite3.connect(db)
    assert {row[0] for row in con.execute("SELECT subnet FROM network")} == set(expected)
    assert con.execute("SELECT count(*) FROM network_appliance").fetchone() == (2,)
    con.close()


def test_a_personal_subnet_may_repeat_after_the_upgrade(tmp_path):
    """#724: only the unique index goes. The way back brings it again, and
    stops before it changes anything while an account has a subnet twice."""
    db = tmp_path / "subnets.db"
    _alembic(db, "upgrade", "4be1d7c06a52")
    con = sqlite3.connect(db)
    user, site_a, site_b, second = (uuid.uuid4().hex for _ in range(4))
    _insert(con, "user", id=user, username="subnet-probe")
    for site, name in ((site_a, "site-a"), (site_b, "site-b")):
        _insert(con, "site", id=site, name=name, user_id=user)
    _insert(con, "network", site_id=site_a, user_id=user, subnet="10.20.0.0/24", kind="site")

    def indexes():
        return dict(con.execute("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'network'"
                                " AND sql IS NOT NULL").fetchall())

    con.commit()
    before = indexes()
    con.close()

    _alembic(db, "upgrade", "9d3e5b1f7a24")
    con = sqlite3.connect(db)
    assert before.keys() - indexes().keys() == {"uq_network_personal_subnet"}
    _insert(con, "network", id=second, site_id=site_b, user_id=user, subnet="10.20.0.0/24", kind="site")
    con.commit()
    con.close()

    with pytest.raises(subprocess.CalledProcessError) as refused:
        _alembic(db, "downgrade", "4be1d7c06a52")
    assert b"recorded more than once in a personal workspace" in refused.value.stderr
    con = sqlite3.connect(db)
    assert con.execute("SELECT count(*) FROM network").fetchone() == (2,)
    con.execute("DELETE FROM network WHERE id = ?", [second])
    con.commit()
    con.close()

    _alembic(db, "downgrade", "4be1d7c06a52")
    con = sqlite3.connect(db)
    assert indexes() == before
    con.close()


def test_the_routers_shown_behind_a_vip_are_recorded(tmp_path):
    """#664: they were deduced until here. Once, only where they were shown, or
    let share a line's address, and never when they are three or more."""
    db = tmp_path / "vips.db"
    _alembic(db, "upgrade", "9f9995d403df")
    con = sqlite3.connect(db)
    site, other, lan, dmz, wan, far, busy, cluster = (uuid.uuid4().hex for _ in range(8))
    for id_ in (site, other):
        _insert(con, "site", id=id_, name=id_)
    for id_, site_id, subnet, gateway in (
        (lan, site, "10.0.0.0/24", "10.0.0.1"), (dmz, site, "10.0.9.0/24", "10.0.9.1"),
        (wan, site, "198.51.100.24/29", "198.51.100.30"), (far, other, "10.0.0.0/24", "10.0.0.1"),
        (busy, site, "10.0.7.0/24", "10.0.7.1"),
    ):
        _insert(con, "network", id=id_, site_id=site_id, subnet=subnet, gateway=gateway, kind="site")
    _insert(con, "cluster", id=cluster, name="k8s-a")

    boxes = {}
    for name, site_id, kind, network, ip in (
        ("fw-a", site, "router", lan, "10.0.0.2"), ("fw-b", site, "router", None, None),
        ("no-ip", site, "router", lan, None), ("sw-core", site, "switch", lan, "10.0.0.4"),
        ("fw-far", other, "router", far, "10.0.0.2"),
        ("edge-a", site, "router", wan, "198.51.100.26"), ("edge-b", site, "router", wan, "198.51.100.27"),
    ):
        boxes[name] = uuid.uuid4().hex
        _insert(con, "network_appliance", id=boxes[name], site_id=site_id, name=name, kind=kind,
                management_network_id=network, management_ip=ip)
    for name, network, ip in (  # among the further ones
        ("fw-b", lan, "10.0.0.3"), ("fw-b", dmz, "10.0.9.3"),
        ("fw-a", busy, "10.0.7.2"), ("fw-b", busy, "10.0.7.3"), ("edge-a", busy, "10.0.7.4"),
    ):
        _insert(con, "appliance_address", appliance_id=boxes[name], network_id=network, ip=ip)

    port, line = uuid.uuid4().hex, uuid.uuid4().hex
    _insert(con, "appliance_port", id=port, appliance_id=boxes["edge-a"], number=1, role="wan")
    _insert(con, "uplink", id=line, port_id=port, kind="fiber", role="primary")
    _insert(con, "public_address", address="198.51.100.25", uplink_id=line)

    for name, network, ip, held_by in (
        ("gateway", lan, "10.0.0.1", None), ("not-the-gateway", lan, "10.0.0.50", None),
        ("cluster", dmz, "10.0.9.1", cluster), ("wan", wan, "198.51.100.25", None), ("far", far, "10.0.0.1", None),
        ("three", busy, "10.0.7.1", None),
    ):
        _insert(con, "vip", hostname=name, network_id=network, ip=ip, cluster_id=held_by)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "24a33255d725")
    con = sqlite3.connect(db)
    assert set(con.execute(
        "SELECT v.hostname, a.name FROM vip_appliance x JOIN vip v ON v.id = x.vip_id"
        " JOIN network_appliance a ON a.id = x.appliance_id"
    )) == {("gateway", "fw-a"), ("gateway", "fw-b"), ("wan", "edge-a"), ("far", "fw-far")}
    con.close()
    _alembic(db, "downgrade", "9f9995d403df")
    con = sqlite3.connect(db)
    assert con.execute("SELECT count(*) FROM vip").fetchone() == (6,)
    assert con.execute("SELECT count(*) FROM network_appliance").fetchone() == (7,)
    con.close()


def test_who_had_hidden_personal_has_none_after_the_upgrade(tmp_path):
    """#735: only with a tenant to go to. Nobody is asked to choose."""
    db = tmp_path / "personal.db"
    _alembic(db, "upgrade", "24a33255d725")
    con = sqlite3.connect(db)
    tenant = uuid.uuid4().hex
    _insert(con, "tenant", id=tenant, name="Acme Labs")
    users = {
        name: uuid.uuid4().hex for name in ("shown", "shown-in-a-tenant", "hidden-in-a-tenant", "hidden-in-none")
    }
    for name, id_ in users.items():
        _insert(con, "user", id=id_, username=name, username_key=name,
                hide_personal_workspace=int(name.startswith("hidden")))
        if name.endswith("in-a-tenant"):
            _insert(con, "tenant_membership", tenant_id=tenant, user_id=id_, role="admin")
    con.commit()
    con.close()

    _alembic(db, "upgrade", "e7a4f71e00b2")
    con = sqlite3.connect(db)
    assert dict(con.execute('SELECT username, personal_workspace FROM "user"')) == {
        "shown": 1, "shown-in-a-tenant": 1, "hidden-in-a-tenant": 0, "hidden-in-none": 1,
    }
    con.close()

    _alembic(db, "downgrade", "24a33255d725")
    con = sqlite3.connect(db)
    assert {name for (name,) in con.execute('SELECT username FROM "user" WHERE hide_personal_workspace')} == {
        "hidden-in-a-tenant", "hidden-in-none",
    }
    assert con.execute("SELECT count(*) FROM tenant_membership").fetchone() == (2,)
    con.close()


def _membership_table(con) -> tuple:
    """What a rebuild could lose: the unique constraint, the indexes and what
    the foreign keys do on a delete."""
    [(sql,)] = con.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tenant_membership'")
    keys = {(row[2], row[3], row[4], row[6]) for row in con.execute("PRAGMA foreign_key_list(tenant_membership)")}
    indexes = {
        name for (name,) in con.execute(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tenant_membership' AND sql NOT NULL")
    }
    return "uq_membership_tenant_user" in sql, indexes, keys


def test_every_admin_is_an_owner_after_the_upgrade(tmp_path):
    """#738: nobody loses anything they could do. Down and up again too."""
    db = tmp_path / "owners.db"
    _alembic(db, "upgrade", "e7a4f71e00b2")
    con = sqlite3.connect(db)
    people = {"alice": "admin", "bob": "admin", "carol": "manager", "dave": "viewer"}
    tenants = {name: uuid.uuid4().hex for name in ("Acme Labs", "Nobody's")}
    for name, id_ in tenants.items():
        _insert(con, "tenant", id=id_, name=name)
    for name, role in people.items():
        id_ = uuid.uuid4().hex
        _insert(con, "user", id=id_, username=name, username_key=name)
        _insert(con, "tenant_membership", tenant_id=tenants["Acme Labs"], user_id=id_, role=role)
        if role == "viewer":
            _insert(con, "tenant_membership", tenant_id=tenants["Nobody's"], user_id=id_, role=role)
    con.commit()
    before = _membership_table(con)
    rows = set(con.execute("SELECT id, tenant_id, user_id, role FROM tenant_membership"))
    con.close()
    assert before[0] and len(before[1]) == 2
    assert {(table, on_delete) for table, _, _, on_delete in before[2]} == {("tenant", "CASCADE"), ("user", "CASCADE")}

    for step in ("upgrade", "downgrade", "upgrade"):
        _alembic(db, step, "b5d8c2f4a917" if step == "upgrade" else "e7a4f71e00b2")
        con = sqlite3.connect(db)
        assert _membership_table(con) == before
        assert set(con.execute("SELECT id, tenant_id, user_id, role FROM tenant_membership")) == rows
        if step == "upgrade":
            assert dict(con.execute(
                'SELECT u.username, m.is_owner FROM tenant_membership m JOIN "user" u ON u.id = m.user_id'
            )) == {"alice": 1, "bob": 1, "carol": 0, "dave": 0}
            # What the version before writes: no mark.
            con.execute("PRAGMA foreign_keys = ON")
            con.execute(
                "INSERT INTO tenant_membership (id, tenant_id, user_id, role, created_at, updated_at)"
                " SELECT ?, ?, id, 'admin', '2026-01-01', '2026-01-01' FROM \"user\" WHERE username = 'carol'",
                (uuid.uuid4().hex, tenants["Nobody's"]))
            assert con.execute("SELECT is_owner FROM tenant_membership WHERE tenant_id = ? AND role = 'admin'",
                               (tenants["Nobody's"],)).fetchone() == (0,)
            con.rollback()
        con.close()


def test_token_expiry_and_workspaces_there_and_back(tmp_path):
    """#741: the tokens there never expire and work everywhere, as before.
    Going back, the version before knows neither rule: a token that expires or
    is kept to some workspaces stops working, the others keep theirs."""
    db = tmp_path / "tokens.db"
    _alembic(db, "upgrade", "b5d8c2f4a917")
    user, tenant, member, old, svc, kept, ends, svc_ends = (uuid.uuid4().hex for _ in range(8))
    con = sqlite3.connect(db)
    _insert(con, "user", id=user, username="migration-probe")
    _insert(con, "tenant", id=tenant, name="site-a")
    _insert(con, "tenant_membership", id=member, tenant_id=tenant, user_id=user, role="admin")
    _insert(con, "user_api_token", id=old, user_id=user, token_hash="hash-old", scope="read")
    _insert(con, "tenant_token", id=svc, tenant_id=tenant, token_hash="hash-svc", role="viewer")
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    assert con.execute("SELECT id, token_hash, expires_at, kept, in_personal FROM user_api_token").fetchall() == [
        (old, "hash-old", None, 0, 0)
    ]
    assert con.execute("SELECT id, token_hash, expires_at FROM tenant_token").fetchall() == [(svc, "hash-svc", None)]
    _insert(con, "user_api_token", id=kept, user_id=user, token_hash="hash-kept", scope="read", kept=1)
    _insert(con, "user_api_token_workspace", token_id=kept, membership_id=member)
    _insert(con, "user_api_token", id=ends, user_id=user, token_hash="hash-ends", scope="read",
            expires_at="2050-01-01 00:00:00.000000")
    _insert(con, "tenant_token", id=svc_ends, tenant_id=tenant, token_hash="hash-svc-ends", role="viewer",
            expires_at="2050-01-01 00:00:00.000000")
    con.commit()
    con.close()

    _alembic(db, "downgrade", "b5d8c2f4a917")

    con = sqlite3.connect(db)
    hashes = dict(con.execute("SELECT id, token_hash FROM user_api_token UNION SELECT id, token_hash FROM tenant_token"))
    con.close()
    assert hashes == {
        old: "hash-old", svc: "hash-svc",
        kept: f"kept-{kept}", ends: f"expiring-{ends}", svc_ends: f"expiring-{svc_ends}",
    }


def test_access_end_date_there_and_back(tmp_path):
    """#742: who is there or invited has no end date, as before. Going back,
    the version before doesn't know the rule: who has one is out of the tenant,
    with their default workspace moved, and so are the invitations with one."""
    db = tmp_path / "access.db"
    _alembic(db, "upgrade", "d9a3f6c81e52")
    acme, other, stays, ends, bare, ada, token, inv, dated = (uuid.uuid4().hex for _ in range(9))
    con = sqlite3.connect(db)
    for tenant in (acme, other):
        _insert(con, "tenant", id=tenant, name=tenant)
    for user, role, personal in ((stays, "viewer", 1), (ends, "manager", 1), (bare, "viewer", 0), (ada, "admin", 1)):
        _insert(con, "user", id=user, username=user, default_tenant_id=acme, personal_workspace=personal)
        _insert(con, "tenant_membership", id=user, tenant_id=acme, user_id=user, role=role)
    _insert(con, "tenant_membership", id=other, tenant_id=other, user_id=bare, role="viewer")
    _insert(con, "user_api_token", id=token, user_id=ends, token_hash="hash", scope="read", kept=1)
    _insert(con, "user_api_token_workspace", token_id=token, membership_id=ends)
    _insert(con, "tenant_invitation", id=inv, tenant_id=acme, role="viewer", identifier="bob",
            expires_at="2050-01-01 00:00:00.000000")
    con.commit()
    con.close()

    _alembic(db, "upgrade", "head")

    con = sqlite3.connect(db)
    assert con.execute("SELECT count(*), count(access_ends_at) FROM tenant_membership").fetchone() == (5, 0)
    assert con.execute("SELECT id, access_ends_at FROM tenant_invitation").fetchall() == [(inv, None)]
    assert con.execute("SELECT count(*) FROM user_api_token_workspace").fetchone() == (1,)
    con.execute(
        "UPDATE tenant_membership SET access_ends_at = '2050-01-01 00:00:00.000000' WHERE id IN (?, ?, ?)",
        (ends, bare, ada),  # on ada, an admin, it says nothing
    )
    _insert(con, "tenant_invitation", id=dated, tenant_id=acme, role="viewer", identifier="carol",
            expires_at="2050-01-01 00:00:00.000000", access_ends_at="2050-01-01 00:00:00.000000")
    con.commit()
    con.close()

    _alembic(db, "downgrade", "d9a3f6c81e52")

    con = sqlite3.connect(db)
    assert {i for i, in con.execute("SELECT id FROM tenant_membership")} == {stays, ada, other}
    assert con.execute("SELECT id FROM tenant_invitation").fetchall() == [(inv,)]
    assert con.execute("SELECT count(*) FROM user_api_token_workspace").fetchone() == (0,)
    assert dict(con.execute('SELECT id, default_tenant_id FROM "user"')) == {
        stays: acme, ada: acme, ends: None, bare: other,
    }
    con.close()


def test_access_to_some_sites_there_and_back(tmp_path):
    """#742: who is there or invited, and every service token, sees everything,
    as before. Going back, the version before doesn't know the rule: who is
    kept to some sites is out of the tenant, their invitations and the tokens
    kept to some are gone, and what those made stays."""
    db = tmp_path / "sites.db"
    _alembic(db, "upgrade", "c4e19a7d3b62")
    acme, other, stays, kept, bare, ada, token, inv, kept_inv, svc, kept_svc, site, address = (
        uuid.uuid4().hex for _ in range(13)
    )
    con = sqlite3.connect(db)
    for tenant in (acme, other):
        _insert(con, "tenant", id=tenant, name=tenant)
    for user, role, personal in ((stays, "viewer", 1), (kept, "manager", 1), (bare, "viewer", 0), (ada, "admin", 1)):
        _insert(con, "user", id=user, username=user, default_tenant_id=acme, personal_workspace=personal)
        _insert(con, "tenant_membership", id=user, tenant_id=acme, user_id=user, role=role)
    _insert(con, "tenant_membership", id=other, tenant_id=other, user_id=bare, role="viewer")
    _insert(con, "user_api_token", id=token, user_id=kept, token_hash="hash", scope="read", kept=1)
    _insert(con, "user_api_token_workspace", token_id=token, membership_id=kept)
    _insert(con, "tenant_invitation", id=inv, tenant_id=acme, role="viewer", identifier="bob",
            expires_at="2050-01-01 00:00:00.000000")
    for i in (svc, kept_svc):
        _insert(con, "tenant_token", id=i, tenant_id=acme, name=i, role="manager", token_hash=i)
    _insert(con, "site", id=site, name="Milan", tenant_id=acme, created_by_token_id=kept_svc)
    con.commit()
    con.close()

    _alembic(db, "upgrade", "c7f3a9e1d468")

    con = sqlite3.connect(db)
    for table, rows in (("tenant_membership", 5), ("tenant_invitation", 1), ("tenant_token", 2)):
        assert con.execute(f"SELECT count(*), sum(sites_only), sum(wifi_passwords) FROM {table}").fetchone() == (
            rows, 0, 0)
        assert con.execute(f"SELECT count(*) FROM {table}_site").fetchone() == (0,)
    assert con.execute("SELECT count(*) FROM user_api_token_workspace").fetchone() == (1,)
    con.execute("UPDATE tenant_membership SET sites_only = 1 WHERE id IN (?, ?, ?)", (kept, bare, ada))
    con.execute("UPDATE tenant_token SET sites_only = 1 WHERE id = ?", (kept_svc,))
    _insert(con, "tenant_invitation", id=kept_inv, tenant_id=acme, role="viewer", identifier="carol",
            expires_at="2050-01-01 00:00:00.000000", sites_only=1)
    _insert(con, "tenant_membership_site", membership_id=kept, site_id=site)
    _insert(con, "tenant_invitation_site", invitation_id=kept_inv, site_id=site)
    _insert(con, "tenant_token_site", token_id=kept_svc, site_id=site)
    _insert(con, "token_address", id=address, tenant_token_id=kept_svc, ip="203.0.113.7")
    _insert(con, "audit_event", id=address, action="site.create", actor_token_id=kept_svc, actor_label="svc")
    con.commit()
    con.close()

    _alembic(db, "downgrade", "c4e19a7d3b62")

    con = sqlite3.connect(db)
    assert {i for i, in con.execute("SELECT id FROM tenant_membership")} == {stays, ada, other}
    assert con.execute("SELECT id FROM tenant_invitation").fetchall() == [(inv,)]
    assert con.execute("SELECT id FROM tenant_token").fetchall() == [(svc,)]
    assert con.execute("SELECT id, created_by_token_id FROM site").fetchall() == [(site, None)]
    assert con.execute("SELECT id, actor_token_id FROM audit_event").fetchall() == [(address, None)]
    for table in ("token_address", "user_api_token_workspace"):
        assert con.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,)
    assert con.execute("PRAGMA foreign_key_check").fetchall() == []
    assert dict(con.execute('SELECT id, default_tenant_id FROM "user"')) == {
        stays: acme, ada: acme, kept: None, bare: other,
    }
    con.close()
