"""A host's interfaces in the order the user saved (#199): `position`, set by
PUT /api/hosts/{id}/interfaces/order, then IP, then name for the rest. The
host overview, the interface list and export/import all follow it."""

from tests.conftest import login, register


def _overview_names(client, host_id):
    [row] = [h for h in client.get("/api/hosts/overview").json() if h["id"] == host_id]
    return [i["name"] for i in row["interfaces"]]


def _list_names(client, host_id):
    return [i["name"] for i in client.get("/api/interfaces").json() if i["host_id"] == host_id]


def _host(api):
    site = api.site()
    net = api.network(site["id"], "10.20.0.0/24")
    host = api.host("pve-01")
    ifaces = {
        name: api.interface(host["id"], name, network_id=net["id"], ip=ip)
        for name, ip in (("eth-mgmt", "10.20.0.5"), ("vmbr0", "10.20.0.11"))
    }
    ifaces["eth9"] = api.interface(host["id"], "eth9")  # no address
    return host, ifaces


def test_never_ordered_is_ip_then_name(api):
    host, _ = _host(api)
    assert _overview_names(api.c, host["id"]) == ["eth-mgmt", "vmbr0", "eth9"]
    assert _list_names(api.c, host["id"]) == ["eth-mgmt", "vmbr0", "eth9"]


def test_the_saved_order_is_the_one_every_list_uses(api, make_client):
    host, ifaces = _host(api)
    order = [ifaces["vmbr0"]["id"], ifaces["eth9"]["id"], ifaces["eth-mgmt"]["id"]]
    r = api.c.put(f"/api/hosts/{host['id']}/interfaces/order", json={"interface_ids": order})
    assert r.status_code == 200, r.text
    assert [(i["name"], i["position"]) for i in r.json()] == [("vmbr0", 0), ("eth9", 1), ("eth-mgmt", 2)]
    assert _overview_names(api.c, host["id"]) == ["vmbr0", "eth9", "eth-mgmt"]
    assert _list_names(api.c, host["id"]) == ["vmbr0", "eth9", "eth-mgmt"]

    # One added later lands at the end.
    api.interface(host["id"], "eth0", network_id=ifaces["vmbr0"]["network_id"], ip="10.20.0.2")
    assert _overview_names(api.c, host["id"]) == ["vmbr0", "eth9", "eth-mgmt", "eth0"]

    # Export / import keeps it.
    doc = api.c.get("/api/export").json()
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    assert other.post("/api/import", json=doc).status_code == 200
    [h] = other.get("/api/hosts/overview").json()
    assert [i["name"] for i in h["interfaces"]] == ["vmbr0", "eth9", "eth-mgmt", "eth0"]


def test_a_wrong_id_set_is_refused_and_changes_nothing(api, make_client):
    host, ifaces = _host(api)
    other_host = api.host("pve-02")
    stranger = api.interface(other_host["id"], "eth0")
    ids = [ifaces[n]["id"] for n in ("vmbr0", "eth9", "eth-mgmt")]
    url = f"/api/hosts/{host['id']}/interfaces/order"
    for bad in (ids[:2], ids + [stranger["id"]], ids[:2] + [ids[0]], [*ids[:2], stranger["id"]]):
        r = api.c.put(url, json={"interface_ids": bad})
        assert r.status_code == 422, (bad, r.text)
    assert _overview_names(api.c, host["id"]) == ["eth-mgmt", "vmbr0", "eth9"]

    # Someone else's host is a 404.
    intruder = make_client()
    register(intruder, "mallory")
    login(intruder, "mallory")
    assert intruder.put(url, json={"interface_ids": ids}).status_code == 404
