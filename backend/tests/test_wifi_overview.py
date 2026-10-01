"""GET /api/wifis/overview — one aggregated row per Wi-Fi for the Wi-Fi cards
and the answer-first Wi-Fi detail. A Wi-Fi has no site of its own: it reaches
a site through the networks mapped to it and through the APs broadcasting it,
and the overview says which, so each test pins one of those two paths."""

from uuid import uuid4


def _ov(api, **params):
    r = api.c.get("/api/wifis/overview", params=params)
    assert r.status_code == 200, r.text
    return {row["wifi_id"]: row for row in r.json()}


def _wifi(api, ssid, **kw):
    return api._post("/api/wifis", {"ssid": ssid, **kw})


def _ap(api, site_id, name, wifi_ids, **kw):
    ap = api.appliance(site_id, name, kind="ap", ports=None)
    r = api.c.put(f"/api/appliances/{ap['id']}", json={"wifi_ids": wifi_ids, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def test_overview_route_is_not_captured_by_wifi_id(api):
    r = api.c.get("/api/wifis/overview")
    assert r.status_code == 200, r.text
    assert r.json() == []


def test_overview_wifi_id_filter_and_scope(api, make_client):
    a, b = _wifi(api, "a"), _wifi(api, "b")
    assert set(_ov(api)) == {a["id"], b["id"]}
    assert list(_ov(api, wifi_id=a["id"])) == [a["id"]]
    assert api.c.get("/api/wifis/overview", params={"wifi_id": str(uuid4())}).status_code == 404

    from tests.conftest import login, register
    other = make_client()
    register(other, "eve")
    login(other, "eve")
    assert other.get("/api/wifis/overview").json() == []
    assert other.get("/api/wifis/overview", params={"wifi_id": a["id"]}).status_code == 404


def test_orphan_carries_every_key(api):
    w = _wifi(api, "lab-6e")
    row = _ov(api)[w["id"]]
    assert row == {
        "wifi_id": w["id"],
        "sites": [],
        "networks": [],
        "aps": [],
        "clients": 0,
    }


def test_sites_say_whether_they_come_from_aps_or_networks(api):
    hq, lab = api.site("Milano HQ"), api.site("Azzate Lab")
    w = _wifi(api, "corp", password="c0rp-Secure!2026", security="WPA2/WPA3")
    staff = api.network(hq["id"], "10.10.20.0/24", description="Staff", wifi_id=w["id"])
    ap1 = _ap(api, hq["id"], "ap-hq-1", [w["id"]])
    ap2 = _ap(api, lab["id"], "ap-lab-1", [w["id"]])

    row = _ov(api)[w["id"]]
    sites = {s["site_id"]: s for s in row["sites"]}
    assert sites[hq["id"]] == {
        "site_id": hq["id"], "name": "Milano HQ",
        "via_ap_ids": [ap1["id"]], "via_network_ids": [staff["id"]],
    }
    assert sites[lab["id"]] == {
        "site_id": lab["id"], "name": "Azzate Lab",
        "via_ap_ids": [ap2["id"]], "via_network_ids": [],
    }
    # Sites come back by name.
    assert [s["name"] for s in row["sites"]] == ["Azzate Lab", "Milano HQ"]
    assert row["networks"] == [{
        "id": staff["id"], "subnet": "10.10.20.0/24", "description": "Staff",
        "vlan": None, "site_id": hq["id"], "hosts": 0,
    }]
    assert {a["name"] for a in row["aps"]} == {"ap-hq-1", "ap-lab-1"}
    assert set(row["aps"][0]) == {"id", "name", "model", "site_id", "management_ip"}


def test_clients_count_distinct_hosts_on_its_networks(api):
    hq = api.site("HQ")
    w = _wifi(api, "guest", password="welcome-2026", security="WPA2")
    n1 = api.network(hq["id"], "10.10.90.0/24", wifi_id=w["id"])
    n2 = api.network(hq["id"], "10.10.91.0/24", wifi_id=w["id"])
    other = api.network(hq["id"], "10.10.92.0/24")

    phone = api.host("phone")
    api.interface(phone["id"], "wlan0", network_id=n1["id"], addressing="dhcp")
    laptop = api.host("laptop")
    # Two interfaces on two of the Wi-Fi's networks: still one client.
    api.interface(laptop["id"], "wlan0", network_id=n1["id"], ip="10.10.90.10")
    api.interface(laptop["id"], "wlan1", network_id=n2["id"], ip="10.10.91.10")
    desk = api.host("desk")
    api.interface(desk["id"], "eth0", network_id=other["id"], ip="10.10.92.10")

    row = _ov(api)[w["id"]]
    assert row["clients"] == 2
    assert {n["subnet"]: n["hosts"] for n in row["networks"]} == {
        "10.10.90.0/24": 2, "10.10.91.0/24": 1,
    }


def test_a_network_of_another_wifi_does_not_leak(api):
    hq = api.site("HQ")
    a, b = _wifi(api, "a"), _wifi(api, "b")
    api.network(hq["id"], "10.0.1.0/24", wifi_id=a["id"])
    ov = _ov(api)
    assert len(ov[a["id"]]["networks"]) == 1
    assert ov[b["id"]]["networks"] == [] and ov[b["id"]]["sites"] == []
