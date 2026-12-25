"""A router with an integrated access point (#630): it broadcasts Wi-Fis and
takes clients like an access point, and stays a router in everything else."""

import pytest


@pytest.fixture
def lan(api):
    """A site, a Wi-Fi and the network it is on."""
    site = api.site()["id"]
    wifi = api._post("/api/wifis", {"ssid": "home-wifi"})["id"]
    net = api.network(site, "10.20.30.0/24", wifi_id=wifi)["id"]
    return {"site": site, "wifi": wifi, "net": net}


@pytest.fixture
def router(api, lan):
    def _router(name="gw", **kw):
        return _create(api, lan, name=name, **{"integrated_ap": True, "wifi_ids": [lan["wifi"]], **kw}).json()

    return _router


def _create(api, lan, **kw):
    return api.c.post("/api/appliances", json={"site_id": lan["site"], "name": "gw", "kind": "router", **kw})


def _put(api, appliance, **body):
    return api.c.put(f"/api/appliances/{appliance['id']}", json=body)


def _read(api, appliance):
    return api.c.get(f"/api/appliances/{appliance['id']}").json()


def _client(api, lan, hostname, *aps):
    """A host on the Wi-Fi, through these access points or any."""
    return api.interface(
        api.host(hostname)["id"], "wlan0", network_id=lan["net"], addressing="dhcp",
        wifi_id=lan["wifi"], wifi_ap_ids=[a["id"] for a in aps],
    )


def _refused(r, status, code):
    body = r.json()
    # A model's own refusal is pydantic's list, with the code as its type.
    found = body["code"] if "code" in body else body["detail"][0]["type"]
    assert (r.status_code, found) == (status, code), r.text


def test_a_router_with_it_broadcasts_and_takes_clients(api, lan):
    r = _create(api, lan, integrated_ap=True, wifi_ids=[lan["wifi"]], port_count=2)
    assert r.status_code == 201, r.text
    gw = r.json()
    assert (gw["kind"], gw["integrated_ap"], gw["wifi_ids"]) == ("router", True, [lan["wifi"]])
    assert [p["number"] for p in gw["ports"]] == [1, 2]  # no intrinsic uplink
    _client(api, lan, "laptop-01", gw)
    _client(api, lan, "phone-01")

    shown = api.c.get("/api/appliances/overview").json()[0]
    assert (shown["integrated_ap"], [w["name"] for w in shown["wifis"]]) == (True, ["home-wifi"])
    assert [(c["hostname"], c["pinned"]) for c in shown["wifi_clients"]] == [("laptop-01", True), ("phone-01", False)]
    hosts = {h["hostname"]: h for h in api.c.get("/api/hosts/overview").json()}
    assert [a["name"] for a in hosts["laptop-01"]["interfaces"][0]["wifi"]["aps"]] == ["gw"]
    wifi = api.c.get("/api/wifis/overview").json()[0]
    assert {c["hostname"]: [a["name"] for a in c["aps"]] for c in wifi["clients"]} == {"laptop-01": ["gw"], "phone-01": []}


@pytest.mark.parametrize("kind", ["switch", "ap"])
def test_routers_only(api, lan, kind):
    _refused(_create(api, lan, kind=kind, integrated_ap=True), 422, "integrated_ap_router_only")
    other = api.appliance(lan["site"], "other", kind=kind, ports=None)
    _refused(_put(api, other, integrated_ap=True), 422, "integrated_ap_router_only")
    assert _put(api, other, integrated_ap=False).status_code == 200


def test_never_with_virtual(api, lan, router):
    _refused(_create(api, lan, integrated_ap=True, virtual=True), 422, "integrated_ap_virtual")
    _refused(_put(api, router(), virtual=True), 422, "integrated_ap_virtual")
    vm = router("vm", integrated_ap=False, wifi_ids=[], virtual=True)
    _refused(_put(api, vm, integrated_ap=True), 422, "integrated_ap_virtual")


def test_one_save_swaps_it_with_virtual(api, lan, router):
    gw = router()
    r = _put(api, gw, integrated_ap=False, virtual=True)
    assert r.status_code == 200, r.text
    assert (r.json()["integrated_ap"], r.json()["virtual"], r.json()["wifi_ids"]) == (False, True, [])
    r = _put(api, gw, virtual=False, integrated_ap=True, wifi_ids=[lan["wifi"]])
    assert r.status_code == 200, r.text
    assert (r.json()["integrated_ap"], r.json()["virtual"], r.json()["wifi_ids"]) == (True, False, [lan["wifi"]])


def test_an_edit_that_does_not_name_it_keeps_it(api, lan, router):
    gw = router()
    r = _put(api, gw, model="Home router")
    assert (r.status_code, r.json()["integrated_ap"], r.json()["wifi_ids"]) == (200, True, [lan["wifi"]])
    assert _put(api, gw, integrated_ap=None).status_code == 422


def test_without_it_a_router_broadcasts_nothing(api, lan, router):
    _refused(_create(api, lan, wifi_ids=[lan["wifi"]]), 422, "wifi_ap_only")
    assert _create(api, lan).json()["integrated_ap"] is False
    gw = router("gw-2")
    _refused(_put(api, gw, integrated_ap=False, wifi_ids=[lan["wifi"]]), 422, "wifi_ap_only")
    assert _read(api, gw)["wifi_ids"] == [lan["wifi"]]
    plain = router("gw-3", integrated_ap=False, wifi_ids=[])
    _refused(_put(api, plain, wifi_ids=[lan["wifi"]]), 422, "wifi_ap_only")
    wlan = api.interface(api.host("laptop-01")["id"], "wlan0", network_id=lan["net"], addressing="dhcp")
    r = api.c.put(f"/api/interfaces/{wlan['id']}", json={"wifi_id": lan["wifi"], "wifi_ap_ids": [plain["id"]]})
    _refused(r, 422, "wifi_ap_not_ap")


def test_turning_it_off_removes_its_wifis(api, lan, router):
    gw = router()
    roaming = _client(api, lan, "phone-01")
    r = _put(api, gw, integrated_ap=False)
    assert (r.status_code, r.json()["integrated_ap"], r.json()["wifi_ids"]) == (200, False, [])
    assert api.c.get(f"/api/interfaces/{roaming['id']}").json()["wifi_id"] == lan["wifi"]
    # On again, it starts with none.
    assert _put(api, gw, integrated_ap=True).json()["wifi_ids"] == []


def test_not_turned_off_under_a_client_that_joins_it(api, lan, router):
    gw = router()
    joined = _client(api, lan, "laptop-01", gw)
    _refused(_put(api, gw, integrated_ap=False, model="changed"), 409, "ap_clients_pinned_wifi")
    after = _read(api, gw)
    assert (after["integrated_ap"], after["wifi_ids"], after["model"]) == (True, [lan["wifi"]], None)
    assert api.c.get(f"/api/interfaces/{joined['id']}").json()["wifi_ap_ids"] == [gw["id"]]


def test_it_keeps_the_rules_of_a_router(api, lan, router):
    gw = router(port_count=2)
    ap = api.appliance(lan["site"], "ap-1", kind="ap", ports=None)
    _refused(_put(api, gw, poe_needed="at"), 422, "poe_needed_ap_only")
    _refused(_put(api, gw, wireless_uplink_id=ap["id"]), 422, "wireless_uplink_ap_only")
    port = f"/api/appliances/{gw['id']}/ports/{gw['ports'][0]['id']}"
    assert api.c.put(port, json={"role": "wan"}).status_code == 200
    r = api.c.put(f"{port}/uplink", json={"kind": "fiber", "role": "primary"})
    assert r.status_code == 200, r.text


# ---- an access point uplinked to it over the air ------------------------


@pytest.fixture
def chain(api, lan, router):
    """gw ~ ap-1 ~ ap-2."""
    gw = router()
    one = _create(api, lan, name="ap-1", kind="ap", wireless_uplink_id=gw["id"]).json()
    return gw, one, _create(api, lan, name="ap-2", kind="ap", wireless_uplink_id=one["id"]).json()


def test_an_access_point_goes_through_the_router(api, chain):
    gw, one, two = chain
    rows = {a["name"]: a for a in api.c.get("/api/appliances/overview").json()}
    assert [h["name"] for h in rows["ap-2"]["wireless_path"]] == ["ap-1", "gw"]
    assert rows["ap-2"]["wireless_path_peer"] is None
    assert [(a["name"], [x["name"] for x in a["then"]]) for a in rows["gw"]["wireless_aps"]] == [("ap-1", ["ap-2"])]
    edges = [e for e in api.c.get("/api/topology").json()["edges"] if e["kind"] == "wireless"]
    assert {(e["source"], e["target"]) for e in edges} == {
        (f"appliance:{one['id']}", f"appliance:{gw['id']}"),
        (f"appliance:{two['id']}", f"appliance:{one['id']}"),
    }


def test_an_uplink_moves_to_the_router(api, chain):
    gw, _, two = chain
    r = _put(api, two, wireless_uplink_id=gw["id"])
    assert (r.status_code, r.json()["wireless_uplink_id"]) == (200, gw["id"])


def test_not_to_a_router_without_it(api, lan, router):
    plain, ap = router(integrated_ap=False, wifi_ids=[]), api.appliance(lan["site"], "ap-1", kind="ap", ports=None)
    _refused(_put(api, ap, wireless_uplink_id=plain["id"]), 422, "wireless_uplink_ap_only")
    r = _create(api, lan, name="ap-2", kind="ap", wireless_uplink_id=plain["id"])
    _refused(r, 422, "wireless_uplink_ap_only")


def test_not_turned_off_under_an_uplink(api, lan, chain):
    gw, one, two = chain
    r = _put(api, gw, integrated_ap=False)
    _refused(r, 409, "integrated_ap_has_uplinks")
    assert r.json()["detail"].startswith("1 access point is ")
    assert (_read(api, gw)["integrated_ap"], _read(api, gw)["wifi_ids"]) == (True, [lan["wifi"]])
    _put(api, two, wireless_uplink_id=gw["id"])
    assert _put(api, gw, integrated_ap=False).json()["detail"].startswith("2 access points are ")
    for ap in (one, two):
        _put(api, ap, wireless_uplink_id=None)
    assert _put(api, gw, integrated_ap=False).status_code == 200


# ---- backup -------------------------------------------------------------


def _import(api, doc):
    return api.c.post("/api/import", json=doc)


def test_a_backup_brings_it_back(api, lan, chain):
    _client(api, lan, "laptop-01", chain[0])
    doc = api.c.get("/api/export").json()
    assert {a["name"]: a["integrated_ap"] for a in doc["appliances"]} == {"gw": True, "ap-1": False, "ap-2": False}
    r = _import(api, doc)
    assert (r.status_code, r.json()["warnings"]) == (200, []), r.text
    again = api.c.get("/api/export").json()
    for key in ("appliances", "interfaces", "wifis"):
        assert again[key] == doc[key]


def test_a_document_without_the_field_still_imports(api, lan, router):
    router(integrated_ap=False, wifi_ids=[])
    doc = api.c.get("/api/export").json()
    del doc["appliances"][0]["integrated_ap"]
    assert _import(api, doc).status_code == 200
    assert api.c.get("/api/appliances/overview").json()[0]["integrated_ap"] is False


def _named(doc, name):
    return next(a for a in doc["appliances"] if a["name"] == name)


def _on_a_switch(doc):
    _named(doc, "gw").update(kind="switch")


def _on_a_virtual_router(doc):
    _named(doc, "gw").update(virtual=True)


def _wifis_on_a_plain_router(doc):
    _named(doc, "ap-1")["wireless_uplink_ref"] = None
    doc["interfaces"][0]["wifi_ap_refs"] = []
    _named(doc, "gw").update(integrated_ap=False)


def _a_client_on_a_plain_router(doc):
    _named(doc, "ap-1")["wireless_uplink_ref"] = None
    _named(doc, "gw").update(integrated_ap=False, wifi_refs=[])


def _an_uplink_to_a_plain_router(doc):
    doc["interfaces"][0]["wifi_ap_refs"] = []
    _named(doc, "gw").update(integrated_ap=False, wifi_refs=[])


@pytest.mark.parametrize("spoil, says", [
    (_on_a_switch, "Only a router can have an integrated access point"),
    (_on_a_virtual_router, "A virtual router has no integrated access point"),
    (_wifis_on_a_plain_router, "can broadcast Wi-Fi"),
    (_a_client_on_a_plain_router, "is not an access point"),
    (_an_uplink_to_a_plain_router, "has a wireless uplink"),
])
def test_an_import_refuses_what_the_api_refuses(api, lan, chain, spoil, says):
    _client(api, lan, "laptop-01", chain[0])
    doc = api.c.get("/api/export").json()
    spoil(doc)
    r = _import(api, doc)
    assert r.status_code == 422 and says in r.json()["detail"], r.text
    # Refused whole: the workspace is as it was.
    assert (_read(api, chain[0])["integrated_ap"], _read(api, chain[1])["wireless_uplink_id"]) == (True, chain[0]["id"])
