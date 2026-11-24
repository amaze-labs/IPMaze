"""Sanity checks for the fixtures themselves."""

from dependencies import ACCESS_TOKEN_COOKIE


def test_register_login_and_me(client):
    from tests.conftest import PASSWORD

    r = client.post("/api/register", json={"username": "bob", "password": PASSWORD})
    assert r.status_code == 200
    r = client.post("/api/login", json={"username": "bob", "password": PASSWORD})
    assert r.status_code == 200
    assert ACCESS_TOKEN_COOKIE in client.cookies
    r = client.get("/api/users/me")
    assert r.status_code == 200
    assert r.json()["username"] == "bob"


def test_tables_are_truncated_between_tests(client):
    # `bob` from the previous test must be gone, so registering again works.
    from tests.conftest import PASSWORD

    r = client.post("/api/register", json={"username": "bob", "password": PASSWORD})
    assert r.status_code == 200


def test_factories_build_a_host_with_interfaces(api):
    site = api.site()
    net = api.network(site["id"])
    host = api.host()
    iface = api.interface(host["id"], "eth0", network_id=net["id"], ip="10.0.0.10")
    assert iface["host_id"] == host["id"]
    assert iface["ip"] == "10.0.0.10"
