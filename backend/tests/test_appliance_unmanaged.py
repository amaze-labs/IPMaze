"""An unmanaged appliance (#529): no management interface, so no
management IP, MAC or network — refused together, checked on the merged row
on update, and on import."""

import pytest


@pytest.fixture
def site(user_client):
    return user_client.post("/api/sites", json={"name": "site-a", "latitude": 45.0, "longitude": 9.0}).json()


def _create(client, site, **extra):
    return client.post("/api/appliances", json={"kind": "switch", "name": "sw-desk", "site_id": site["id"], **extra})


def test_managed_by_default(user_client, site):
    r = _create(user_client, site)
    assert r.status_code == 201, r.text
    assert r.json()["managed"] is True


def test_unmanaged_has_no_management_address(user_client, site):
    r = _create(user_client, site, managed=False)
    assert r.status_code == 201, r.text
    assert r.json()["managed"] is False
    for extra in ({"management_ip": "10.0.0.5"}, {"management_mac": "02:00:5E:00:00:01"}):
        r = _create(user_client, site, managed=False, name="sw-other", **extra)
        assert r.status_code == 422, r.text
        assert r.json()["detail"][0]["type"] == "appliance_unmanaged_mgmt"


def test_update_checks_the_merged_row(user_client, site):
    a = _create(user_client, site, management_ip="10.0.0.5").json()
    r = user_client.put(f"/api/appliances/{a['id']}", json={"managed": False})
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "appliance_unmanaged_mgmt"
    r = user_client.put(f"/api/appliances/{a['id']}", json={"managed": False, "management_ip": None})
    assert r.status_code == 200, r.text
    assert r.json()["managed"] is False
    r = user_client.put(f"/api/appliances/{a['id']}", json={"management_ip": "10.0.0.6"})
    assert r.status_code == 422
    r = user_client.put(f"/api/appliances/{a['id']}", json={"managed": None})
    assert r.status_code == 422


def test_round_trip_and_older_documents(user_client, site):
    _create(user_client, site, managed=False)
    doc = user_client.get("/api/export").json()
    assert doc["appliances"][0]["managed"] is False
    assert user_client.post("/api/import", json=doc).status_code == 200
    assert user_client.get("/api/appliances").json()[0]["managed"] is False

    doc["appliances"][0].pop("managed")
    assert user_client.post("/api/import", json=doc).status_code == 200
    assert user_client.get("/api/appliances").json()[0]["managed"] is True

    doc["appliances"][0]["managed"] = False
    doc["appliances"][0]["management_ip"] = "10.0.0.5"
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 422, r.text
