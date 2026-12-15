"""A port with no printed number is named by its media (#519): "USB" alone,
"SFP+ 1", "SFP+ 2" when several unnumbered ports share a media. The rank is
computed by the backend (`routers/_port_name.py`) and every read model that
names a port carries it."""

from tests.test_panel_sync import _ports


def _put(api, appliance_id, port_id, **body):
    r = api.c.put(f"/api/appliances/{appliance_id}/ports/{port_id}", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _router(api, site, ports=10):
    rtr = api.appliance(site["id"], "rtr-a", kind="router", ports=ports)
    return rtr, {p["number"]: p for p in _ports(api, rtr["id"])}


def _overview_ports(api, name):
    r = api.c.get("/api/appliances/overview")
    assert r.status_code == 200, r.text
    row = next(a for a in r.json() if a["name"] == name)
    return {p["number"]: p for p in row["ports"]}


def _unnumbered(api, rtr, p, *numbers, media):
    for n in numbers:
        _put(api, rtr["id"], p[n]["id"], media=media, speed=None, printed_number=None)


def test_a_lone_unnumbered_media_has_no_index(api):
    site = api.site()
    rtr, p = _router(api, site)
    _unnumbered(api, rtr, p, 8, media="USB")
    ov = _overview_ports(api, "rtr-a")
    assert (ov[8]["printed_number"], ov[8]["unnumbered_index"]) == (None, None)
    assert (ov[1]["printed_number"], ov[1]["unnumbered_index"]) == (1, None)


def test_unnumbered_ports_of_a_media_rank_left_to_right(api):
    site = api.site()
    rtr, p = _router(api, site)
    _unnumbered(api, rtr, p, 9, 2, 5, media="SFP+")
    _put(api, rtr["id"], p[7]["id"], media="SFP+", speed=None)  # numbered: no rank
    ov = _overview_ports(api, "rtr-a")
    assert [ov[n]["unnumbered_index"] for n in (2, 5, 9, 7)] == [1, 2, 3, None]


def test_labelled_ports_count_in_the_rank(api):
    site = api.site()
    rtr, p = _router(api, site)
    _unnumbered(api, rtr, p, 2, 5, 9, media="SFP+")
    _put(api, rtr["id"], p[2]["id"], label="to-core")
    ov = _overview_ports(api, "rtr-a")
    assert [ov[n]["unnumbered_index"] for n in (2, 5, 9)] == [1, 2, 3]


def test_null_media_is_one_group(api):
    site = api.site()
    rtr, p = _router(api, site)
    _put(api, rtr["id"], p[3]["id"], printed_number=None)
    _put(api, rtr["id"], p[6]["id"], printed_number=None)
    ov = _overview_ports(api, "rtr-a")
    assert (ov[3]["unnumbered_index"], ov[6]["unnumbered_index"]) == (1, 2)


def test_the_far_port_carries_its_name_parts(api):
    site = api.site()
    net = api.network(site["id"], "10.20.0.0/24")
    rtr, p = _router(api, site)
    _unnumbered(api, rtr, p, 2, 5, media="SFP+")
    host = api.host("srv-a", kind="physical")
    eth0 = api.interface(host["id"], "eth0", ip="10.20.0.2", network_id=net["id"])
    r = api.c.post(f"/api/appliances/{rtr['id']}/ports/{p[5]['id']}/link", json={"peer_interface_id": eth0["id"]})
    assert r.status_code == 201, r.text
    sw = api.appliance(site["id"], "sw-core", ports=2)
    sw_1 = {x["number"]: x for x in _ports(api, sw["id"])}[1]
    r = api.c.post(f"/api/appliances/{sw['id']}/ports/{sw_1['id']}/link", json={"peer_port_id": p[2]["id"]})
    assert r.status_code == 201, r.text

    hosts = api.c.get("/api/hosts/overview").json()
    cabled = next(i for h in hosts if h["hostname"] == "srv-a" for i in h["interfaces"])["cabled_to"]
    assert (cabled["port_printed_number"], cabled["port_media"], cabled["port_unnumbered_index"]) == (None, "SFP+", 2)

    peer = _overview_ports(api, "sw-core")[1]["peer"]
    assert (peer["port_printed_number"], peer["port_media"], peer["port_unnumbered_index"]) == (None, "SFP+", 1)


def test_site_uplinks_and_topology_carry_them(api):
    site = api.site()
    rtr, p = _router(api, site)
    _unnumbered(api, rtr, p, 1, 2, media="SFP+")
    _put(api, rtr["id"], p[1]["id"], role="wan")
    r = api.c.put(f"/api/appliances/{rtr['id']}/ports/{p[1]['id']}/uplink", json={"kind": "fiber"})
    assert r.status_code == 200, r.text

    overview = api.c.get("/api/sites/overview", params={"site_id": site["id"]}).json()
    uplink = overview[0]["uplinks"][0]
    assert (uplink["printed_number"], uplink["unnumbered_index"]) == (None, 1)

    topo = api.c.get("/api/topology").json()
    node = next(n for n in topo["nodes"] if n["type"] == "appliance" and n["label"] == "rtr-a")
    by_n = {x["number"]: x for x in node["data"]["ports"]}
    assert (by_n[2]["printed_number"], by_n[2]["unnumbered_index"]) == (None, 2)
    assert (by_n[3]["printed_number"], by_n[3]["unnumbered_index"]) == (3, None)
