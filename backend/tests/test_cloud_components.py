"""What a provider runs at a cloud site (#717): virtual networks, Internet
gateways, NAT gateways, VPN gateways and load balancers, the way out of a
subnet, and the public addresses they have. The rules are in
`routers/_cloud.py`; every address here is invented."""

from __future__ import annotations

from uuid import uuid4

import pytest

from tests.conftest import Api, login, register

NAT_IP, VPN_IP, LB_IP = "203.0.113.10", "203.0.113.20", "203.0.113.30"


def _call(api, method, path, status=200, **body):
    r = api.c.request(method, path, **({"json": body} if method != "DELETE" else {}))
    assert r.status_code == status, r.text
    return r.json()


def _create(api, site, kind, name, status=201, **body):
    return _call(api, "POST", "/api/appliances", status, site_id=site["id"], kind=kind, name=name, **body)


def _update(api, appliance, status=200, **body):
    return _call(api, "PUT", f"/api/appliances/{appliance['id']}", status, **body)


def _get(api, appliance):
    return next(a for a in api.c.get("/api/appliances").json() if a["id"] == appliance["id"])


def _net(api, network, status=200, **body):
    return _call(api, "PUT", f"/api/networks/{network['id']}", status, **body)


def _code(body) -> str:
    detail = body.get("detail")
    return detail[0]["type"] if isinstance(detail, list) else body["code"]


def _addresses(api) -> dict[str, dict]:
    return {a["address"]: a for a in api.c.get("/api/public-addresses").json()}


@pytest.fixture
def cloud(api):
    """cloud-a: a virtual network with one subnet that goes out through a NAT
    gateway and one through an Internet gateway, a VPN gateway and a load
    balancer; on-prem, an ordinary site, at the other end of the VPN."""
    site, office = api.site("cloud-a", cloud=True), api.site("on-prem")
    vnet = _create(api, site, "vnet", "vnet-main", ranges=["10.60.0.0/16", "10.70.0.0/16"])
    inside = {"cloud_network_id": vnet["id"]}
    igw = _create(api, site, "igw", "igw-main", **inside)
    app, dmz = (api.network(site["id"], subnet, **inside) for subnet in ("10.60.1.0/24", "10.60.2.0/24"))
    nat = _create(
        api, site, "natgw", "nat-main", **inside, public_addresses=[NAT_IP],
        addresses=[{"network_id": dmz["id"], "ip": "10.60.2.5"}], way_out_network_ids=[app["id"]],
    )
    _net(api, dmz, way_out_id=igw["id"])
    vpn = _create(api, site, "vpngw", "vpn-main", **inside, public_addresses=[VPN_IP])
    lb = _create(
        api, site, "lb", "lb-web", **inside, public_addresses=[LB_IP],
        addresses=[{"network_id": app["id"], "ip": "10.60.1.8"}],
    )
    return {
        "site": site, "office": office, "vnet": vnet, "igw": igw, "nat": nat, "vpn": vpn, "lb": lb,
        "app": app, "dmz": dmz,
    }


# ---------------------------------------------------------------------
#  The components
# ---------------------------------------------------------------------

def test_every_kind_is_created_and_read(api, cloud):
    vnet, igw, nat = (_get(api, cloud[k]) for k in ("vnet", "igw", "nat"))
    assert (vnet["ranges"], vnet["cloud_network_id"]) == (["10.60.0.0/16", "10.70.0.0/16"], None)
    assert igw["cloud_network_id"] == vnet["id"] and igw["way_out_network_ids"] == [cloud["dmz"]["id"]]
    assert nat["public_addresses"] == [NAT_IP] and nat["way_out_network_ids"] == [cloud["app"]["id"]]
    assert [a["ip"] for a in nat["addresses"]] == ["10.60.2.5"]
    for key in ("vnet", "igw", "nat", "vpn", "lb"):
        a = _get(api, cloud[key])
        assert a["virtual"] is True and a["managed"] is True and a["ports"] == [] and a["ranges"] == (
            ["10.60.0.0/16", "10.70.0.0/16"] if key == "vnet" else None
        )
    held = _addresses(api)
    assert held[NAT_IP]["appliance_id"] == nat["id"] and held[NAT_IP]["site_id"] == cloud["site"]["id"]


def test_a_component_is_always_virtual(api, cloud):
    a = _create(api, cloud["site"], "igw", "igw-2", virtual=False)
    assert a["virtual"] is True
    assert _update(api, a, virtual=False)["virtual"] is True


@pytest.mark.parametrize("kind,body", [
    ("vnet", {"ranges": ["10.60.0.0/16"]}), ("igw", {}), ("natgw", {}), ("vpngw", {}), ("lb", {}),
])
def test_only_at_a_cloud_site(api, kind, body):
    site = api.site("site-a")
    r = _create(api, site, kind, "one", 422, **body)
    assert (r["code"], r["params"]) == ("cloud_site_required", {"site": "site-a"})
    assert api.c.get("/api/appliances").json() == []


def test_a_router_and_a_switch_stay_valid_at_a_cloud_site(api, cloud):
    router = api.appliance(cloud["site"]["id"], "rt-a", kind="router")
    api.appliance(cloud["site"]["id"], "sw-a")
    assert _net(api, cloud["dmz"], way_out_id=router["id"])["way_out_id"] == router["id"]


@pytest.mark.parametrize("kind,field", [
    ("igw", {"public_addresses": [NAT_IP]}), ("vnet", {"public_addresses": [NAT_IP]}),
    ("router", {"public_addresses": [NAT_IP]}), ("router", {"ranges": ["10.60.0.0/16"]}),
    ("igw", {"ranges": ["10.60.0.0/16"]}), ("natgw", {"management_ip": "10.60.1.9"}),
    ("natgw", {"managed": False}), ("lb", {"port_count": 2}), ("lb", {"integrated_ap": True}),
])
def test_a_field_of_another_kind(api, cloud, kind, field):
    body = {"ranges": ["10.80.0.0/16"]} if kind == "vnet" else {}
    r = _create(api, cloud["site"], kind, "one", 422, **{**body, **field})
    assert _code(r) == "appliance_cloud_field"


def test_a_field_of_another_kind_on_update(api, cloud):
    app = cloud["app"]["id"]
    for key, body in [
        ("igw", {"public_addresses": [NAT_IP]}), ("lb", {"way_out_network_ids": [app]}),
        ("vnet", {"cloud_network_id": cloud["vnet"]["id"]}), ("nat", {"ranges": ["10.90.0.0/16"]}),
        ("nat", {"management_mac": "02:00:00:00:00:01"}), ("vnet", {"managed": False}),
        ("vnet", {"addresses": [{"network_id": app, "ip": "10.60.1.9"}]}),
    ]:
        assert _code(_update(api, cloud[key], 422, **body)) == "appliance_cloud_field", (key, body)


def test_an_empty_field_of_another_kind_is_nothing(api, cloud):
    a = _update(api, cloud["igw"], public_addresses=[], ranges=None, management_ip=None, integrated_ap=False)
    assert a["public_addresses"] == [] and a["ranges"] is None


def test_the_kind_never_changes(api, cloud):
    box = api.appliance(cloud["site"]["id"], "rt-a", kind="router")
    for a, kind in ((box, "natgw"), (cloud["nat"], "router"), (cloud["nat"], "lb")):
        r = _update(api, a, 409, kind=kind)
        assert (r["code"], r["params"]) == ("appliance_kind_cloud", {"name": a["name"]})
    assert _update(api, cloud["nat"], kind="natgw", description="ours")["kind"] == "natgw"


def test_no_port_no_cable_no_bond(api, cloud):
    nat, host = cloud["nat"], api.host("srv-a")
    nic = api.interface(host["id"], "eth0")
    path = f"/api/appliances/{nat['id']}"
    port = {"number": 1, "media": "RJ45"}
    assert _call(api, "POST", f"{path}/ports", 409, **port)["code"] == "appliance_cloud_port"
    assert _call(api, "POST", "/api/bonds", 409, name="bond0", mode="lacp", appliance_id=nat["id"],
                 member_ids=[nic["id"]])["code"] == "appliance_cloud_port"
    assert _get(api, nat)["ports"] == []


# ---------------------------------------------------------------------
#  Virtual networks
# ---------------------------------------------------------------------

@pytest.mark.parametrize("ranges", [None, []])
def test_a_virtual_network_without_ranges(api, cloud, ranges):
    vnet = _create(api, cloud["site"], "vnet", "vnet-2", ranges=ranges)
    assert vnet["ranges"] is None
    lone = api.network(cloud["site"]["id"], "10.200.0.0/24", cloud_network_id=vnet["id"])
    assert lone["cloud_network_id"] == vnet["id"]
    assert _update(api, cloud["vnet"], ranges=ranges)["ranges"] is None


def test_two_virtual_networks_may_have_the_same_ranges(api, cloud):
    """Private ranges repeat: a subnet is in the one it names, never in the
    one its address falls in."""
    other = _create(api, cloud["site"], "vnet", "vnet-2", ranges=["10.60.0.0/16"])
    assert _get(api, other)["subnet_ids"] == []
    third = api.network(cloud["site"]["id"], "10.60.3.0/24", cloud_network_id=other["id"])
    unsaid = api.network(cloud["site"]["id"], "10.60.4.0/24")
    assert unsaid["cloud_network_id"] is None
    assert _get(api, other)["subnet_ids"] == [third["id"]]
    assert _get(api, cloud["vnet"])["subnet_ids"] == [cloud["app"]["id"], cloud["dmz"]["id"]]
    names = {s["subnet"]: (s["cloud_network"] or {}).get("name") for s in _site(api, cloud["site"])["subnets"]}
    assert names == {
        "10.60.1.0/24": "vnet-main", "10.60.2.0/24": "vnet-main", "10.60.3.0/24": "vnet-2", "10.60.4.0/24": None,
    }


def test_the_subnets_are_written_from_either_side(api, cloud):
    third = api.network(cloud["site"]["id"], "10.70.3.0/24")
    app, dmz = cloud["app"]["id"], cloud["dmz"]["id"]
    assert _update(api, cloud["vnet"], subnet_ids=[third["id"], dmz, app])["subnet_ids"] == [app, dmz, third["id"]]
    assert _update(api, cloud["vnet"], description="x")["subnet_ids"] == [app, dmz, third["id"]]
    assert _update(api, cloud["vnet"], subnet_ids=None)["subnet_ids"] == [app, dmz, third["id"]]
    assert _update(api, cloud["vnet"], subnet_ids=[app, dmz])["subnet_ids"] == [app, dmz]
    other = _create(api, cloud["site"], "vnet", "vnet-2", subnet_ids=[third["id"]])
    assert other["subnet_ids"] == [third["id"]]
    # one of another virtual network moves
    assert _update(api, cloud["vnet"], subnet_ids=[app, dmz, third["id"]])["subnet_ids"] == [app, dmz, third["id"]]
    assert _get(api, other)["subnet_ids"] == []
    assert _net(api, third, cloud_network_id=None)["cloud_network_id"] is None


def test_a_subnet_fits_in_the_ranges(api, cloud):
    says = {"subnet": "10.200.0.0/24", "name": "vnet-main"}
    lone = api.network(cloud["site"]["id"], "10.200.0.0/24")
    r = _net(api, lone, 422, cloud_network_id=cloud["vnet"]["id"])
    assert (r["code"], r["params"]) == ("cloud_subnet_outside", says)
    inside = [cloud["app"]["id"], cloud["dmz"]["id"]]
    r = _update(api, cloud["vnet"], 422, subnet_ids=[*inside, lone["id"]])
    assert (r["code"], r["params"]) == ("cloud_subnet_outside", says)
    assert _update(api, cloud["vnet"], 422, ranges=["10.70.0.0/16"])["code"] == "cloud_subnet_outside"
    empty = api.network(cloud["site"]["id"], "10.60.9.0/24", cloud_network_id=cloud["vnet"]["id"])
    assert _net(api, empty, 422, subnet="10.61.9.0/24")["code"] == "cloud_subnet_outside"
    inside.append(empty["id"])
    # the ranges and the subnets of one save are judged together
    widened = _update(
        api, cloud["vnet"], ranges=["10.60.0.0/16", "10.200.0.0/16"], subnet_ids=[*inside, lone["id"]],
    )
    assert widened["subnet_ids"] == [*inside, lone["id"]]


def test_a_subnet_names_a_virtual_network_of_its_site(api, cloud):
    r = _net(api, cloud["app"], 422, cloud_network_id=cloud["igw"]["id"])
    assert (r["code"], r["params"]) == ("cloud_network_invalid", {"name": "igw-main"})
    elsewhere = _create(api, api.site("cloud-b", cloud=True), "vnet", "vnet-b", ranges=["10.60.0.0/16"])
    assert _net(api, cloud["app"], 422, cloud_network_id=elsewhere["id"])["code"] == "cloud_network_invalid"
    assert _update(api, elsewhere, 422, subnet_ids=[cloud["app"]["id"]])["code"] == "cloud_network_invalid"
    assert _net(api, cloud["app"], 404, cloud_network_id=str(uuid4()))["code"] == "cloud_network_not_found"
    assert _update(api, cloud["igw"], 422, subnet_ids=[cloud["app"]["id"]])
    lan = api.network(cloud["office"]["id"], "10.1.0.0/24")
    assert _net(api, lan, 422, cloud_network_id=cloud["vnet"]["id"])["code"] == "cloud_site_required"


def test_a_component_names_a_virtual_network_of_its_site(api, cloud):
    r = _create(api, cloud["site"], "lb", "lb-2", 422, cloud_network_id=cloud["igw"]["id"])
    assert (r["code"], r["params"]) == ("cloud_network_invalid", {"name": "igw-main"})
    elsewhere = _create(api, api.site("cloud-b", cloud=True), "vnet", "vnet-b", ranges=["10.60.0.0/16"])
    assert _update(api, cloud["lb"], 422, cloud_network_id=elsewhere["id"])["code"] == "cloud_network_invalid"
    assert _update(api, cloud["lb"], cloud_network_id=None)["cloud_network_id"] is None


def test_deleting_a_virtual_network_leaves_what_is_in_it(api, cloud):
    _call(api, "DELETE", f"/api/appliances/{cloud['vnet']['id']}")
    networks = {n["id"]: n for n in api.c.get("/api/networks").json()}
    app = networks[cloud["app"]["id"]]
    assert (app["cloud_network_id"], app["way_out_id"]) == (None, cloud["nat"]["id"])
    assert _get(api, cloud["nat"])["cloud_network_id"] is None


# ---------------------------------------------------------------------
#  The way out of a subnet
# ---------------------------------------------------------------------

def test_the_way_out_is_written_from_either_side(api, cloud):
    app, dmz, nat, igw = (cloud[k] for k in ("app", "dmz", "nat", "igw"))
    assert _update(api, nat, way_out_network_ids=[dmz["id"]])["way_out_network_ids"] == [dmz["id"]]
    assert _get(api, igw)["way_out_network_ids"] == []  # it moved
    nets = {n["id"]: n for n in api.c.get("/api/networks").json()}
    assert (nets[app["id"]]["way_out_id"], nets[dmz["id"]]["way_out_id"]) == (None, nat["id"])
    assert _update(api, nat, description="x")["way_out_network_ids"] == [dmz["id"]]
    assert _update(api, nat, way_out_network_ids=None)["way_out_network_ids"] == [dmz["id"]]
    _call(api, "DELETE", f"/api/appliances/{nat['id']}")
    assert next(n for n in api.c.get("/api/networks").json() if n["id"] == dmz["id"])["way_out_id"] is None


def test_no_way_out_and_a_way_out(api, cloud):
    app, igw = cloud["app"], cloud["igw"]
    assert _code(_net(api, app, 422, no_way_out=True)) == "way_out_both"
    isolated = _net(api, app, no_way_out=True, way_out_id=None)
    assert (isolated["no_way_out"], isolated["way_out_id"]) == (True, None)
    assert _code(_net(api, app, 422, way_out_id=igw["id"])) == "way_out_both"
    assert _code(_update(api, igw, 422, way_out_network_ids=[app["id"]])) == "way_out_both"
    assert _code(_call(api, "POST", "/api/networks", 422, subnet="10.60.9.0/24", site_id=cloud["site"]["id"],
                       way_out_id=igw["id"], no_way_out=True)) == "way_out_both"


def test_what_can_be_a_way_out(api, cloud):
    site, app = cloud["site"], cloud["app"]
    for key in ("lb", "vpn", "vnet"):
        assert _net(api, app, 422, way_out_id=cloud[key]["id"])["code"] == "way_out_invalid"
    elsewhere = _create(api, api.site("cloud-b", cloud=True), "igw", "igw-b")
    assert _net(api, app, 422, way_out_id=elsewhere["id"])["code"] == "way_out_invalid"
    r = _call(api, "POST", "/api/networks", 422, subnet="10.60.9.0/24", site_id=site["id"], way_out_id=elsewhere["id"])
    assert r["code"] == "way_out_invalid"
    assert _update(api, elsewhere, 422, way_out_network_ids=[app["id"]])["code"] == "way_out_invalid"


def test_a_way_out_of_another_virtual_network(api, cloud):
    other = _create(api, cloud["site"], "vnet", "vnet-2", ranges=["10.80.0.0/16"])
    igw = _create(api, cloud["site"], "igw", "igw-2", cloud_network_id=other["id"])
    r = _net(api, cloud["app"], 422, way_out_id=igw["id"])
    assert (r["code"], r["params"]) == ("way_out_other_network", {
        "subnet": "10.60.1.0/24", "network": "vnet-main", "name": "igw-2", "other": "vnet-2",
    })
    # the same, whichever side the write comes from
    assert _update(api, cloud["nat"], 422, cloud_network_id=other["id"])["code"] == "way_out_other_network"
    assert _update(api, igw, 422, way_out_network_ids=[cloud["app"]["id"]])["code"] == "way_out_other_network"
    lone = api.network(cloud["site"]["id"], "10.80.1.0/24", way_out_id=igw["id"], cloud_network_id=other["id"])
    _update(api, cloud["vnet"], ranges=None)
    assert _net(api, lone, 422, cloud_network_id=cloud["vnet"]["id"])["code"] == "way_out_other_network"
    inside = [cloud["app"]["id"], cloud["dmz"]["id"], lone["id"]]
    assert _update(api, cloud["vnet"], 422, subnet_ids=inside)["code"] == "way_out_other_network"


def test_a_subnet_in_no_virtual_network(api, cloud):
    lone = api.network(cloud["site"]["id"], "10.200.0.0/24", way_out_id=cloud["igw"]["id"])
    assert lone["way_out_id"] == cloud["igw"]["id"] and lone["no_way_out"] is False


def test_a_way_out_is_a_cloud_site_s(api, cloud):
    router = api.appliance(cloud["office"]["id"], "rt-a", kind="router")
    lan = api.network(cloud["office"]["id"], "10.1.0.0/24")
    for body in ({"way_out_id": router["id"]}, {"no_way_out": True}):
        assert _net(api, lan, 422, **body)["code"] == "cloud_site_required"
    assert _update(api, router, 422, way_out_network_ids=[lan["id"]])["code"] == "cloud_site_required"
    assert _update(api, router, way_out_network_ids=[])["way_out_network_ids"] == []


def test_a_client_that_knows_no_way_out(api, cloud):
    """A PUT with only what an older client sends keeps what is recorded."""
    n = _net(api, cloud["app"], subnet="10.60.1.0/24", site_id=cloud["site"]["id"], description="apps")
    assert n["way_out_id"] == cloud["nat"]["id"]


# ---------------------------------------------------------------------
#  The site
# ---------------------------------------------------------------------

def test_the_switch_stays_on_while_something_needs_it(api, cloud):
    path = f"/api/sites/{cloud['site']['id']}"
    r = _call(api, "PUT", path, 409, cloud=False)
    assert (r["code"], r["params"]) == ("site_cloud_in_use", {"name": "cloud-a"})
    for key in ("igw", "nat", "vpn", "lb", "vnet"):
        _call(api, "DELETE", f"/api/appliances/{cloud[key]['id']}")
    _net(api, cloud["app"], no_way_out=True)
    assert _call(api, "PUT", path, 409, cloud=False)["code"] == "site_cloud_in_use"
    _net(api, cloud["app"], no_way_out=False)
    assert _call(api, "PUT", path, cloud=False)["cloud"] is False


def test_a_virtual_network_keeps_the_switch_on(api):
    site = api.site("cloud-c", cloud=True)
    vnet = _create(api, site, "vnet", "vnet-c")
    network = api.network(site["id"], "10.60.1.0/24", cloud_network_id=vnet["id"])
    other = api.site("cloud-d", cloud=True)
    r = _update(api, vnet, 409, site_id=other["id"])
    assert (r["code"], r["params"]) == ("cloud_component_in_use", {"name": "vnet-c", "user": "10.60.1.0/24"})
    assert _net(api, network, 422, site_id=other["id"])["code"] == "cloud_network_invalid"
    assert _net(api, network, site_id=other["id"], cloud_network_id=None)["site_id"] == other["id"]
    assert _update(api, vnet, site_id=other["id"], subnet_ids=[network["id"]])["subnet_ids"] == [network["id"]]


def test_a_component_changes_site(api, cloud):
    nat, other = cloud["nat"], api.site("cloud-b", cloud=True)
    assert _update(api, cloud["lb"], 422, site_id=cloud["office"]["id"], cloud_network_id=None)["code"] == "cloud_site_required"
    assert _update(api, cloud["lb"], 422, site_id=other["id"])["code"] == "cloud_network_invalid"
    r = _update(api, cloud["vnet"], 409, site_id=other["id"])
    assert r["code"] == "cloud_component_in_use" and r["params"]["name"] == "vnet-main"
    r = _update(api, nat, 409, site_id=other["id"], cloud_network_id=None)
    assert (r["code"], r["params"]) == ("cloud_component_in_use", {"name": "nat-main", "user": "10.60.1.0/24"})
    assert _update(api, cloud["vpn"], site_id=other["id"], cloud_network_id=None)["site_id"] == other["id"]


def test_a_subnet_changes_site(api, cloud):
    other = api.site("cloud-b", cloud=True)["id"]
    assert _net(api, cloud["app"], 422, site_id=other)["code"] == "cloud_network_invalid"
    assert _net(api, cloud["app"], 422, site_id=other, cloud_network_id=None)["code"] == "way_out_invalid"
    moved = _net(api, cloud["dmz"], site_id=other, cloud_network_id=None, way_out_id=None)
    assert (moved["site_id"], moved["cloud_network_id"]) == (other, None)


# ---------------------------------------------------------------------
#  Public addresses
# ---------------------------------------------------------------------

def test_an_address_goes_from_a_machine_to_a_gateway_and_back(api, cloud):
    host = api.host("vm-web")
    nic = api.interface(host["id"], "eth0", network_id=cloud["app"]["id"], ip="10.60.1.10")
    ip = "203.0.113.40"
    path = f"/api/interfaces/{nic['id']}"
    _call(api, "PUT", path, public_addresses=[ip])
    r = _update(api, cloud["nat"], 409, public_addresses=[NAT_IP, ip])
    assert r["code"].startswith("public_address_on_"), r
    _call(api, "PUT", path, public_addresses=[])
    assert _update(api, cloud["nat"], public_addresses=[NAT_IP, ip])["public_addresses"] == [NAT_IP, ip]
    r = _call(api, "PUT", path, 409, public_addresses=[ip])
    assert r["code"] == "public_address_on_appliance"
    row = _addresses(api)[ip]
    moved = _call(api, "PUT", f"/api/public-addresses/{row['id']}", appliance_id=None, interface_id=nic["id"])
    assert (moved["appliance_id"], moved["interface_id"]) == (None, nic["id"])
    back = _call(api, "PUT", f"/api/public-addresses/{row['id']}", appliance_id=cloud["lb"]["id"], interface_id=None)
    assert back["appliance_id"] == cloud["lb"]["id"]


def test_only_what_faces_the_internet_has_one(api, cloud):
    path = f"/api/public-addresses/{_addresses(api)[NAT_IP]['id']}"
    router = api.appliance(cloud["site"]["id"], "rt-a", kind="router")
    for a in (cloud["igw"], cloud["vnet"], router):
        assert _code(_call(api, "PUT", path, 422, appliance_id=a["id"])) == "appliance_cloud_field"
    host = api.host("vm-web")
    nic = api.interface(host["id"], "eth0", network_id=cloud["app"]["id"], ip="10.60.1.10")
    assert _code(_call(api, "PUT", path, 422, interface_id=nic["id"], appliance_id=cloud["lb"]["id"])) == "public_address_one_holder"


def test_taken_off_or_left_behind_it_stays_at_the_site(api, cloud):
    assert _update(api, cloud["nat"], public_addresses=[])["public_addresses"] == []
    _call(api, "DELETE", f"/api/appliances/{cloud['lb']['id']}")
    held = _addresses(api)
    for ip in (NAT_IP, LB_IP):
        assert (held[ip]["site_id"], held[ip]["appliance_id"]) == (cloud["site"]["id"], None)


# ---------------------------------------------------------------------
#  Scope
# ---------------------------------------------------------------------

def test_another_user_s_rows_are_not_found(api, cloud, make_client):
    c = make_client()
    register(c, "bob")
    login(c, "bob")
    bob = Api(c)
    site = bob.site("cloud-b", cloud=True)
    net = bob.network(site["id"], "10.60.1.0/24")
    igw = _create(bob, site, "igw", "igw-b")
    nat = _create(bob, site, "natgw", "nat-b", public_addresses=["203.0.113.50"])
    assert _create(bob, site, "lb", "x", 404, cloud_network_id=cloud["vnet"]["id"])["code"] == "cloud_network_not_found"
    assert _update(bob, igw, 404, cloud_network_id=cloud["vnet"]["id"])["code"] == "cloud_network_not_found"
    assert _net(bob, net, 404, way_out_id=cloud["igw"]["id"])["code"] == "way_out_not_found"
    assert _call(bob, "POST", "/api/networks", 404, subnet="10.60.7.0/24", site_id=site["id"],
                 way_out_id=cloud["igw"]["id"])["code"] == "way_out_not_found"
    for r in (
        _update(bob, igw, 404, way_out_network_ids=[cloud["app"]["id"]]),
        _create(bob, site, "igw", "y", 404, way_out_network_ids=[cloud["app"]["id"]]),
        _update(bob, nat, 404, addresses=[{"network_id": cloud["app"]["id"], "ip": "10.60.1.9"}]),
    ):
        assert r["code"] == "network_not_found"
    row = _addresses(bob)["203.0.113.50"]
    assert _call(bob, "PUT", f"/api/public-addresses/{row['id']}", 404,
                 appliance_id=cloud["nat"]["id"])["code"] == "appliance_not_found"
    assert _get(bob, nat)["public_addresses"] == ["203.0.113.50"]


# ---------------------------------------------------------------------
#  What the pages read
# ---------------------------------------------------------------------

@pytest.mark.parametrize("sent", [{}, {"site_id": "same"}, {"site_id": "other"}])
def test_a_way_out_is_judged_with_its_site_held(api, cloud, monkeypatch, sent):
    """A form sends the subnet's own site back: it is held all the same, and
    so is the one the subnet goes to."""
    import routers.networks as networks

    held, real = set(), networks.hold_sites
    monkeypatch.setattr(networks, "hold_sites", lambda s, ids: (held.update(map(str, ids)), real(s, ids)))
    other = api.site("cloud-b", cloud=True)
    sites = {"same": cloud["site"]["id"], "other": other["id"]}
    body = {k: sites[v] for k, v in sent.items()}
    _net(api, cloud["app"], **body, cloud_network_id=None, way_out_id=None, no_way_out=True)
    assert held == {cloud["site"]["id"], *body.values()}


def _overview(api, appliance) -> dict:
    return api.c.get("/api/appliances/overview", params={"appliance_id": appliance["id"]}).json()[0]


def _site(api, site) -> dict:
    return api.c.get("/api/sites/overview", params={"site_id": site["id"]}).json()[0]


def test_the_appliance_overview(api, cloud):
    vnet, igw, nat, vpn = (_overview(api, cloud[k]) for k in ("vnet", "igw", "nat", "vpn"))
    ref = {"id": vnet["id"], "name": "vnet-main"}
    app = {
        "id": cloud["app"]["id"], "subnet": "10.60.1.0/24", "vlan": None, "description": None, "cloud_network": ref,
        "way_out": {"id": nat["id"], "name": "nat-main", "kind": "natgw"}, "no_way_out": False,
    }
    assert vnet["ranges"] == ["10.60.0.0/16", "10.70.0.0/16"] and vnet["cloud_network"] is None
    assert [s["subnet"] for s in vnet["subnets"]] == ["10.60.1.0/24", "10.60.2.0/24"] and vnet["subnets"][0] == app
    assert (nat["cloud_network"], nat["way_out_of"], nat["subnets"], nat["tunnels"]) == (ref, [app], [], [])
    assert [s["subnet"] for s in igw["way_out_of"]] == ["10.60.2.0/24"]
    row, = vpn["public_addresses"]
    assert row["address"] == VPN_IP and row["holder"] == {
        "kind": "appliance", "id": vpn["id"], "name": "vpn-main", "label": None, "ip": None, "host_id": None,
        "appliance_id": vpn["id"], "appliance_name": "vpn-main", "port_id": None, "printed_number": None, "number_prefix": None,
        "unnumbered_index": None, "media": None, "site_id": cloud["site"]["id"], "site_name": "cloud-a",
    }


def test_a_tunnel_is_a_vpn_that_ends_on_its_address(api, cloud):
    site, office = cloud["site"]["id"], cloud["office"]["id"]
    for a, b, ip_a, ip_b in (
        (site, office, VPN_IP, "198.51.100.1"), (office, site, "198.51.100.2", VPN_IP),
        (site, office, NAT_IP, "198.51.100.3"),
        # its address, typed as the other site's end
        (site, office, "198.51.100.9", VPN_IP), (site, office, "vpn.example.com", "198.51.100.4"),
    ):
        api._post("/api/site-vpns", {"site_a_id": a, "site_b_id": b, "ip_a": ip_a, "ip_b": ip_b})
    tunnels = _overview(api, cloud["vpn"])["tunnels"]
    assert {(t["site_id"], t["site_name"], t["local_ip"], t["peer_ip"]) for t in tunnels} == {
        (office, "on-prem", VPN_IP, "198.51.100.1"), (office, "on-prem", VPN_IP, "198.51.100.2"),
    } and len(tunnels) == 2
    assert _overview(api, cloud["nat"])["tunnels"] == []


def test_the_site_overview(api, cloud):
    api.network(cloud["site"]["id"], "10.200.0.0/24", no_way_out=True)
    api.network(cloud["site"]["id"], "10.70.3.0/24", cloud_network_id=cloud["vnet"]["id"])
    api.network(cloud["office"]["id"], "10.60.3.0/24")
    row = _site(api, cloud["site"])
    seen = [
        (s["subnet"], (s["cloud_network"] or {}).get("name"), (s["way_out"] or {}).get("name"), s["no_way_out"])
        for s in row["subnets"]
    ]
    assert seen == [
        ("10.60.1.0/24", "vnet-main", "nat-main", False), ("10.60.2.0/24", "vnet-main", "igw-main", False),
        ("10.70.3.0/24", "vnet-main", None, False), ("10.200.0.0/24", None, None, True),
    ]
    assert row["appliances"] == {"router": 0, "switch": 0, "ap": 0}
    assert [(a["address"], a["holder"]["name"]) for a in row["public_addresses"]] == [
        (NAT_IP, "nat-main"), (VPN_IP, "vpn-main"), (LB_IP, "lb-web"),
    ]
    assert _site(api, cloud["office"])["subnets"] == []


def test_the_topology(api, cloud):
    nodes = {n["id"]: n["data"] for n in api.c.get("/api/topology").json()["nodes"]}
    app = nodes[f"network:{cloud['app']['id']}"]
    assert (app["cloud_network_id"], app["way_out_id"], app["no_way_out"]) == (
        cloud["vnet"]["id"], cloud["nat"]["id"], False
    )
    assert nodes[f"appliance:{cloud['vnet']['id']}"]["ranges"] == ["10.60.0.0/16", "10.70.0.0/16"]
    assert nodes[f"appliance:{cloud['nat']['id']}"]["cloud_network_id"] == cloud["vnet"]["id"]
    focus = api.c.get("/api/topology", params={"network_id": cloud["dmz"]["id"]}).json()["nodes"]
    assert {n["label"] for n in focus if n["type"] == "appliance"} == {"vnet-main", "igw-main", "nat-main"}


def test_an_address_of_a_registered_range_names_the_component(api, cloud):
    public = api.network(cloud["site"]["id"], "203.0.113.0/24")
    rows = {r["ip"]: r for r in api.c.get(f"/api/networks/{public['id']}/addresses").json()}
    assert (rows[NAT_IP]["kind"], rows[NAT_IP]["appliance_id"]) == ("appliance", cloud["nat"]["id"])


# ---------------------------------------------------------------------
#  Export and import
# ---------------------------------------------------------------------

def _export(api) -> dict:
    doc = api.c.get("/api/export").json()
    doc.pop("exported_at", None)
    return doc


def _import(api, doc, status=200) -> dict:
    r = api.c.post("/api/import", json=doc)
    assert r.status_code == status, r.text
    return r.json()


def _row_of(doc, table, /, **key) -> dict:
    return next(r for r in doc[table] if all(r[k] == v for k, v in key.items()))


def test_every_component_comes_back(api, cloud):
    api.network(cloud["site"]["id"], "10.60.3.0/24", no_way_out=True)
    doc = _export(api)
    vnet, nat = _row_of(doc, "appliances", kind="vnet"), _row_of(doc, "appliances", kind="natgw")
    assert (vnet["ranges"], vnet["cloud_network_ref"], vnet["virtual"]) == (["10.60.0.0/16", "10.70.0.0/16"], None, True)
    assert (nat["ranges"], nat["cloud_network_ref"]) == (None, vnet["_ref"])
    app, lone = (_row_of(doc, "networks", subnet=x) for x in ("10.60.1.0/24", "10.60.3.0/24"))
    assert (app["cloud_network_ref"], app["way_out_ref"]) == (vnet["_ref"], nat["_ref"])
    assert (lone["cloud_network_ref"], lone["way_out_ref"]) == (None, None)
    assert _row_of(doc, "networks", subnet="10.60.3.0/24")["no_way_out"] is True
    assert _row_of(doc, "public_addresses", address=NAT_IP)["appliance_ref"] == nat["_ref"]
    _import(api, doc)
    assert _export(api) == doc
    again = {a["name"]: a for a in api.c.get("/api/appliances").json()}
    assert {a["kind"] for a in again.values()} == {"vnet", "igw", "natgw", "vpngw", "lb"}
    assert [s["subnet"] for s in _overview(api, again["nat-main"])["way_out_of"]] == ["10.60.1.0/24"]
    assert _overview(api, again["vpn-main"])["public_addresses"][0]["address"] == VPN_IP


def test_a_document_without_the_new_keys(api):
    """What a version before cloud components exported."""
    site = api.site("site-a")
    api.network(site["id"], "10.20.0.0/24")
    api.appliance(site["id"], "sw-core")
    api._post("/api/public-addresses", {"address": NAT_IP, "site_id": site["id"]})
    doc = _export(api)
    for kind, keys in (
        ("appliances", ("ranges", "cloud_network_ref")), ("networks", ("cloud_network_ref", "way_out_ref", "no_way_out")),
        ("public_addresses", ("appliance_ref",)),
    ):
        for row in doc[kind]:
            for key in keys:
                del row[key]
    _import(api, doc)
    network, = api.c.get("/api/networks").json()
    appliance, = api.c.get("/api/appliances").json()
    assert (network["cloud_network_id"], network["way_out_id"], network["no_way_out"]) == (None, None, False)
    assert (appliance["ranges"], appliance["cloud_network_id"]) == (None, None)
    doc["networks"][0]["no_way_out"] = None
    _import(api, doc)


@pytest.mark.parametrize("kind,key,change,says", [
    ("sites", {"name": "cloud-a"}, {"cloud": False}, "not a cloud site"),
    ("appliances", {"kind": "vnet"}, {"ranges": ["10.70.0.0/16"]}, "not inside the ranges of vnet-main"),
    ("appliances", {"kind": "igw"}, {"ranges": ["10.90.0.0/16"]}, "has no ranges"),
    ("appliances", {"kind": "igw"}, {"cloud_network_ref": "appliance_99"}, "does not match any appliance"),
    ("appliances", {"kind": "igw"}, {"cloud_network_ref": "=natgw"}, "not a virtual network"),
    ("appliances", {"kind": "igw"}, {"management_ip": "10.60.1.9"}, "has no management_ip"),
    ("appliances", {"kind": "lb"}, {"parent_refs": ["host_0"]}, "has no parent_host_ids"),
    ("appliances", {"kind": "natgw"}, {"managed": False}, "has no managed"),
    ("networks", {"subnet": "10.60.1.0/24"}, {"no_way_out": True}, "not both"),
    ("networks", {"subnet": "10.60.1.0/24"}, {"cloud_network_ref": "appliance_99"}, "does not match any appliance"),
    ("networks", {"subnet": "10.60.1.0/24"}, {"cloud_network_ref": "=igw"}, "not a virtual network"),
    ("networks", {"subnet": "10.60.1.0/24"}, {"way_out_ref": "appliance_99"}, "does not match any appliance"),
    ("networks", {"subnet": "10.60.1.0/24"}, {"way_out_ref": "=lb"}, "can't go out through"),
    ("public_addresses", {"address": NAT_IP}, {"appliance_ref": "=igw"}, "has no public_addresses"),
    ("public_addresses", {"address": NAT_IP}, {"appliance_ref": "appliance_99"}, "does not match any appliance"),
])
def test_an_import_obeys_the_same_rules(api, cloud, kind, key, change, says):
    doc = _export(api)
    before = _export(api)
    change = {
        k: _row_of(doc, "appliances", kind=v[1:])["_ref"] if isinstance(v, str) and v.startswith("=") else v
        for k, v in change.items()
    }
    _row_of(doc, kind, **key).update(change)
    assert says in _import(api, doc, 422)["detail"]
    assert _export(api) == before


def test_an_import_gives_a_component_no_port(api, cloud):
    doc = _export(api)
    igw = _row_of(doc, "appliances", kind="igw")["_ref"]
    doc["appliance_ports"] = [{"_ref": "port_0", "appliance_ref": igw, "number": 1}]
    assert "it has no ports" in _import(api, doc, 422)["detail"]
    doc["appliance_ports"] = []
    doc["bonds"] = [{"_ref": "bond_0", "name": "po1", "mode": "lacp", "appliance_ref": igw, "member_refs": []}]
    assert "it has no ports" in _import(api, doc, 422)["detail"]
