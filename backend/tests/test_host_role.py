"""A host's role (#211): optional, a closed set, never inferred; carried by
the CRUD, the overview and export / import."""

from tests.conftest import login, register


def test_role_is_optional_and_never_inferred(api):
    h = api.host("printer-office")
    assert h["role"] is None
    [row] = api.c.get("/api/hosts/overview").json()
    assert row["role"] is None


def test_role_round_trips_through_crud_and_overview(api):
    h = api.host("nas-01", role="storage")
    assert h["role"] == "storage"
    assert api.c.get(f"/api/hosts/{h['id']}").json()["role"] == "storage"

    r = api.c.put(f"/api/hosts/{h['id']}", json={"role": "server"})
    assert r.status_code == 200 and r.json()["role"] == "server"
    # Omitted leaves it, null clears it.
    assert api.c.put(f"/api/hosts/{h['id']}", json={"description": "x"}).json()["role"] == "server"
    assert api.c.put(f"/api/hosts/{h['id']}", json={"role": None}).json()["role"] is None

    api.c.put(f"/api/hosts/{h['id']}", json={"role": "media"})
    [row] = api.c.get("/api/hosts/overview").json()
    assert row["role"] == "media"

    # #213: surveillance gear has its own role.
    assert api.c.put(f"/api/hosts/{h['id']}", json={"role": "surveillance"}).json()["role"] == "surveillance"


def test_a_vm_can_be_a_router(api, make_client):
    """#584: a firewall that runs as a VM."""
    api.host("fw-01", kind="virtual", role="router")
    [row] = api.c.get("/api/hosts/overview").json()
    assert (row["kind"], row["role"]) == ("virtual", "router")

    doc = api.c.get("/api/export").json()
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    assert other.post("/api/import", json=doc).status_code == 200
    [row] = other.get("/api/hosts/overview").json()
    assert (row["kind"], row["role"]) == ("virtual", "router")


def test_an_unknown_role_is_refused(api):
    assert api.c.post("/api/hosts", json={"hostname": "x", "role": "toaster"}).status_code == 422
    h = api.host("y")
    assert api.c.put(f"/api/hosts/{h['id']}", json={"role": "audio"}).status_code == 422
    assert api.c.get(f"/api/hosts/{h['id']}").json()["role"] is None


def test_export_import_keeps_the_role(api, make_client):
    api.host("tv-living", role="media")
    api.host("box-01")
    doc = api.c.get("/api/export").json()
    assert {h["hostname"]: h["role"] for h in doc["hosts"]} == {"tv-living": "media", "box-01": None}

    other = make_client()
    register(other, "carol")
    login(other, "carol")
    assert other.post("/api/import", json=doc).status_code == 200
    got = {h["hostname"]: h["role"] for h in other.get("/api/hosts/overview").json()}
    assert got == {"tv-living": "media", "box-01": None}

    # A document from before the field imports with no role; a bad one is refused.
    for h in doc["hosts"]:
        h.pop("role")
    third = make_client()
    register(third, "dave")
    login(third, "dave")
    assert third.post("/api/import", json=doc).status_code == 200
    assert {h["role"] for h in third.get("/api/hosts/overview").json()} == {None}

    doc["hosts"][0]["role"] = "toaster"
    fourth = make_client()
    register(fourth, "erin")
    login(fourth, "erin")
    assert fourth.post("/api/import", json=doc).status_code == 422
