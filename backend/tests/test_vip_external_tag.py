"""A script finds the VIPs it manages by their external tag, like the hosts,
networks and appliances it mirrors (#650)."""

import pytest

TAG = {"external_source": "k8s-lb", "external_id": "ingress/ingress-nginx"}


@pytest.fixture
def network(api):
    return api.network(api.site()["id"], "10.20.0.0/24")


def _vip(api, network, hostname="ingress", ip="10.20.0.25", **kw):
    return api._post("/api/vips", {"hostname": hostname, "ip": ip, "network_id": network["id"], **kw})


def _tag(row):
    return {k: row[k] for k in TAG}


def test_create_read_and_list_return_the_tag(api, network):
    created = _vip(api, network, **TAG)
    assert _tag(created) == TAG
    assert _tag(api.c.get(f"/api/vips/{created['id']}").json()) == TAG
    [listed] = api.c.get("/api/vips").json()
    assert _tag(listed) == TAG


def test_a_vip_typed_by_a_person_has_none(api, network):
    assert _tag(_vip(api, network)) == {"external_source": None, "external_id": None}


def test_the_list_is_filtered_by_source(api, network):
    mine = _vip(api, network, **TAG)
    _vip(api, network, "other", "10.20.0.26", external_source="other-tool", external_id="1")
    _vip(api, network, "manual", "10.20.0.27")

    def ids(**params):
        r = api.c.get("/api/vips", params=params)
        assert r.status_code == 200, r.text
        return [v["id"] for v in r.json()]

    assert ids(external_source="k8s-lb") == [mine["id"]]
    assert ids(external_source="nobody") == []
    assert len(ids()) == 3


def test_an_update_changes_keeps_or_clears_the_tag(api, network):
    vip = _vip(api, network, **TAG)

    def put(**body):
        r = api.c.put(f"/api/vips/{vip['id']}", json=body)
        assert r.status_code == 200, r.text
        return _tag(r.json())

    # A person's edit in the app never names it: the script still finds its row.
    assert put(description="edited by hand") == TAG
    assert put(external_id="ingress/other") == {**TAG, "external_id": "ingress/other"}
    assert put(external_source=None, external_id=None) == {"external_source": None, "external_id": None}


@pytest.mark.parametrize("field, longest", [("external_source", 32), ("external_id", 128)])
def test_the_tag_has_the_lengths_of_a_hosts(api, network, field, longest):
    vip = _vip(api, network, **{field: "x" * longest})
    assert vip[field] == "x" * longest
    body = {"hostname": "long", "ip": "10.20.0.30", "network_id": network["id"], field: "x" * (longest + 1)}
    assert api.c.post("/api/vips", json=body).status_code == 422
    assert api.c.put(f"/api/vips/{vip['id']}", json={field: "x" * (longest + 1)}).status_code == 422


def test_an_export_carries_the_tag_and_an_import_restores_it(api, network):
    _vip(api, network, **TAG)
    _vip(api, network, "manual", "10.20.0.27")
    doc = api.c.get("/api/export").json()
    assert {v["hostname"]: _tag(v) for v in doc["vips"]} == {
        "ingress": TAG, "manual": {"external_source": None, "external_id": None},
    }
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [restored] = api.c.get("/api/vips", params={"external_source": "k8s-lb"}).json()
    assert (restored["hostname"], _tag(restored)) == ("ingress", TAG)


def test_a_document_from_before_the_tag_still_imports(api, network):
    _vip(api, network, **TAG)
    doc = api.c.get("/api/export").json()
    for v in doc["vips"]:
        del v["external_source"], v["external_id"]
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [restored] = api.c.get("/api/vips").json()
    assert _tag(restored) == {"external_source": None, "external_id": None}
