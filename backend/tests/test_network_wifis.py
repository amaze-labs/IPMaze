"""A network has a set of Wi-Fis (#576): written from the network
(`wifi_ids`) or from the Wi-Fi (`network_ids`), one link either way. The
single `wifi_id` of before is still accepted on write."""

from __future__ import annotations

import threading
from uuid import UUID, uuid4

import pytest
from sqlmodel import Session

from tests.conftest import Api, login, register


@pytest.fixture
def lan(api):
    """A network, a second one, and two Wi-Fis on neither."""
    site = api.site()
    return {
        "site": site,
        "net": api.network(site["id"], "10.20.30.0/24"),
        "other": api.network(site["id"], "10.20.40.0/24"),
        "home": api._post("/api/wifis", {"ssid": "home-wifi"}),
        "guest": api._post("/api/wifis", {"ssid": "guest"}),
    }


def _net(api, net, **body):
    return api.c.put(f"/api/networks/{net['id']}", json=body)


def _wifi(api, wifi, **body):
    return api.c.put(f"/api/wifis/{wifi['id']}", json=body)


def _wifis_of(api, net) -> set[str]:
    one = api.c.get(f"/api/networks/{net['id']}").json()
    listed = {n["id"]: n for n in api.c.get("/api/networks").json()}[net["id"]]
    assert listed["wifi_ids"] == one["wifi_ids"]
    assert "wifi_id" not in one
    return set(one["wifi_ids"])


def _networks_of(api, wifi) -> set[str]:
    one = api.c.get(f"/api/wifis/{wifi['id']}").json()
    listed = {w["id"]: w for w in api.c.get("/api/wifis").json()}[wifi["id"]]
    assert listed["network_ids"] == one["network_ids"]
    return set(one["network_ids"])


def test_a_network_takes_several_wifis_from_either_side(api, lan):
    home, guest, net, other = lan["home"], lan["guest"], lan["net"], lan["other"]
    r = _net(api, net, wifi_ids=[home["id"], guest["id"], home["id"]])
    assert r.status_code == 200, r.text
    assert set(r.json()["wifi_ids"]) == _wifis_of(api, net) == {home["id"], guest["id"]}
    assert _networks_of(api, home) == {net["id"]}

    r = _wifi(api, home, network_ids=[net["id"], other["id"]])
    assert set(r.json()["network_ids"]) == _networks_of(api, home) == {net["id"], other["id"]}
    assert _wifis_of(api, other) == {home["id"]}
    assert _wifis_of(api, net) == {home["id"], guest["id"]}

    # on create, both sides
    made = api.network(lan["site"]["id"], "10.20.50.0/24", wifi_ids=[home["id"], guest["id"]])
    assert set(made["wifi_ids"]) == {home["id"], guest["id"]}
    iot = api._post("/api/wifis", {"ssid": "iot", "network_ids": [net["id"], made["id"]]})
    assert set(iot["network_ids"]) == {net["id"], made["id"]}
    overview = {w["wifi_id"]: w for w in api.c.get("/api/wifis/overview").json()}
    assert {n["id"] for n in overview[home["id"]]["networks"]} == {net["id"], other["id"], made["id"]}
    assert {n["id"] for n in overview[iot["id"]]["networks"]} == {net["id"], made["id"]}


def test_a_set_not_sent_is_kept(api, lan):
    home, guest, net = lan["home"], lan["guest"], lan["net"]
    _net(api, net, wifi_ids=[home["id"], guest["id"]])
    assert _net(api, net, description="Family").json()["wifi_ids"]
    assert _net(api, net, wifi_ids=None).status_code == 200
    assert _wifi(api, home, description="Everyone").json()["network_ids"] == [net["id"]]
    assert _wifi(api, home, network_ids=None).status_code == 200
    assert _wifis_of(api, net) == {home["id"], guest["id"]}
    # empty is said, not omitted
    assert _wifi(api, home, network_ids=[]).json()["network_ids"] == []
    assert _wifis_of(api, net) == {guest["id"]}
    assert _net(api, net, wifi_ids=[]).json()["wifi_ids"] == []


def test_the_single_wifi_id_of_before_is_a_set_of_one(api, lan):
    home, guest, net = lan["home"], lan["guest"], lan["net"]
    made = api.network(lan["site"]["id"], "10.20.50.0/24", wifi_id=home["id"])
    assert made["wifi_ids"] == [home["id"]]
    assert api.network(lan["site"]["id"], "10.20.60.0/24", wifi_id=None)["wifi_ids"] == []
    assert _net(api, net, wifi_id=guest["id"]).json()["wifi_ids"] == [guest["id"]]
    assert _net(api, net, wifi_id=home["id"], wifi_ids=[home["id"], guest["id"]]).status_code == 200
    assert _wifis_of(api, net) == {home["id"], guest["id"]}  # the set wins
    assert _net(api, net, wifi_id=None).json()["wifi_ids"] == []
    assert _net(api, net, wifi_id=str(uuid4())).status_code == 404


def test_a_link_in_use_cannot_be_removed_from_either_side(api, lan):
    home, guest, net, other = lan["home"], lan["guest"], lan["net"], lan["other"]
    _net(api, net, wifi_ids=[home["id"], guest["id"]])
    _wifi(api, guest, network_ids=[net["id"], other["id"]])
    laptop, phone = api.host("laptop-01"), api.host("phone-01")
    # on the SECOND Wi-Fi of the network
    a = api.interface(laptop["id"], "wlan0", network_id=net["id"], addressing="dhcp", wifi_id=guest["id"])

    r = _net(api, net, wifi_ids=[home["id"]], description="lost")
    assert (r.status_code, r.json()["code"], r.json()["params"]) == (409, "network_wifi_interface", {"count": 1})
    r = _wifi(api, guest, network_ids=[other["id"]], description="lost")
    assert (r.status_code, r.json()["code"], r.json()["params"]) == (409, "wifi_network_interface", {"count": 1})
    api.interface(phone["id"], "", network_id=net["id"], addressing="dhcp", wifi_id=guest["id"])
    assert _net(api, net, wifi_id=home["id"]).json()["code"] == "network_wifi_interfaces"
    assert _wifi(api, guest, network_ids=[]).json()["code"] == "wifi_network_interfaces"
    # nothing of a refused request was written
    assert _wifis_of(api, net) == {home["id"], guest["id"]}
    assert _networks_of(api, guest) == {net["id"], other["id"]}
    assert api.c.get(f"/api/networks/{net['id']}").json()["description"] is None
    assert api.c.get(f"/api/wifis/{guest['id']}").json()["description"] is None

    # what nobody uses goes: the other Wi-Fi here, the other network there
    assert _net(api, net, wifi_ids=[guest["id"]]).status_code == 200
    assert _wifi(api, guest, network_ids=[net["id"]]).status_code == 200
    # an interface moves between the network's Wi-Fis
    _net(api, net, wifi_ids=[home["id"], guest["id"]])
    assert api.c.put(f"/api/interfaces/{a['id']}", json={"wifi_id": home["id"]}).status_code == 200
    assert api.c.put(f"/api/interfaces/{a['id']}", json={"network_id": other["id"]}).status_code == 422


def test_deleting_either_side_drops_the_links(api, lan):
    home, guest, net, other = lan["home"], lan["guest"], lan["net"], lan["other"]
    _wifi(api, home, network_ids=[net["id"], other["id"]])
    _wifi(api, guest, network_ids=[net["id"]])
    nic = api.interface(api.host("laptop-01")["id"], "wlan0", network_id=net["id"], addressing="dhcp", wifi_id=home["id"])
    assert api.c.delete(f"/api/wifis/{home['id']}").status_code == 200
    assert _wifis_of(api, net) == {guest["id"]}
    assert api.c.get(f"/api/interfaces/{nic['id']}").json()["wifi_id"] is None
    assert api.c.delete(f"/api/networks/{net['id']}").status_code == 200
    assert _networks_of(api, guest) == set()


def test_nothing_of_another_scope_is_linked(api, lan, make_client):
    c = make_client()
    register(c, "bob")
    login(c, "bob")
    bob = Api(c)
    theirs = bob.network(bob.site()["id"], "10.20.90.0/24")
    their_wifi = bob._post("/api/wifis", {"ssid": "elsewhere"})

    assert _net(api, lan["net"], wifi_ids=[lan["home"]["id"], their_wifi["id"]]).status_code == 404
    assert _wifi(api, lan["home"], network_ids=[lan["net"]["id"], theirs["id"]]).status_code == 404
    r = api.c.post("/api/networks", json={"site_id": lan["site"]["id"], "subnet": "10.20.70.0/24", "wifi_ids": [their_wifi["id"]]})
    assert (r.status_code, r.json()["code"]) == (404, "wifi_not_found")
    r = api.c.post("/api/wifis", json={"ssid": "mine", "network_ids": [theirs["id"]]})
    assert (r.status_code, r.json()["code"]) == (404, "network_not_found")
    # a refused create leaves nothing behind
    assert "10.20.70.0/24" not in {n["subnet"] for n in api.c.get("/api/networks").json()}
    assert "mine" not in {w["ssid"] for w in api.c.get("/api/wifis").json()}
    assert _wifis_of(api, lan["net"]) == set() == _networks_of(bob, their_wifi)


@pytest.mark.parametrize("where", ["personal and a workspace", "two workspaces"])
def test_one_user_s_scopes_are_not_linked(api, where):
    """Both rows are the caller's own: only the scope tells them apart."""
    c = api.c

    def scope(name):
        return {"X-Tenant-ID": c.post("/api/tenants", json={"name": name}).json()["id"]}

    def made(path, body, headers):
        r = c.post(path, json=body, headers=headers)
        assert r.status_code == 201, r.text
        return r.json()

    rows = []
    for headers in (scope("team-a"), {} if where.startswith("personal") else scope("team-b")):
        site = made("/api/sites", {"name": "site-a", "latitude": 45.0, "longitude": 9.0}, headers)
        rows.append((
            headers,
            made("/api/networks", {"site_id": site["id"], "subnet": "10.20.30.0/24"}, headers),
            made("/api/wifis", {"ssid": "home-wifi"}, headers),
        ))

    for (headers, net, wifi), (_, other_net, other_wifi) in (rows, rows[::-1]):
        for path, body, code in (
            (f"/api/networks/{net['id']}", {"wifi_ids": [wifi["id"], other_wifi["id"]]}, "wifi_not_found"),
            (f"/api/networks/{net['id']}", {"wifi_id": other_wifi["id"]}, "wifi_not_found"),
            (f"/api/wifis/{wifi['id']}", {"network_ids": [net["id"], other_net["id"]]}, "network_not_found"),
        ):
            r = c.put(path, json=body, headers=headers)
            assert (r.status_code, r.json()["code"]) == (404, code)
        r = c.post("/api/wifis", json={"ssid": "new", "network_ids": [other_net["id"]]}, headers=headers)
        assert (r.status_code, r.json()["code"]) == (404, "network_not_found")
        body = {"site_id": net["site_id"], "subnet": "10.20.40.0/24", "wifi_ids": [other_wifi["id"]]}
        r = c.post("/api/networks", json=body, headers=headers)
        assert (r.status_code, r.json()["code"]) == (404, "wifi_not_found")
    for headers, _, _ in rows:
        assert [n["wifi_ids"] for n in c.get("/api/networks", headers=headers).json()] == [[]]
        assert [w["network_ids"] for w in c.get("/api/wifis", headers=headers).json()] == [[]]


def test_the_links_follow_a_workspace_conversion(api, lan):
    home, guest, net, other = lan["home"], lan["guest"], lan["net"], lan["other"]
    _net(api, net, wifi_ids=[home["id"], guest["id"]])
    _wifi(api, guest, network_ids=[net["id"], other["id"]])
    nic = api.interface(api.host("laptop-01")["id"], "wlan0", network_id=net["id"], addressing="dhcp", wifi_id=guest["id"])

    def check(headers):
        nets = {n["id"]: set(n["wifi_ids"]) for n in api.c.get("/api/networks", headers=headers).json()}
        assert nets == {net["id"]: {home["id"], guest["id"]}, other["id"]: {guest["id"]}}
        wifis = {w["id"]: set(w["network_ids"]) for w in api.c.get("/api/wifis", headers=headers).json()}
        assert wifis == {home["id"]: {net["id"]}, guest["id"]: {net["id"], other["id"]}}
        assert api.c.get(f"/api/interfaces/{nic['id']}", headers=headers).json()["wifi_id"] == guest["id"]

    r = api.c.post("/api/personal/convert-to-tenant", json={"name": "team-a"})
    assert r.status_code == 201, r.text
    tenant = r.json()["id"]
    check({"X-Tenant-ID": tenant})
    assert api.c.get("/api/wifis").json()["code"] == "personal_workspace_missing"
    r = api.c.post(f"/api/tenants/{tenant}/convert-to-personal")
    assert r.status_code == 200, r.text
    check({})


def test_a_mesh_network_takes_no_wifi(api, lan):
    api._post("/api/overlays", {"name": "mesh", "provider": "netbird", "subnet": "100.64.0.0/10"})
    mesh = next(n for n in api.c.get("/api/networks").json() if n["kind"] == "mesh")
    r = _wifi(api, lan["home"], network_ids=[mesh["id"]])
    assert (r.status_code, r.json()["code"]) == (422, "mesh_network_fields")
    assert api.c.post("/api/wifis", json={"ssid": "x", "network_ids": [mesh["id"]]}).status_code == 422
    assert _net(api, mesh, wifi_ids=[lan["home"]["id"]]).json()["code"] == "mesh_network_locked"
    assert _net(api, mesh, wifi_id=lan["home"]["id"]).json()["code"] == "mesh_network_locked"


def test_switching_the_vault_keeps_the_links(api, lan):
    from tests.test_wifi_vault import enable

    _wifi(api, lan["home"], network_ids=[lan["net"]["id"], lan["other"]["id"]])
    r = enable(api.c, [])
    assert r.status_code == 200, r.text
    assert _networks_of(api, lan["home"]) == {lan["net"]["id"], lan["other"]["id"]}


# ---- export / import ------------------------------------------------------


def _restore(api, doc):
    return api.c.post("/api/import", params={"mode": "replace"}, json=doc)


def _by_subnet(api) -> dict[str, set[str]]:
    ssid = {w["id"]: w["ssid"] for w in api.c.get("/api/wifis").json()}
    return {n["subnet"]: {ssid[w] for w in n["wifi_ids"]} for n in api.c.get("/api/networks").json()}


def test_export_carries_the_set_and_imports_back(api, lan):
    _net(api, lan["net"], wifi_ids=[lan["home"]["id"], lan["guest"]["id"]])
    api.interface(api.host("laptop-01")["id"], "wlan0", network_id=lan["net"]["id"], addressing="dhcp", wifi_id=lan["guest"]["id"])
    doc = api.c.get("/api/export").json()
    assert sorted(len(n["wifi_refs"]) for n in doc["networks"]) == [0, 2]
    assert not any("wifi_ref" in n for n in doc["networks"])

    r = _restore(api, doc)
    assert r.status_code == 200, r.text
    assert _by_subnet(api) == {"10.20.30.0/24": {"home-wifi", "guest"}, "10.20.40.0/24": set()}
    nic = api.c.get("/api/interfaces").json()[0]
    assert nic["wifi_id"] in api.c.get(f"/api/networks/{nic['network_id']}").json()["wifi_ids"]


def test_an_export_is_one_moment_of_the_workspace(api, lan, monkeypatch):
    """A Wi-Fi deleted between two of its reads would leave an interface on a
    Wi-Fi its network doesn't have: import refuses that document."""
    from dependencies import engine
    from models import Interface, Wifi
    from routers import transfer

    _net(api, lan["net"], wifi_ids=[lan["guest"]["id"]])
    nic = api.interface(api.host("laptop-01")["id"], "wlan0", network_id=lan["net"]["id"], addressing="dhcp", wifi_id=lan["guest"]["id"])
    read_links = transfer.network_wifi_links

    def delete():
        with Session(engine) as other:
            other.get(Interface, UUID(nic["id"])).wifi_id = None
            other.flush()
            other.delete(other.get(Wifi, UUID(lan["guest"]["id"])))
            other.commit()

    writer = threading.Thread(target=delete)

    def deleted_meanwhile(session, ctx):
        writer.start()
        writer.join(0.7)  # SQLite: it waits for the export to end
        return read_links(session, ctx)

    monkeypatch.setattr(transfer, "network_wifi_links", deleted_meanwhile)
    doc = api.c.get("/api/export").json()
    writer.join(20)
    monkeypatch.undo()
    assert sorted(len(n["wifi_refs"]) for n in doc["networks"]) == [0, 1]
    assert [w["id"] for w in api.c.get("/api/wifis").json()] == [lan["home"]["id"]]
    r = _restore(api, doc)
    assert r.status_code == 200, r.text


def test_a_document_from_before_the_set_imports(api, lan):
    _net(api, lan["net"], wifi_ids=[lan["guest"]["id"]])
    api.interface(api.host("laptop-01")["id"], "wlan0", network_id=lan["net"]["id"], addressing="dhcp", wifi_id=lan["guest"]["id"])
    doc = api.c.get("/api/export").json()
    for n in doc["networks"]:
        refs = n.pop("wifi_refs")
        n["wifi_ref"] = refs[0] if refs else None
    r = _restore(api, doc)
    assert r.status_code == 200, r.text
    assert _by_subnet(api) == {"10.20.30.0/24": {"guest"}, "10.20.40.0/24": set()}


def test_a_document_that_does_not_add_up_is_refused(api, lan):
    _net(api, lan["net"], wifi_ids=[lan["home"]["id"], lan["guest"]["id"]])
    api.interface(api.host("laptop-01")["id"], "wlan0", network_id=lan["net"]["id"], addressing="dhcp", wifi_id=lan["guest"]["id"])
    doc = api.c.get("/api/export").json()
    net = next(n for n in doc["networks"] if n["wifi_refs"])
    refs = net["wifi_refs"]
    net["wifi_refs"] = [*refs, "w_99"]
    r = _restore(api, doc)
    assert (r.status_code, r.json()["code"], r.json()["params"]["ref"]) == (422, "import_wifi_ref_not_found", "w_99")
    on = doc["interfaces"][0]["wifi_ref"]
    net["wifi_refs"] = [x for x in refs if x != on]
    assert _restore(api, doc).json()["code"] == "import_wifi_network_mismatch"
    # a ref said twice is one link
    net["wifi_refs"] = [*refs, *refs]
    assert _restore(api, doc).status_code == 200
