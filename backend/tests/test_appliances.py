"""Appliances: an access point always has its intrinsic uplink port."""

from uuid import UUID

import pytest
from sqlmodel import Session, select


@pytest.fixture
def site(api):
    return api.site()


def _ports(api, appliance_id):
    r = api.c.get(f"/api/appliances/{appliance_id}")
    assert r.status_code == 200, r.text
    return sorted(r.json()["ports"], key=lambda p: p["number"])


def test_an_ap_with_no_client_ports_still_has_its_uplink(api, site):
    ap = api.appliance(site["id"], name="ap1", kind="ap", ports=None)
    ports = _ports(api, ap["id"])
    assert [(p["number"], p["role"], p["label"]) for p in ports] == [(0, "uplink", "Uplink")]


def test_client_ports_are_numbered_from_1_after_the_uplink(api, site):
    ap = api.appliance(site["id"], name="ap2", kind="ap", ports=4)
    ports = _ports(api, ap["id"])
    assert [p["number"] for p in ports] == [0, 1, 2, 3, 4]
    assert ports[0]["role"] == "uplink"
    assert {p["role"] for p in ports[1:]} == {"access"}


def test_switches_and_routers_get_no_intrinsic_port(api, site):
    sw = api.appliance(site["id"], name="sw1", kind="switch", ports=2)
    assert [p["number"] for p in _ports(api, sw["id"])] == [1, 2]
    rt = api.appliance(site["id"], name="rt1", kind="router", ports=None)
    assert _ports(api, rt["id"]) == []


def test_the_intrinsic_uplink_cannot_be_deleted(api, site):
    ap = api.appliance(site["id"], name="ap1", kind="ap", ports=None)
    [uplink] = _ports(api, ap["id"])
    r = api.c.delete(f"/api/appliances/{ap['id']}/ports/{uplink['id']}")
    assert r.status_code == 409, r.text
    assert len(_ports(api, ap["id"])) == 1


def test_the_intrinsic_uplink_keeps_its_number_and_role(api, site):
    ap = api.appliance(site["id"], name="ap1", kind="ap", ports=None)
    [uplink] = _ports(api, ap["id"])
    for patch in ({"number": 7}, {"role": "access"}):
        r = api.c.put(f"/api/appliances/{ap['id']}/ports/{uplink['id']}", json=patch)
        assert r.status_code == 422, (patch, r.text)
    # Speed / media / PoE / label stay editable — it's a real port.
    r = api.c.put(
        f"/api/appliances/{ap['id']}/ports/{uplink['id']}",
        json={"speed": "2.5G", "poe": True, "label": "PoE in"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["speed"] == "2.5G" and r.json()["number"] == 0


def test_port_number_0_is_reserved_on_an_access_point(api, site):
    """The AP already has one there — its uplink is intrinsic."""
    ap = api.appliance(site["id"], name="ap1", kind="ap", ports=None)
    r = api.c.post(f"/api/appliances/{ap['id']}/ports", json={"number": 0})
    assert r.status_code == 422, r.text


@pytest.mark.parametrize("kind", ["switch", "router"])
def test_port_number_0_is_an_ordinary_port_elsewhere(api, site, kind):
    """Vendors number the first port 0 or 1 as they please; refusing 0 made
    the 0-based half impossible to inventory as labelled (#135)."""
    a = api.appliance(site["id"], name=f"{kind}01", kind=kind, ports=None)
    r = api.c.post(
        f"/api/appliances/{a['id']}/ports",
        json={"number": 0, "speed": "1G", "media": "RJ45"},
    )
    assert r.status_code == 201, r.text
    assert r.json()["number"] == 0


def test_a_switch_port_can_be_renumbered_to_0(api, site):
    sw = api.appliance(site["id"], name="switch01", kind="switch", ports=2)
    first = _ports(api, sw["id"])[0]
    r = api.c.put(
        f"/api/appliances/{sw['id']}/ports/{first['id']}", json={"number": 0}
    )
    assert r.status_code == 200, r.text
    assert r.json()["number"] == 0


def test_a_switch_still_cannot_have_two_port_zeros(api, site):
    """Scoping the reservation to APs must not weaken per-appliance number
    uniqueness."""
    sw = api.appliance(site["id"], name="switch01", kind="switch", ports=None)
    r = api.c.post(f"/api/appliances/{sw['id']}/ports", json={"number": 0})
    assert r.status_code == 201, r.text
    r = api.c.post(f"/api/appliances/{sw['id']}/ports", json={"number": 0})
    assert r.status_code == 409, r.text


def test_the_uplink_can_be_cabled_to_a_switch(api, site):
    ap = api.appliance(site["id"], name="ap1", kind="ap", ports=None)
    sw = api.appliance(site["id"], name="sw1", kind="switch", ports=2)
    [uplink] = _ports(api, ap["id"])
    sw_port = _ports(api, sw["id"])[0]
    r = api.c.post(
        f"/api/appliances/{sw['id']}/ports/{sw_port['id']}/link",
        json={"peer_port_id": uplink["id"]},
    )
    assert r.status_code == 201, r.text


def test_backfill_gives_existing_aps_their_uplink(api, site):
    """APs created before the intrinsic uplink existed: the data migration
    adds port 0 to each one that lacks it (and only to APs)."""
    from dependencies import engine
    from models import AppliancePort
    from appliance_maintenance import backfill_ap_uplinks

    ap = api.appliance(site["id"], name="ap1", kind="ap", ports=2)
    sw = api.appliance(site["id"], name="sw1", kind="switch", ports=2)
    with Session(engine) as s:
        uplink = s.exec(
            select(AppliancePort).where(
                AppliancePort.appliance_id == UUID(ap["id"]), AppliancePort.number == 0
            )
        ).one()
        s.delete(uplink)
        s.commit()
    assert [p["number"] for p in _ports(api, ap["id"])] == [1, 2]

    with engine.begin() as conn:
        assert backfill_ap_uplinks(conn) == 1
        assert backfill_ap_uplinks(conn) == 0   # idempotent

    ports = _ports(api, ap["id"])
    assert [p["number"] for p in ports] == [0, 1, 2]
    assert ports[0]["role"] == "uplink" and ports[0]["label"] == "Uplink"
    assert ports[0]["user_id"] == ap["user_id"]
    assert [p["number"] for p in _ports(api, sw["id"])] == [1, 2]


def test_import_gives_an_ap_from_an_older_export_its_uplink(api, site, make_client):
    from tests.conftest import login, register

    api.appliance(site["id"], name="ap1", kind="ap", ports=1)
    doc = api.c.get("/api/export").json()
    # Simulate a document from before the intrinsic uplink existed.
    doc["appliance_ports"] = [p for p in doc["appliance_ports"] if p["number"] != 0]
    other = make_client()
    register(other, "carol")
    login(other, "carol")
    r = other.post("/api/import", json=doc)
    assert r.status_code == 200, r.text
    [ap] = other.get("/api/appliances").json()
    assert sorted(p["number"] for p in ap["ports"]) == [0, 1]


# ---------------------------------------------------------------------
# An integration reads back what it mirrored (#372)
# ---------------------------------------------------------------------


def test_create_read_list_and_update_return_the_external_tag(api, site):
    tag = {"external_source": "omada", "external_id": "02:00:5e:00:00:01"}
    created = api._post(
        "/api/appliances",
        {"site_id": site["id"], "name": "ap1", "kind": "ap", **tag},
    )
    assert {k: created[k] for k in tag} == tag

    one = api.c.get(f"/api/appliances/{created['id']}").json()
    assert {k: one[k] for k in tag} == tag

    listed = api.c.get("/api/appliances", params={"external_source": "omada"}).json()
    assert [(a["id"], a["external_id"]) for a in listed] == [(created["id"], tag["external_id"])]

    r = api.c.put(f"/api/appliances/{created['id']}", json={"external_id": "02:00:5e:00:00:02"})
    assert r.status_code == 200, r.text
    assert r.json()["external_id"] == "02:00:5e:00:00:02"
    assert r.json()["external_source"] == "omada"


def test_a_manual_appliance_has_no_external_tag(api, site):
    a = api.appliance(site["id"])
    assert a["external_source"] is None and a["external_id"] is None


@pytest.mark.parametrize("number", [-31279, -1, 65536])
def test_a_port_update_keeps_the_number_in_range(api, site, number):
    """#431: an out-of-range number was stored, and the appliance could no
    longer be read. It is a 422 like on create, and nothing changes."""
    sw = api.appliance(site["id"], name="sw1", kind="switch", ports=2)
    port = api.c.get(f"/api/appliances/{sw['id']}/ports").json()[0]
    r = api.c.put(f"/api/appliances/{sw['id']}/ports/{port['id']}", json={"number": number})
    assert r.status_code == 422, r.text
    assert api.c.get(f"/api/appliances/{sw['id']}").status_code == 200
    assert api.c.get(f"/api/appliances/{sw['id']}/ports").json()[0]["number"] == port["number"]
