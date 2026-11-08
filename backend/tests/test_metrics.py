"""GET /api/metrics (#318): the caller's workspace in the Prometheus text
format, scoped like the API, the numbers of the pages it mirrors."""

from __future__ import annotations

from prometheus_client.parser import text_string_to_metric_families

from conftest import login, register


def _scrape(client, **headers) -> list[tuple[str, dict, float]]:
    r = client.get("/api/metrics", headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("text/plain; version=0.0.4")
    return [
        (s.name, s.labels, s.value)
        for fam in text_string_to_metric_families(r.text)
        for s in fam.samples
    ]


def _one(samples, name, **labels) -> float:
    hits = [v for n, l, v in samples if n == name and all(l.get(k) == w for k, w in labels.items())]
    assert len(hits) == 1, (name, labels, hits)
    return hits[0]


def test_networks_match_the_usage_endpoint(api):
    site = api.site("site-a")
    net = api.network(site["id"], "10.20.0.0/24", vlan=20, gateway="10.20.0.1",
                      dhcp_start="10.20.0.100", dhcp_end="10.20.0.199")
    host = api.host("sw-core")
    api.interface(host["id"], "eth0", network_id=net["id"], ip="10.20.0.10")
    api.interface(host["id"], "eth1", network_id=net["id"], addressing="dhcp")

    usage = {u["network_id"]: u for u in api.c.get("/api/networks/usage").json()}[net["id"]]
    s = _scrape(api.c)
    labels = dict(network_id=net["id"], subnet="10.20.0.0/24", vlan="20", site="site-a",
                  site_id=site["id"], workspace="personal", workspace_id="")
    assert _one(s, "ipmaze_network_usable_addresses", **labels) == usage["usable"]
    assert _one(s, "ipmaze_network_used_addresses", **labels) == usage["used"]
    assert _one(s, "ipmaze_network_free_addresses", **labels) == usage["free"]
    assert _one(s, "ipmaze_network_dhcp_pool_addresses", **labels) == usage["dhcp_pool"] == 100
    assert _one(s, "ipmaze_network_dhcp_free_addresses", **labels) == usage["dhcp_free"]
    assert _one(s, "ipmaze_network_full", **labels) == 0
    assert _one(s, "ipmaze_hosts", site_id=site["id"], kind="physical") == 1
    assert _one(s, "ipmaze_hosts", site_id="", site="", kind="physical") == 0


def test_a_mesh_range_is_no_network_gauge(api):
    # A /10 mesh range would add four million "free" addresses (#343).
    site = api.site("site-a")
    lan = api.network(site["id"], "10.20.0.0/24")
    r = api.c.post("/api/overlays", json={"name": "mesh-a", "provider": "wireguard", "subnet": "100.64.0.0/10"})
    assert r.status_code == 201, r.text
    mesh_id = r.json()["network_id"]

    s = _scrape(api.c)
    ids = {l.get("network_id") for n, l, _ in s if n.startswith("ipmaze_network_")}
    assert lan["id"] in ids
    assert mesh_id not in ids


def test_counts_overlays_and_speedtest(api):
    site = api.site("site-a")
    net = api.network(site["id"], "10.30.0.0/24")
    api.host("orphan")  # no interface: no site
    api.c.post("/api/vips", json={"network_id": net["id"], "ip": "10.30.0.5", "hostname": "vip-a"})
    api.appliance(site["id"], "sw-a")

    o = api.c.post("/api/overlays", json={"name": "mesh", "provider": "p"}).json()
    gw = api.host("gw")
    members = [
        api.c.post(f"/api/overlays/{o['id']}/members", json={
            "name": n, "kind": "server", "host_id": gw["id"] if n == "gw-1" else api.host(n)["id"],
            "is_router": True, "connected": n == "gw-1", "last_seen": "2026-01-01T00:00:00Z",
        }).json()
        for n in ("gw-1", "gw-2")
    ]
    for m in members:
        r = api.c.post(f"/api/overlays/{o['id']}/routes", json={
            "subnet": "10.30.0.0/16", "site_id": site["id"], "router_member_id": m["id"],
        })
        assert r.status_code == 201, r.text

    r = api.c.post(f"/api/sites/{site['id']}/agent/report",
                   json={"download_mbps": 500.0, "upload_mbps": 100.0, "ping_ms": 8.0})
    assert r.status_code == 200, r.text

    s = _scrape(api.c)
    assert _one(s, "ipmaze_hosts", site_id="", kind="physical") == 3  # orphan, gw, gw-2
    assert _one(s, "ipmaze_vips", site_id=site["id"]) == 1
    assert _one(s, "ipmaze_appliances", site_id=site["id"]) == 1
    route = dict(overlay="mesh", overlay_id=o["id"], site_id=site["id"], subnet="10.30.0.0/16")
    assert _one(s, "ipmaze_overlay_route_state", **route, state="degraded") == 1
    assert _one(s, "ipmaze_overlay_route_state", **route, state="up") == 0
    assert _one(s, "ipmaze_overlay_route_state", **route, state="down") == 0
    assert _one(s, "ipmaze_overlay_route_redundant", **route) == 1
    assert _one(s, "ipmaze_site_speedtest_download_mbps", site_id=site["id"]) == 500.0
    assert _one(s, "ipmaze_site_speedtest_ping_ms", site_id=site["id"]) == 8.0
    assert _one(s, "ipmaze_site_speedtest_timestamp_seconds", site_id=site["id"]) > 1.7e9


def test_no_speedtest_no_series(api):
    api.site("site-a")
    names = {n for n, _, _ in _scrape(api.c)}
    assert "ipmaze_info" in names
    assert not any(n.startswith("ipmaze_site_speedtest") for n in names)


def test_scoped_to_the_callers_workspace(api, make_client):
    api.network(api.site("mine")["id"], "10.40.0.0/24")
    tenant = api.c.post("/api/tenants", json={"name": "acme"}).json()
    hdrs = {"X-Tenant-ID": tenant["id"]}
    r = api.c.post("/api/sites", json={"name": "shared", "latitude": 1, "longitude": 1}, headers=hdrs)
    shared = r.json()
    api.c.post("/api/networks", json={"site_id": shared["id"], "subnet": "10.50.0.0/24"}, headers=hdrs)

    # A viewer service token sees the workspace it names, nothing else.
    tok = api.c.post(f"/api/tenants/{tenant['id']}/tokens", json={"name": "prom", "role": "viewer"}).json()
    scraper = make_client()
    scraper.headers["Authorization"] = f"Bearer {tok['token']}"
    s = _scrape(scraper)
    subnets = {l["subnet"] for n, l, _ in s if n == "ipmaze_network_usable_addresses"}
    assert subnets == {"10.50.0.0/24"}
    assert {l["workspace"] for n, l, _ in s if n != "ipmaze_info"} == {"acme"}
    assert {l["workspace_id"] for n, l, _ in s if n != "ipmaze_info"} == {tenant["id"]}

    # A personal read token sees the personal workspace.
    pt = api.c.post("/api/users/me/api-tokens", json={"name": "prom", "scope": "read"}).json()
    personal = make_client()
    personal.headers["Authorization"] = f"Bearer {pt['token']}"
    subnets = {l["subnet"] for n, l, _ in _scrape(personal) if n == "ipmaze_network_usable_addresses"}
    assert subnets == {"10.40.0.0/24"}

    # Another user sees none of it.
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    assert not [n for n, _, _ in _scrape(bob) if n.startswith("ipmaze_network")]


def test_needs_a_credential(client):
    assert client.get("/api/metrics").status_code == 401


def test_metrics_enabled_false_removes_the_route(tmp_path):
    """METRICS_ENABLED is read when main.py is imported, so the switch is
    checked in a fresh interpreter, like the migration tests."""
    import os
    import pathlib
    import subprocess
    import sys

    backend = pathlib.Path(__file__).resolve().parent.parent
    probe = "import main; print(any(getattr(r, 'path', '') == '/api/metrics' for r in main.app.routes))"

    def mounted(value: str) -> str:
        env = {**os.environ, "METRICS_ENABLED": value, "DATABASE_FILE": str(tmp_path / "m.db")}
        env.pop("DATABASE_URL", None)
        out = subprocess.run(
            [sys.executable, "-c", probe], cwd=backend, env=env, check=True, capture_output=True, text=True
        )
        return out.stdout.strip().splitlines()[-1]

    assert mounted("false") == "False"
    assert mounted("true") == "True"
