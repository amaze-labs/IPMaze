"""A cloud site (#528): a provider's region, where VMs have no node and
servers no cable. The flag is only recorded — nothing is refused because of
it — and survives an export and an import."""

SITE = {"name": "cloud-eu", "latitude": 50.1, "longitude": 8.7}


def test_a_site_is_not_cloud_by_default(user_client):
    r = user_client.post("/api/sites", json=SITE)
    assert r.status_code == 201, r.text
    assert r.json()["cloud"] is False


def test_cloud_is_set_and_cleared(user_client):
    site = user_client.post("/api/sites", json={**SITE, "cloud": True}).json()
    assert site["cloud"] is True
    r = user_client.put(f"/api/sites/{site['id']}", json={"cloud": False})
    assert r.status_code == 200, r.text
    assert r.json()["cloud"] is False
    # Omitted keeps it.
    user_client.put(f"/api/sites/{site['id']}", json={"cloud": True})
    r = user_client.put(f"/api/sites/{site['id']}", json={"description": "Frankfurt region"})
    assert r.json()["cloud"] is True


def test_cloud_refuses_null(user_client):
    site = user_client.post("/api/sites", json=SITE).json()
    r = user_client.put(f"/api/sites/{site['id']}", json={"cloud": None})
    assert r.status_code == 422


def test_cloud_round_trips_and_an_older_document_imports_as_false(user_client):
    user_client.post("/api/sites", json={**SITE, "cloud": True})
    doc = user_client.get("/api/export").json()
    assert doc["sites"][0]["cloud"] is True
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert user_client.get("/api/sites").json()[0]["cloud"] is True

    for s in doc["sites"]:
        s.pop("cloud")
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    assert user_client.get("/api/sites").json()[0]["cloud"] is False
