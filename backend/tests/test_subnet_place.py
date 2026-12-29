"""A subnet is unique in its place, not in the whole workspace (#724): in the
virtual network it names, else among its site's subnets that name none."""

from uuid import UUID

import pytest

S = "192.168.1.0/24"


@pytest.fixture(params=["personal", "workspace"])
def scope(api, request):
    """The one rule holds in both scopes."""
    if request.param == "workspace":
        api.c.headers["X-Tenant-ID"] = api.c.post("/api/tenants", json={"name": "acme"}).json()["id"]
    return api


def _vnet(api, site, name):
    return api.appliance(site["id"], name=name, kind="vnet", ports=None)


def _create(api, site, subnet=S, **kw):
    return api.c.post("/api/networks", json={"site_id": site["id"], "subnet": subnet, **kw})


def _put(api, network, **kw):
    return api.c.put(f"/api/networks/{network['id']}", json=kw)


def _refused(r, place):
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "subnet_exists"
    assert r.json()["params"] == {"subnet": S, "place": place}


@pytest.fixture
def cloud(scope):
    site = scope.site("cloud-a", cloud=True)
    return site, _vnet(scope, site, "vnet-a"), _vnet(scope, site, "vnet-b")


# ---- where it may repeat, and where not ----------------------------------

def test_two_sites_may_have_the_same_subnet(scope):
    for site in (scope.site("site-a"), scope.site("site-b"), scope.site("cloud-a", cloud=True)):
        assert _create(scope, site).status_code == 201


def test_one_site_has_it_once(scope):
    site = scope.site("site-a")
    scope.network(site["id"], S)
    _refused(_create(scope, site), "site-a")
    # The same range, written with host bits or not, is the same subnet.
    assert _create(scope, site, "192.168.1.7/24").status_code in (409, 422)


def test_two_virtual_networks_may_have_it_and_the_site_too(scope, cloud):
    site, a, b = cloud
    for vnet in (a["id"], b["id"], None):
        assert _create(scope, site, cloud_network_id=vnet).status_code == 201
    _refused(_create(scope, site, cloud_network_id=a["id"]), "vnet-a")
    _refused(_create(scope, site), "cloud-a")
    assert len(scope.c.get("/api/networks").json()) == 3


# ---- every way into a place ----------------------------------------------

def test_a_changed_subnet_is_judged(scope):
    site = scope.site("site-a")
    scope.network(site["id"], S)
    other = scope.network(site["id"], "192.168.2.0/24")
    _refused(_put(scope, other, subnet=S), "site-a")
    assert _put(scope, other, subnet="192.168.3.0/24").status_code == 200


def test_a_moved_network_is_judged(scope):
    a, b = scope.site("site-a"), scope.site("site-b")
    scope.network(a["id"], S)
    other = scope.network(b["id"], S)
    _refused(_put(scope, other, site_id=a["id"]), "site-a")
    # Both at once: what the save leaves is what counts.
    assert _put(scope, other, site_id=a["id"], subnet="192.168.2.0/24").status_code == 200


def test_a_subnet_that_changes_virtual_network_is_judged(scope, cloud):
    site, a, b = cloud
    scope.network(site["id"], S, cloud_network_id=a["id"])
    other = scope.network(site["id"], S, cloud_network_id=b["id"])
    _refused(_put(scope, other, cloud_network_id=a["id"]), "vnet-a")
    assert _put(scope, other, cloud_network_id=None).status_code == 200
    _refused(_create(scope, site), "cloud-a")


def test_the_subnets_chosen_from_the_virtual_network_are_judged(scope, cloud):
    site, a, b = cloud
    in_a = scope.network(site["id"], S, cloud_network_id=a["id"])
    in_b = scope.network(site["id"], S, cloud_network_id=b["id"])
    url = f"/api/appliances/{a['id']}"
    _refused(scope.c.put(url, json={"subnet_ids": [in_a["id"], in_b["id"]]}), "vnet-a")
    # One in, the other out, in one save.
    r = scope.c.put(url, json={"subnet_ids": [in_b["id"]]})
    assert r.status_code == 200, r.text
    where = {n["id"]: n["cloud_network_id"] for n in scope.c.get("/api/networks").json()}
    assert where == {in_a["id"]: None, in_b["id"]: a["id"]}
    # Taken out of its virtual network next to one that names none.
    _refused(scope.c.put(url, json={"subnet_ids": []}), "cloud-a")


# ---- what is never judged ------------------------------------------------

def test_a_deleted_virtual_network_leaves_its_subnets(scope, cloud):
    site, a, b = cloud
    kept = [scope.network(site["id"], S, cloud_network_id=v["id"]) for v in (a, b)]
    for v in (a, b):
        assert scope.c.delete(f"/api/appliances/{v['id']}").status_code == 200
    rows = scope.c.get("/api/networks").json()
    assert {n["id"] for n in rows} == {n["id"] for n in kept}
    assert {n["cloud_network_id"] for n in rows} == {None}


def test_a_duplicate_recorded_before_the_rule_is_still_edited(scope):
    from sqlmodel import Session

    from dependencies import engine
    from models import Network

    site = scope.site("site-a")
    first = scope.network(site["id"], S)
    with Session(engine) as s:
        row = s.get(Network, UUID(first["id"]))
        s.add(Network(subnet=S, kind="site", site_id=row.site_id, user_id=row.user_id, tenant_id=row.tenant_id))
        s.commit()
    # The form sends every field, the place as it was.
    r = _put(scope, first, description="lan", subnet=S, site_id=site["id"], cloud_network_id=None)
    assert r.status_code == 200, r.text
    _refused(_create(scope, site), "site-a")


# ---- what reads a network by its subnet ----------------------------------

def test_a_route_names_its_network_only_when_one_has_the_subnet(scope, cloud):
    site, a, b = cloud
    first = scope.network(site["id"], S, cloud_network_id=a["id"])
    vpn = scope.host("vpn-a")
    lan = scope.network(site["id"], "10.9.0.0/24")
    scope.interface(vpn["id"], "eth0", network_id=lan["id"], ip="10.9.0.11")
    overlay = scope.c.post("/api/overlays", json={"name": "mesh-a", "provider": "wireguard", "subnet": "100.64.0.0/10"}).json()

    wt0 = {"interface": {"name": "wt0", "ip": "100.64.0.11"}}

    def sync(iface):
        r = scope.c.put(f"/api/overlays/{overlay['id']}/sites/{site['id']}", json={
            "routers": [{"host_id": vpn["id"], **iface}],
            "entries": [{"name": "lan", "subnet": S}],
        })
        assert r.status_code == 200, r.text
        return [x["network_id"] for x in scope.c.get(f"/api/overlays/{overlay['id']}/routes").json()]

    assert sync(wt0) == [first["id"]]
    [wt0_id] = [i["id"] for i in scope.c.get("/api/interfaces").json() if i["name"] == "wt0"]
    scope.network(site["id"], S, cloud_network_id=b["id"])
    assert sync({"interface_id": wt0_id}) == [None]


def test_one_public_range_in_two_virtual_networks_is_one_row():
    from uuid import uuid4

    from models import Network
    from routers._public_address_rows import compose_site

    site = uuid4()
    idle, used, busier = (Network(id=uuid4(), subnet="198.51.100.0/28", site_id=site) for _ in range(3))
    [row] = compose_site([], [(idle, 0), (used, 2), (busier, 3)], {}, None, None).rows
    assert (row.network_id, row.network_used) == (busier.id, 5)


def test_a_workspace_with_a_repeated_subnet_becomes_personal(api):
    tenant = api.c.post("/api/tenants", json={"name": "acme"}).json()["id"]
    api.c.headers["X-Tenant-ID"] = tenant
    for name in ("site-a", "site-b"):
        api.network(api.site(name)["id"], S)
    del api.c.headers["X-Tenant-ID"]
    r = api.c.post(f"/api/tenants/{tenant}/convert-to-personal")
    assert r.status_code == 200, r.text
    assert [n["subnet"] for n in api.c.get("/api/networks").json()] == [S, S]
