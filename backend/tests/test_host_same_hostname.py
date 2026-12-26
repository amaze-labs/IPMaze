"""Two hosts of one workspace may have the same hostname (#656): what tells
them apart is the id, and their addresses."""

import pytest


@pytest.fixture(params=["personal", "workspace"])
def scoped(request, user_client):
    """The same calls in the personal workspace and in a shared one."""
    if request.param == "workspace":
        r = user_client.post("/api/tenants", json={"name": "Acme"})
        assert r.status_code == 201, r.text
        user_client.headers["X-Tenant-ID"] = r.json()["id"]
    return user_client


def _host(client, hostname="web", **kw):
    return client.post("/api/hosts", json={"hostname": hostname, **kw})


def test_a_second_host_with_the_same_hostname_is_created(scoped):
    first, second = _host(scoped), _host(scoped)
    assert (first.status_code, second.status_code) == (201, 201), second.text
    assert first.json()["id"] != second.json()["id"]
    assert [h["hostname"] for h in scoped.get("/api/hosts").json()] == ["web", "web"]


def test_a_host_is_renamed_to_a_hostname_in_use(scoped):
    _host(scoped)
    other = _host(scoped, "db").json()
    r = scoped.put(f"/api/hosts/{other['id']}", json={"hostname": "web"})
    assert (r.status_code, r.json().get("hostname")) == (200, "web"), r.text


def test_a_backup_restores_both_with_their_own_address(scoped):
    site = scoped.post("/api/sites", json={"name": "site-a", "latitude": 45.0, "longitude": 9.0}).json()
    net = scoped.post("/api/networks", json={"site_id": site["id"], "subnet": "10.20.0.0/24"}).json()
    for ip in ("10.20.0.10", "10.20.0.11"):
        host = _host(scoped, description=f"at {ip}").json()
        r = scoped.post("/api/interfaces", json={"host_id": host["id"], "network_id": net["id"], "ip": ip})
        assert r.status_code == 201, r.text

    document = scoped.get("/api/export").json()
    r = scoped.post("/api/import", json=document)
    assert r.status_code == 200, r.text

    hosts = {h["id"]: (h["hostname"], h["description"]) for h in scoped.get("/api/hosts").json()}
    assert {(*hosts[i["host_id"]], i["ip"]) for i in scoped.get("/api/interfaces").json()} == {
        ("web", "at 10.20.0.10", "10.20.0.10"),
        ("web", "at 10.20.0.11", "10.20.0.11"),
    }


def test_bridges_on_nodes_with_the_same_hostname_keep_one_order(scoped):
    nodes = [_host(scoped, "node", kind="physical").json()["id"] for _ in range(3)]
    vm = _host(scoped, "vm", kind="virtual", parent_host_ids=nodes)
    assert vm.status_code == 201, vm.text

    def interface(host_id, name):
        r = scoped.post("/api/interfaces", json={"host_id": host_id, "name": name})
        assert r.status_code == 201, r.text
        return r.json()["id"]

    nic = interface(vm.json()["id"], "eth0")
    bridges = sorted(interface(node, "vmbr0") for node in nodes)
    # Attached from the last to the first: the order they are read in isn't theirs.
    for bridge in reversed(bridges):
        r = scoped.post(f"/api/interfaces/{nic}/bridge", json={"bridge_interface_id": bridge})
        assert r.status_code == 201, r.text

    host = next(h for h in scoped.get("/api/hosts/overview").json() if h["id"] == vm.json()["id"])
    assert [b["bridge_interface_id"] for b in host["interfaces"][0]["bridges"]] == bridges
