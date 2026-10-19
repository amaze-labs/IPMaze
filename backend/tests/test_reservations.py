"""Reservations (#246): one address kept for later, with a note. Used space
everywhere an owner's address is, consumed by the owner that takes it."""

from tests.conftest import login, register


def _net(api, **kw):
    site = api.site("Site A")
    return api.network(site["id"], "10.20.0.0/24", gateway="10.20.0.1", **kw)


def _reserve(api, net, ip, note="new printer"):
    return api.c.post("/api/reservations", json={"network_id": net["id"], "ip": ip, "note": note})


def test_create_list_edit_delete(api):
    net = _net(api)
    r = _reserve(api, net, "10.20.0.50")
    assert r.status_code == 201, r.text
    rid = r.json()["id"]
    assert [x["ip"] for x in api.c.get("/api/reservations", params={"network_id": net["id"]}).json()] == ["10.20.0.50"]
    assert api.c.put(f"/api/reservations/{rid}", json={"note": "  label printer "}).json()["note"] == "label printer"
    assert api.c.put(f"/api/reservations/{rid}", json={"note": "   "}).status_code == 422
    assert api.c.delete(f"/api/reservations/{rid}").status_code == 200
    assert api.c.get("/api/reservations").json() == []


def test_create_is_validated_like_an_address(api):
    net = _net(api)
    h = api.host("srv-01")
    api.interface(h["id"], "eth0", network_id=net["id"], ip="10.20.0.10")
    assert _reserve(api, net, "10.30.0.5").status_code == 422  # outside
    assert _reserve(api, net, "10.20.0.255").status_code == 422  # broadcast
    assert _reserve(api, net, "10.20.0.1").status_code == 422  # gateway
    assert _reserve(api, net, "10.20.0.10").status_code == 409  # owned
    assert _reserve(api, net, "10.20.0.50").status_code == 201
    assert _reserve(api, net, "10.20.0.50").status_code == 409  # already reserved
    assert api.c.post("/api/reservations", json={"network_id": net["id"], "ip": "10.20.0.51", "note": ""}).status_code == 422


def test_reservation_is_used_space(api):
    net = _net(api)

    def counts():
        [u] = api.c.get("/api/networks/usage").json()
        [site] = api.c.get("/api/sites/overview").json()
        return u["used"], u["free"], site["allocated"]

    used, free, allocated = counts()
    _reserve(api, net, "10.20.0.2")
    assert api.c.get(f"/api/networks/{net['id']}/next-ip").json()["ip"] == "10.20.0.3"
    assert counts() == (used + 1, free - 1, allocated + 1)
    [u] = api.c.get("/api/networks/usage").json()
    assert u["reservations"] == 1
    rows = api.c.get(f"/api/networks/{net['id']}/addresses").json()
    [row] = [x for x in rows if x["kind"] == "reservation"]
    assert row["ip"] == "10.20.0.2" and row["label"] == "new printer" and row["reservation_id"]


def test_an_owner_consumes_the_reservation(api):
    net = _net(api)
    for ip in ("10.20.0.50", "10.20.0.51", "10.20.0.52", "10.20.0.53"):
        _reserve(api, net, ip)
    h = api.host("printer-2")
    api.interface(h["id"], "eth0", network_id=net["id"], ip="10.20.0.50")
    vip = api._post("/api/vips", {"hostname": "vip-web", "ip": "10.20.0.60", "network_id": net["id"]})
    assert api.c.put(f"/api/vips/{vip['id']}", json={"ip": "10.20.0.51"}).status_code == 200
    a = api.appliance(api.c.get("/api/sites").json()[0]["id"], "sw-new", ports=None)
    r = api.c.put(f"/api/appliances/{a['id']}", json={"management_network_id": net["id"], "management_ip": "10.20.0.52"})
    assert r.status_code == 200, r.text
    left = [x["ip"] for x in api.c.get("/api/reservations").json()]
    assert left == ["10.20.0.53"]


def test_a_failed_save_keeps_the_reservation(api):
    net = _net(api)
    _reserve(api, net, "10.20.0.50")
    h = api.host("x")
    # The VIP save fails on its cluster, after the address passed: the
    # reservation must survive the rolled-back transaction.
    r = api.c.post("/api/vips", json={"hostname": "v", "ip": "10.20.0.50", "network_id": net["id"],
                                      "cluster_id": "00000000-0000-0000-0000-000000000000"})
    assert r.status_code == 404
    assert [x["ip"] for x in api.c.get("/api/reservations").json()] == ["10.20.0.50"]
    assert h


def test_export_import_round_trip(api, make_client):
    net = _net(api)
    _reserve(api, net, "10.20.0.50", "spare")
    doc = api.c.get("/api/export").json()
    assert doc["ip_reservations"] == [{"network_ref": doc["networks"][0]["_ref"], "ip": "10.20.0.50", "note": "spare"}]
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    assert other.post("/api/import", json=doc).status_code == 200
    assert [(x["ip"], x["note"]) for x in other.get("/api/reservations").json()] == [("10.20.0.50", "spare")]


def test_scoped(api, make_client):
    net = _net(api)
    rid = _reserve(api, net, "10.20.0.50").json()["id"]
    other = make_client()
    register(other, "mallory")
    login(other, "mallory")
    assert other.get("/api/reservations").json() == []
    assert other.delete(f"/api/reservations/{rid}").status_code == 404
    assert other.post("/api/reservations", json={"network_id": net["id"], "ip": "10.20.0.60", "note": "x"}).status_code == 404
