"""A bandwidth is a finite number (#548): `1e999` in JSON is Infinity in
Python, was stored, and then no export could be written."""

import pytest

H = {"Content-Type": "application/json"}


@pytest.mark.parametrize("value", ["1e999", "Infinity", "NaN"])
def test_a_site_refuses_a_bandwidth_that_is_not_finite(api, value):
    r = api.c.post(
        "/api/sites", headers=H,
        content='{"name": "site-a", "latitude": 45, "longitude": 9, "download_mbps": %s}' % value,
    )
    assert r.status_code == 422, r.text
    site = api.site()
    r = api.c.put(f"/api/sites/{site['id']}", headers=H, content='{"upload_mbps": %s}' % value)
    assert r.status_code == 422, r.text
    assert api.c.get("/api/export").status_code == 200


@pytest.mark.parametrize("value", ["1e999", "NaN"])
def test_an_internet_line_refuses_it_too(api, value):
    router = api.appliance(api.site()["id"], name="gw", kind="router", ports=1)
    port = api.c.get(f"/api/appliances/{router['id']}").json()["ports"][0]
    url = f"/api/appliances/{router['id']}/ports/{port['id']}"
    assert api.c.put(url, json={"role": "wan"}).status_code == 200
    r = api.c.put(f"{url}/uplink", headers=H, content='{"kind": "fiber", "download_mbps": %s}' % value)
    assert r.status_code == 422, r.text


def test_a_document_with_one_is_refused(api):
    api.site()
    doc = api.c.get("/api/export").text.replace('"download_mbps":null', '"download_mbps":1e999')
    assert "1e999" in doc
    assert api.c.post("/api/import", headers=H, content=doc).status_code == 422
