"""An interface on a Wi-Fi (#204): the alternative to a cable — through any
AP broadcasting the Wi-Fi, or joining a set of them (#363; `wifi_ap_id`, the
pin before it, is still accepted as a set of one). The interface's network must be
one of the Wi-Fi's networks; nothing is rewritten behind the user."""

import pytest


@pytest.fixture
def air(api):
    """A Wi-Fi on one network, broadcast by two APs, a laptop on that network,
    a switch, and a second (wired) network."""
    site = api.site()
    wifi = api._post("/api/wifis", {"ssid": "home-wifi"})
    other_wifi = api._post("/api/wifis", {"ssid": "guest"})
    net = api.network(site["id"], "10.20.30.0/24", wifi_id=wifi["id"])
    wired = api.network(site["id"], "10.20.40.0/24")
    aps = {}
    for name, wifis in (("ap-hall", [wifi["id"]]), ("ap-garden", [wifi["id"], other_wifi["id"]]), ("ap-guest", [other_wifi["id"]])):
        ap = api.appliance(site["id"], name, kind="ap", ports=None)
        r = api.c.put(f"/api/appliances/{ap['id']}", json={"wifi_ids": wifis})
        assert r.status_code == 200, r.text
        aps[name] = ap
    host = api.host("laptop-01")
    wlan = api.interface(host["id"], "wlan0", network_id=net["id"], addressing="dhcp")
    sw = api.appliance(site["id"], "sw-core", ports=4)
    return {"site": site, "wifi": wifi, "other_wifi": other_wifi, "net": net, "wired": wired, "aps": aps,
            "host": host, "wlan": wlan, "sw": sw}


def _put(api, iface_id, **body):
    return api.c.put(f"/api/interfaces/{iface_id}", json=body)


def _port1(api, sw):
    ports = api.c.get(f"/api/appliances/{sw['id']}").json()["ports"]
    return next(p for p in ports if p["number"] == 1)


def test_any_ap_and_pinned_show_on_every_read_model(api, air):
    r = _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"])
    assert r.status_code == 200, r.text
    assert (r.json()["wifi_id"], r.json()["wifi_ap_ids"]) == (air["wifi"]["id"], [])

    host = {h["hostname"]: h for h in api.c.get("/api/hosts/overview").json()}["laptop-01"]
    assert host["interfaces"][0]["wifi"] == {"wifi_id": air["wifi"]["id"], "ssid": "home-wifi", "aps": []}
    assert host["interfaces"][0]["cabled_to"] is None

    aps = {a["name"]: a for a in api.c.get("/api/appliances/overview").json()}
    # any AP: every AP broadcasting it lists it, unpinned; one that doesn't, not
    assert [(c["hostname"], c["pinned"]) for c in aps["ap-hall"]["wifi_clients"]] == [("laptop-01", False)]
    assert [(c["hostname"], c["pinned"]) for c in aps["ap-garden"]["wifi_clients"]] == [("laptop-01", False)]
    assert aps["ap-guest"]["wifi_clients"] == []
    assert aps["sw-core"]["wifi_clients"] == []

    hall = air["aps"]["ap-hall"]["id"]
    assert _put(api, air["wlan"]["id"], wifi_ap_id=hall).status_code == 200
    aps = {a["name"]: a for a in api.c.get("/api/appliances/overview").json()}
    assert [(c["hostname"], c["pinned"], c["ssid"]) for c in aps["ap-hall"]["wifi_clients"]] == [("laptop-01", True, "home-wifi")]
    assert aps["ap-garden"]["wifi_clients"] == []

    wifi = {w["wifi_id"]: w for w in api.c.get("/api/wifis/overview").json()}[air["wifi"]["id"]]
    assert [(c["hostname"], c["interface"], [a["name"] for a in c["aps"]]) for c in wifi["clients"]] == [("laptop-01", "wlan0", ["ap-hall"])]

    # null disconnects
    assert _put(api, air["wlan"]["id"], wifi_id=None, wifi_ap_id=None).status_code == 200
    host = {h["hostname"]: h for h in api.c.get("/api/hosts/overview").json()}["laptop-01"]
    assert host["interfaces"][0]["wifi"] is None


def test_the_network_decides_the_wifi(api, air):
    # a network of another Wi-Fi, a wired network, no network at all
    assert _put(api, air["wlan"]["id"], wifi_id=air["other_wifi"]["id"]).status_code == 422
    nic = api.interface(air["host"]["id"], "eth0", network_id=air["wired"]["id"], ip="10.20.40.5")
    assert _put(api, nic["id"], wifi_id=air["wifi"]["id"]).status_code == 422
    loose = api.interface(air["host"]["id"], "wlan1")
    assert _put(api, loose["id"], wifi_id=air["wifi"]["id"]).status_code == 422
    # create carries the same rules
    r = api.c.post("/api/interfaces", json={"host_id": air["host"]["id"], "name": "wlan2", "network_id": air["wired"]["id"], "wifi_id": air["wifi"]["id"]})
    assert r.status_code == 422
    r = api.c.post("/api/interfaces", json={"host_id": air["host"]["id"], "name": "wlan2", "network_id": air["net"]["id"], "wifi_id": air["wifi"]["id"]})
    assert r.status_code == 201, r.text
    # moving a connected interface off the Wi-Fi's network breaks it: refused
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"]).status_code == 200
    assert _put(api, air["wlan"]["id"], network_id=air["wired"]["id"], addressing="none").status_code == 422


def test_the_ap_must_broadcast_it(api, air):
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"], wifi_ap_id=air["aps"]["ap-guest"]["id"]).status_code == 422
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"], wifi_ap_id=air["sw"]["id"]).status_code == 422
    assert _put(api, air["wlan"]["id"], wifi_ap_id=air["aps"]["ap-hall"]["id"]).status_code == 422  # no Wi-Fi


def test_a_cable_or_a_wifi_never_both(api, air):
    port = _port1(api, air["sw"])
    link = f"/api/appliances/{air['sw']['id']}/ports/{port['id']}/link"
    # on the air: no cable, to a switch or to another host
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"]).status_code == 200
    assert api.c.post(link, json={"peer_interface_id": air["wlan"]["id"]}).status_code == 409
    other = api.interface(api.host("nas")["id"], "eth0")
    assert api.c.post(f"/api/interfaces/{other['id']}/link", json={"peer_interface_id": air["wlan"]["id"]}).status_code == 409
    # cabled: no Wi-Fi
    assert _put(api, air["wlan"]["id"], wifi_id=None).status_code == 200
    assert api.c.post(link, json={"peer_interface_id": air["wlan"]["id"]}).status_code == 201
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"]).status_code == 409


def test_vms_and_bonds_are_not_on_the_air(api, air):
    vm = api.host("vm-1", kind="virtual")
    nic = api.interface(vm["id"], "eth0", network_id=air["net"]["id"], addressing="dhcp")
    assert _put(api, nic["id"], wifi_id=air["wifi"]["id"]).status_code == 422

    other = api.interface(air["host"]["id"], "wlan1", network_id=air["net"]["id"], addressing="dhcp")
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"]).status_code == 200
    r = api.c.post("/api/bonds", json={"name": "bond0", "host_id": air["host"]["id"], "member_ids": [air["wlan"]["id"], other["id"]]})
    assert r.status_code == 422


def test_nothing_is_rewritten_behind_the_user(api, air):
    hall, garden = air["aps"]["ap-hall"]["id"], air["aps"]["ap-garden"]["id"]
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"], wifi_ap_id=hall).status_code == 200
    # the network can't change Wi-Fi under a connected interface
    assert api.c.put(f"/api/networks/{air['net']['id']}", json={"wifi_id": air["other_wifi"]["id"]}).status_code == 409
    assert api.c.put(f"/api/networks/{air['net']['id']}", json={"wifi_id": None}).status_code == 409
    # the AP can't stop broadcasting it while a client is pinned to it…
    assert api.c.put(f"/api/appliances/{hall}", json={"wifi_ids": []}).status_code == 409
    # …but one whose clients roam (any AP) can
    assert api.c.put(f"/api/appliances/{garden}", json={"wifi_ids": [air["other_wifi"]["id"]]}).status_code == 200
    # deleting the AP leaves the client on "any AP"
    assert api.c.delete(f"/api/appliances/{hall}").status_code == 200
    row = api.c.get(f"/api/interfaces/{air['wlan']['id']}").json()
    assert (row["wifi_id"], row["wifi_ap_ids"]) == (air["wifi"]["id"], [])


def test_deleting_the_wifi_drops_the_connection(api, air):
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"], wifi_ap_id=air["aps"]["ap-hall"]["id"]).status_code == 200
    assert api.c.delete(f"/api/wifis/{air['wifi']['id']}").status_code == 200
    row = api.c.get(f"/api/interfaces/{air['wlan']['id']}").json()
    assert (row["wifi_id"], row["wifi_ap_ids"]) == (None, [])


def test_round_trip_keeps_the_connection(api, air, make_client):
    from tests.conftest import login, register

    nic = api.interface(air["host"]["id"], "wlan1", network_id=air["net"]["id"], addressing="dhcp")
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"], wifi_ap_id=air["aps"]["ap-hall"]["id"]).status_code == 200
    assert _put(api, nic["id"], wifi_id=air["wifi"]["id"]).status_code == 200
    doc = api.c.get("/api/export").json()
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    host = {h["hostname"]: h for h in other.get("/api/hosts/overview").json()}["laptop-01"]
    wifi = {i["name"]: i["wifi"] for i in host["interfaces"]}
    assert (wifi["wlan0"]["ssid"], [a["name"] for a in wifi["wlan0"]["aps"]]) == ("home-wifi", ["ap-hall"])
    assert (wifi["wlan1"]["ssid"], wifi["wlan1"]["aps"]) == ("home-wifi", [])

    # a document breaking a rule is refused whole
    bad = dict(doc)
    bad["interfaces"] = [dict(i) for i in doc["interfaces"]]
    w0 = next(i for i in bad["interfaces"] if i["name"] == "wlan0")
    w0["wifi_ap_refs"] = [next(a["_ref"] for a in doc["appliances"] if a["name"] == "ap-guest")]
    assert other.post("/api/import", json=bad).status_code == 422


def test_an_ap_carries_the_wifi_only_on_its_own_site(api, air):
    """#207: one SSID at two sites, each on its own network — an AP of the
    other site broadcasts the SSID but not this subnet."""
    other = api.site("SITE-B")
    api.network(other["id"], "10.40.30.0/24", wifi_id=air["wifi"]["id"])
    far = api.appliance(other["id"], "ap-far", kind="ap", ports=None)
    assert api.c.put(f"/api/appliances/{far['id']}", json={"wifi_ids": [air["wifi"]["id"]]}).status_code == 200

    # pinning to it is refused; any AP is fine
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"], wifi_ap_id=far["id"]).status_code == 422
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"]).status_code == 200
    # the roaming client shows on its site's APs, not on the far one
    aps = {a["name"]: a for a in api.c.get("/api/appliances/overview").json()}
    assert [c["hostname"] for c in aps["ap-hall"]["wifi_clients"]] == ["laptop-01"]
    assert aps["ap-far"]["wifi_clients"] == []

    # a pinned client keeps its AP and network on one site: neither moves alone
    hall = air["aps"]["ap-hall"]["id"]
    assert _put(api, air["wlan"]["id"], wifi_ap_id=hall).status_code == 200
    assert api.c.put(f"/api/appliances/{hall}", json={"site_id": other["id"]}).status_code == 409
    assert api.c.put(f"/api/networks/{air['net']['id']}", json={"site_id": other["id"]}).status_code == 409
    # an AP with no pinned client moves freely
    assert api.c.put(f"/api/appliances/{air['aps']['ap-garden']['id']}", json={"site_id": other["id"]}).status_code == 200


def test_a_set_of_aps(api, air):
    """#363: a device that only ever joins some of a site's APs records them."""
    hall, garden = air["aps"]["ap-hall"]["id"], air["aps"]["ap-garden"]["id"]
    r = _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"], wifi_ap_ids=[hall, garden])
    assert r.status_code == 200, r.text
    assert sorted(r.json()["wifi_ap_ids"]) == sorted([hall, garden])
    # every AP of the set lists it as its own; the host reads both by name
    aps = {a["name"]: a for a in api.c.get("/api/appliances/overview").json()}
    assert [(c["hostname"], c["pinned"]) for c in aps["ap-hall"]["wifi_clients"]] == [("laptop-01", True)]
    assert [(c["hostname"], c["pinned"]) for c in aps["ap-garden"]["wifi_clients"]] == [("laptop-01", True)]
    host = {h["hostname"]: h for h in api.c.get("/api/hosts/overview").json()}["laptop-01"]
    assert [a["name"] for a in host["interfaces"][0]["wifi"]["aps"]] == ["ap-garden", "ap-hall"]
    # each AP is checked: one not broadcasting it refuses the whole set
    assert _put(api, air["wlan"]["id"], wifi_ap_ids=[hall, air["aps"]["ap-guest"]["id"]]).status_code == 422
    # an edit that doesn't name the set keeps it
    assert _put(api, air["wlan"]["id"], mac="aa:bb:cc:00:11:22").status_code == 200
    assert len(api.c.get(f"/api/interfaces/{air['wlan']['id']}").json()["wifi_ap_ids"]) == 2
    # deleting one AP shrinks the set; the other still holds it
    assert api.c.delete(f"/api/appliances/{hall}").status_code == 200
    assert api.c.get(f"/api/interfaces/{air['wlan']['id']}").json()["wifi_ap_ids"] == [garden]
    assert api.c.put(f"/api/appliances/{garden}", json={"wifi_ids": [air["other_wifi"]["id"]]}).status_code == 409
    # disconnecting drops the set with the Wi-Fi
    assert _put(api, air["wlan"]["id"], wifi_id=None).status_code == 200
    assert api.c.get(f"/api/interfaces/{air['wlan']['id']}").json()["wifi_ap_ids"] == []


def test_a_set_round_trips_and_an_old_document_still_imports(api, air, make_client):
    from tests.conftest import login, register

    hall, garden = air["aps"]["ap-hall"]["id"], air["aps"]["ap-garden"]["id"]
    assert _put(api, air["wlan"]["id"], wifi_id=air["wifi"]["id"], wifi_ap_ids=[hall, garden]).status_code == 200
    doc = api.c.get("/api/export").json()
    other = make_client()
    register(other, "dave")
    login(other, "dave")
    assert other.post("/api/import", json=doc).status_code == 200
    host = {h["hostname"]: h for h in other.get("/api/hosts/overview").json()}["laptop-01"]
    assert [a["name"] for a in host["interfaces"][0]["wifi"]["aps"]] == ["ap-garden", "ap-hall"]

    # a document written before #363 names one AP in `wifi_ap_ref`
    old = dict(doc)
    old["interfaces"] = [dict(i) for i in doc["interfaces"]]
    w0 = next(i for i in old["interfaces"] if i["name"] == "wlan0")
    w0["wifi_ap_ref"] = w0.pop("wifi_ap_refs")[0]
    third = make_client()
    register(third, "erin")
    login(third, "erin")
    assert third.post("/api/import", json=old).status_code == 200
    host = {h["hostname"]: h for h in third.get("/api/hosts/overview").json()}["laptop-01"]
    assert len(host["interfaces"][0]["wifi"]["aps"]) == 1


def test_clients_of_every_wifi_an_ap_broadcasts(api, air):
    """In one order by hostname, whichever Wi-Fi each is on; not the one that
    joins another AP."""
    home, guest, iot = air["wifi"]["id"], air["other_wifi"]["id"], api._post("/api/wifis", {"ssid": "iot"})["id"]
    r = api.c.put(f"/api/networks/{air['net']['id']}", json={"wifi_ids": [home, guest, iot]})
    assert r.status_code == 200, r.text
    hall, garden = air["aps"]["ap-hall"]["id"], air["aps"]["ap-garden"]["id"]
    for ap, wifis in ((hall, [home, guest]), (garden, [home, guest, iot])):
        assert api.c.put(f"/api/appliances/{ap}", json={"wifi_ids": wifis}).status_code == 200
    for hostname, wifi, joins in (
        ("client-5", home, []), ("client-2", guest, [hall]), ("client-4", guest, []), ("client-1", home, []),
        ("client-3", home, [garden]), ("client-6", guest, [garden]), ("client-7", iot, []),
    ):
        nic = api.interface(api.host(hostname)["id"], "wlan0", network_id=air["net"]["id"], addressing="dhcp")
        r = _put(api, nic["id"], wifi_id=wifi, wifi_ap_ids=joins)
        assert r.status_code == 200, r.text

    aps = {a["name"]: a for a in api.c.get("/api/appliances/overview").json()}
    shown = {name: [(c["hostname"], c["ssid"], c["pinned"]) for c in aps[name]["wifi_clients"]] for name in aps}
    assert shown == {
        "ap-hall": [
            ("client-1", "home-wifi", False), ("client-2", "guest", True),
            ("client-4", "guest", False), ("client-5", "home-wifi", False),
        ],
        "ap-garden": [
            ("client-1", "home-wifi", False), ("client-3", "home-wifi", True), ("client-4", "guest", False),
            ("client-5", "home-wifi", False), ("client-6", "guest", True), ("client-7", "iot", False),
        ],
        "ap-guest": [("client-4", "guest", False)],
        "sw-core": [],
    }
