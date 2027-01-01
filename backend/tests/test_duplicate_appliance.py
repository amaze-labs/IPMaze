"""A copy of a switch, a router or an access point (#758): the device and its
settings, never what ties it to its place in the network, and never for
somebody who can't read or write all of it."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from sqlmodel import Session, SQLModel, select, update

import models as m
import token_limits as t
import token_writes as tw
from dependencies import engine
from routers import _appliance_copy as copy
from tests.conftest import join, login, register
from tests.test_site_routes import acme, erin, keep  # noqa: F401 (fixtures)
from tests.test_token_limits import _code
from tests.test_token_workspaces import _in, _tenant
from tests.test_token_writes import _data, limits, writer  # noqa: F401 (fixture)

ROUTE = "/api/appliances/{appliance_id}/duplicate"
PANEL = {"blocks": [{"first": 1, "last": 4, "rows": 1}]}


# --- what is copied, decided for everything there is -------------------------


@pytest.mark.parametrize("model, copied, left", [
    (m.NetworkAppliance, copy.APPLIANCE_COPIED, copy.APPLIANCE_NOT_COPIED),
    (m.AppliancePort, copy.PORT_COPIED, copy.PORT_NOT_COPIED),
], ids=["appliance", "port"])
def test_every_column_is_copied_or_not(model, copied, left):
    columns = {c.name for c in model.__table__.columns}
    assert copied & left == set()
    assert columns - copied - left == set(), "decide: routers/_appliance_copy.py (and token_writes.py if it is copied)"
    assert (copied | left) - columns == set(), "a column in the lists is gone"


def test_every_table_that_points_at_one_is_copied_or_not():
    ours = {"network_appliance", "appliance_port"}
    pointing = {
        table.name for table in SQLModel.metadata.sorted_tables
        for fk in table.foreign_keys if fk.column.table.name in ours
    }
    assert copy.TABLES_COPIED & copy.TABLES_NOT_COPIED == set()
    assert pointing == copy.TABLES_COPIED | copy.TABLES_NOT_COPIED, "decide: routers/_appliance_copy.py"


def test_a_limited_token_needs_all_that_is_copied():
    copied = {f"appliances.{c}" for c in copy.APPLIANCE_COPIED} | {f"ports.{c}" for c in copy.PORT_COPIED}
    copied |= {"appliances.site_id", "appliances.wifi_ids"}
    copied.remove("ports.number_prefix")  # one property with `ports.printed_number` (#636)
    write = tw.WRITES["POST", ROUTE]
    assert set(write.reads) == copied
    assert set(write.needs) == copied | {"appliances:create", "ports:create"}


# --- the copy ----------------------------------------------------------------


def _duplicate(client, appliance_id, **body):
    return client.post(ROUTE.format(appliance_id=appliance_id), json={"name": "copy", **body})


def _copy(client, appliance_id, **body) -> dict:
    r = _duplicate(client, appliance_id, **body)
    assert r.status_code == 201, r.text
    assert r.json() == client.get(f"/api/appliances/{r.json()['id']}").json()
    return r.json()


def _get(api, appliance) -> dict:
    return api.c.get(f"/api/appliances/{appliance['id']}").json()


def _new(api, kind, name="original", **body) -> dict:
    return api._post("/api/appliances", {"kind": kind, "name": name, **body})


def _ports(appliance) -> list[dict]:
    return [{f: p[f] for f in copy.PORT_COPIED} for p in appliance["ports"]]


def _same(one: dict, other: dict) -> None:
    fields = copy.APPLIANCE_COPIED | {"wifi_ids"}
    assert {f: one[f] for f in fields} == {f: other[f] for f in fields}
    assert _ports(one) == _ports(other)


@pytest.fixture
def switch(api) -> dict:
    """With everything a switch can have, and a neighbour."""
    site = api.site("site-a")
    lan = api.network(site["id"], "10.20.0.0/24")
    sw = _new(api, "switch", site_id=site["id"], model="24 × 1G RJ45 PoE", description="rack 1", port_count=4,
              port_defaults={"speed": "1G", "media": "RJ45", "poe": True, "poe_standard": "at"}, panel_layout=PANEL,
              management_ip="10.20.0.2", management_network_id=lan["id"], management_mac="02:00:5E:10:00:02",
              addresses=[{"ip": "10.20.0.3", "network_id": lan["id"]}], external_source="sync", external_id="1")
    ports = [p["id"] for p in sw["ports"]]
    for port, body in (
        (ports[0], {"label": "nas-01", "untagged_vlan": 10, "tagged_vlans": "20,30-40", "printed_number": 9}),
        (ports[1], {"poe": False, "poe_needed": "af", "role": "mgmt", "speed": "100M", "disabled": True}),
    ):
        r = api.c.put(f"/api/appliances/{sw['id']}/ports/{port}", json=body)
        assert r.status_code == 200, r.text
    nic = api.interface(api.host("nas-01")["id"], "eth0")
    api._post(f"/api/appliances/{sw['id']}/ports/{ports[0]}/link", {"peer_interface_id": nic["id"]})
    api.bond(name="lag", appliance_id=sw["id"], member_ids=ports[2:])
    return _get(api, sw)


def test_a_switch(api, switch):
    other = _copy(api.c, switch["id"])
    _same(other, switch)
    assert other["name"] == "copy" and other["site_id"] == switch["site_id"]
    assert [p["label"] for p in other["ports"]] == ["nas-01", None, None, None]
    # Nothing of its place in the network.
    for field in ("management_ip", "management_network_id", "management_mac", "external_source", "external_id"):
        assert switch[field] and other[field] is None, field
    assert switch["addresses"] and other["addresses"] == []
    assert switch["links"] and other["links"] == []
    assert any(p["bond_id"] for p in switch["ports"])
    assert not any(p["bond_id"] or p["mac"] for p in other["ports"])
    assert {p["id"] for p in other["ports"]} & {p["id"] for p in switch["ports"]} == set()
    assert _get(api, switch) == switch


def test_without_the_labels(api, switch):
    other = _copy(api.c, switch["id"], copy_labels=False)
    assert [p["label"] for p in other["ports"]] == [None] * 4
    assert other["ports"][0]["printed_number"] == 9 and other["ports"][0]["tagged_vlans"] == "20,30-40"


def test_at_another_site(api, switch):
    site = api.site("site-b")
    other = _copy(api.c, switch["id"], site_id=site["id"])
    assert other["site_id"] == site["id"]
    _same(other, switch)
    assert _copy(api.c, switch["id"], name="copy-2", site_id=None)["site_id"] == switch["site_id"]


def test_a_router_with_an_access_point_and_a_line(api):
    site = api.site("site-a")
    wifis = [api._post("/api/wifis", {"ssid": ssid})["id"] for ssid in ("home", "guest")]
    router = _new(api, "router", site_id=site["id"], integrated_ap=True, wifi_ids=wifis, port_count=2)
    wan = router["ports"][0]["id"]
    assert api.c.put(f"/api/appliances/{router['id']}/ports/{wan}", json={"role": "wan"}).status_code == 200
    r = api.c.put(f"/api/appliances/{router['id']}/ports/{wan}/uplink",
                  json={"kind": "fiber", "role": "primary", "public_addresses": ["198.51.100.4"]})
    assert r.status_code == 200, r.text
    router = _get(api, router)
    other = _copy(api.c, router["id"])
    assert other["integrated_ap"] and set(other["wifi_ids"]) == set(wifis)
    _same({**other, "wifi_ids": sorted(other["wifi_ids"])}, {**router, "wifi_ids": sorted(wifis)})
    assert other["ports"][0]["role"] == "wan"
    with Session(engine) as s:
        assert [str(x.port_id) for x in s.exec(select(m.Uplink)).all()] == [wan]
        assert len(s.exec(select(m.PublicAddress)).all()) == 1


@pytest.mark.parametrize("labels, label", [(True, "to the hall"), (False, m.AP_UPLINK_PORT_LABEL)])
def test_an_access_point_has_one_uplink(api, labels, label):
    site = api.site("site-a")
    wifi = api._post("/api/wifis", {"ssid": "home"})["id"]
    far = _new(api, "ap", "far", site_id=site["id"])
    ap = _new(api, "ap", site_id=site["id"], wifi_ids=[wifi], poe_needed="at", port_count=1,
              wireless_uplink_id=far["id"])
    up = next(p for p in ap["ports"] if p["number"] == 0)
    r = api.c.put(f"/api/appliances/{ap['id']}/ports/{up['id']}",
                  json={"label": "to the hall", "speed": "2.5G", "media": "RJ45"})
    assert r.status_code == 200, r.text
    other = _copy(api.c, ap["id"], copy_labels=labels)
    assert [p["number"] for p in other["ports"]] == [0, 1]
    assert {f: other["ports"][0][f] for f in ("label", "speed", "media", "role")} == {
        "label": label, "speed": "2.5G", "media": "RJ45", "role": "uplink"}
    assert other["wifi_ids"] == [wifi] and other["poe_needed"] == "at" and other["wireless_uplink_id"] is None


def test_a_virtual_one_runs_nowhere_yet(api):
    site = api.site("site-a")
    node = api.host("node-a", kind="physical")
    bridge = api.interface(node["id"], "vmbr0")
    fw = _new(api, "router", site_id=site["id"], virtual=True, parent_host_ids=[node["id"]], parent_host_id=node["id"])
    api._post(f"/api/appliances/{fw['id']}/ports", {
        "number": 1, "label": "lan", "mac": "02:00:5E:10:00:03", "bridge_interface_ids": [bridge["id"]]})
    fw = _get(api, fw)
    assert fw["ports"][0]["bridges"] and fw["parent_host_id"]
    other = _copy(api.c, fw["id"])
    _same(other, fw)
    assert other["virtual"] and other["parent_host_id"] is None and other["parent_host_ids"] == []
    assert other["ports"][0]["bridges"] == [] and other["ports"][0]["mac"] is None


def test_a_port_from_before_a_rule_is_copied_as_it_is(api, switch):
    with Session(engine) as s:
        s.exec(update(m.AppliancePort).where(m.AppliancePort.id == UUID(switch["ports"][0]["id"]))
               .values(media="SFP+", speed="100G"))
        s.commit()
    port = _copy(api.c, switch["id"])["ports"][0]
    assert (port["media"], port["speed"], port["poe"]) == ("SFP+", "100G", True)


# --- refused -----------------------------------------------------------------


def _refused(client, appliance_id, expected, **body) -> None:
    before = _data()
    r = _duplicate(client, appliance_id, **body)
    assert _code(r) == expected, r.text
    assert _data() == before


def test_a_cloud_component(api):
    site = api.site("cloud-a", cloud=True)
    for kind in sorted(m.CLOUD_APPLIANCE_KINDS):
        _refused(api.c, _new(api, kind, kind, site_id=site["id"])["id"], (409, "appliance_cloud_duplicate"))


def test_a_name_that_is_taken_leaves_nothing_behind(api, switch):
    _refused(api.c, switch["id"], (409, "integrity_violation"), name=switch["name"])


def test_what_is_not_theirs_does_not_exist(api, switch, make_client):
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    theirs = bob.post("/api/sites", json={"name": "site-x"}).json()["id"]
    for client, appliance, body, code in (
        (bob, switch["id"], {"site_id": theirs}, "appliance_not_found"),
        (api.c, str(uuid4()), {}, "appliance_not_found"),
        (api.c, switch["id"], {"site_id": theirs}, "site_not_found"),
        (api.c, switch["id"], {"site_id": str(uuid4())}, "site_not_found"),
    ):
        _refused(client, appliance, (404, code), **body)


def test_in_a_workspace_it_is_who_makes_it(user_client, make_client):
    tenant = _tenant(user_client, "lab")
    clients = {}
    for name, role in (("carol", "manager"), ("dave", "viewer")):
        clients[name] = make_client()
        register(clients[name], name)
        login(clients[name], name)
        join(user_client, clients[name], tenant, name, role)
        clients[name].headers["X-Tenant-ID"] = tenant
    site = user_client.post("/api/sites", json={"name": "site-a"}, headers=_in(tenant)).json()["id"]
    sw = user_client.post("/api/appliances", headers=_in(tenant),
                          json={"kind": "switch", "name": "sw", "site_id": site, "port_count": 1}).json()
    _refused(clients["dave"], sw["id"], (403, "read_only_role"))
    other = _copy(clients["carol"], sw["id"])
    carol = clients["carol"].get("/api/users/me").json()["id"]
    assert (other["tenant_id"], other["user_id"]) == (tenant, carol) and sw["user_id"] != carol
    assert {p["user_id"] for p in other["ports"]} == {carol}


def test_a_limited_token_that_lacks_one_of_them(writer):  # noqa: F811
    """Whatever this switch holds: that it has no Wi-Fi isn't told either."""
    ids = writer.demo()(("appliance_id",))
    before, write = _data(), tw.WRITES["POST", ROUTE]
    for name in write.reads:
        for chosen in (
            limits(show=t.PROPERTIES.keys() - {name}),
            *([limits(alias=[name])] if name in t.ALIASES else []),
        ):
            writer(chosen)
            r = writer.call("POST", ROUTE, {"name": "copy"}, **ids)
            assert _code(r) == (403, "limited_token_needs") and r.json()["params"]["needs"] == name, r.text
    for name in write.needs:
        writer(limits(less=[name]))
        r = writer.call("POST", ROUTE, {"name": "copy"}, **ids)
        assert _code(r) == (403, "limited_token_write") and r.json()["params"]["needs"] == name, r.text
    assert _data() == before


# --- kept to some sites (#742) -----------------------------------------------


@pytest.fixture
def two_sites(user_client, acme):  # noqa: F811
    """An access point here that broadcasts a Wi-Fi of the other site too."""
    def post(path, **body):
        r = user_client.post(f"/api/{path}", json=body, headers=_in(acme))
        assert r.status_code == 201, r.text
        return r.json()["id"]

    here, there = post("sites", name="here"), post("sites", name="there")
    wifis = [post("wifis", ssid=ssid) for ssid in ("ours", "zz-hidden")]
    for net, (site, wifi) in enumerate(zip((here, there), wifis)):
        post("networks", subnet=f"10.{net}.0.0/24", site_id=site, wifi_ids=[wifi])
    return {
        "here": here, "there": there, "hidden": wifis[1],
        "both": post("appliances", kind="ap", name="both", site_id=here, wifi_ids=wifis),
        "ours": post("appliances", kind="ap", name="ours", site_id=here, wifi_ids=wifis[:1]),
        "theirs": post("appliances", kind="ap", name="theirs", site_id=there),
    }


def test_a_hidden_wifi_is_never_left_out_nor_told(erin, keep, two_sites):  # noqa: F811
    keep(UUID(two_sites["here"]))
    assert _copy(erin, two_sites["ours"])["wifi_ids"]
    # What a read of it already says: something is withheld.
    assert "wifi_ids" in erin.get(f"/api/appliances/{two_sites['both']}").json()["_withheld"]
    before = _data()
    r = _duplicate(erin, two_sites["both"], name="copy-2")
    assert _code(r) == (403, "outside_your_sites")
    assert two_sites["hidden"] not in r.text and "zz-hidden" not in r.text
    assert _data() == before


def test_a_site_out_of_reach(erin, keep, two_sites):  # noqa: F811
    keep(UUID(two_sites["here"]))
    _refused(erin, two_sites["ours"], (404, "site_not_found"), site_id=two_sites["there"])
    _refused(erin, two_sites["theirs"], (404, "appliance_not_found"), site_id=two_sites["here"])
    keep(UUID(two_sites["here"]), UUID(two_sites["there"]))
    assert _copy(erin, two_sites["both"], site_id=two_sites["there"])["site_id"] == two_sites["there"]


# --- together with another edit ----------------------------------------------


@pytest.fixture
def moved_meanwhile(monkeypatch):
    """Another request moves the original to this site after the first look at
    it, before anything is held. Returns what is then held and what is there."""
    import routers.appliances as routes

    hold = routes.hold_site

    def _moved(appliance_id: str, site_id: str) -> tuple[list[str], list[dict]]:
        held, left = [], []

        def moved_first(session, ctx, to):
            # What the try before held is let go: sites are held in one order.
            assert not session.connection().connection.in_transaction
            if not held:
                with Session(engine) as s:
                    s.exec(update(m.NetworkAppliance).where(m.NetworkAppliance.id == UUID(appliance_id))
                           .values(site_id=UUID(site_id), description="zz-moved"))
                    s.commit()
                left.append(_data())
            held.append(str(to))
            return hold(session, ctx, to)

        monkeypatch.setattr(routes, "hold_site", moved_first)
        return held, left
    return _moved


def test_moved_meanwhile_it_is_copied_where_it_is(api, switch, moved_meanwhile):
    """The site is held first: found moved, it starts again."""
    site = api.site("site-b")["id"]
    held, _ = moved_meanwhile(switch["id"], site)
    assert _copy(api.c, switch["id"])["site_id"] == site
    assert held == [switch["site_id"], site]


@pytest.mark.parametrize("named", [True, False], ids=["site named", "its own site"])
def test_moved_out_of_reach_meanwhile_it_is_gone(erin, keep, two_sites, moved_meanwhile, named):  # noqa: F811
    keep(UUID(two_sites["here"]))
    held, left = moved_meanwhile(two_sites["ours"], two_sites["there"])
    r = _duplicate(erin, two_sites["ours"], **({"site_id": two_sites["here"]} if named else {}))
    assert _code(r) == (404, "appliance_not_found"), r.text
    assert "zz-moved" not in r.text and two_sites["there"] not in r.text
    assert held == [two_sites["here"]]
    assert _data() == left[0]
