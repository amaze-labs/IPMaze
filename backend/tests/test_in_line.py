"""In-line devices (#749): what a cable or an Internet line passes through."""

from uuid import uuid4

import pytest


@pytest.fixture
def site(api):
    return api.site()["id"]


@pytest.fixture
def device(api, site):
    """Makes one: `device("patch_panel", "panel", positions=24)`."""
    def make(kind="patch_panel", name=None, **fields) -> dict:
        body = {"site_id": site, "kind": kind, "name": name or kind, **fields}
        return api._post("/api/in-line-devices", body)
    return make


def _ports(api, appliance) -> dict[int, str]:
    return {p["number"]: p["id"] for p in api.c.get(f"/api/appliances/{appliance['id']}").json()["ports"]}


class Cable:
    """One cable and the two ends its path is read from."""

    def __init__(self, api, a: str, b: str, body: dict):
        self.api, self.ends, self.body = api, (a, b), body

    def connect(self, path=None):
        body = self.body if path is None else {**self.body, "path": path}
        return self.api.c.post(f"{self.ends[0]}/link", json=body)

    def write(self, path, end=0):
        return self.api.c.put(f"{self.ends[end]}/link/path", json={"path": path})

    def disconnect(self, end=0):
        r = self.api.c.delete(f"{self.ends[end]}/link")
        assert r.status_code == 200, r.text


def _port_url(appliance, port_id):
    return f"/api/appliances/{appliance['id']}/ports/{port_id}"


@pytest.fixture
def cables(api, site):
    """A cable of each kind, none connected: port to port, port to interface,
    interface to interface (stored in the order of the two ids)."""
    sw, rt = api.appliance(site, "sw-core"), api.appliance(site, "sw-hall")
    a, b = _ports(api, sw), _ports(api, rt)
    nas, pc = api.host("nas-01"), api.host("pc-01")
    nics = [api.interface(h["id"], n)["id"] for h in (nas, pc) for n in ("eth0", "eth1")]
    return {
        "ports": Cable(api, _port_url(sw, a[1]), _port_url(rt, b[1]), {"peer_port_id": b[1]}),
        "host": Cable(api, _port_url(sw, a[2]), f"/api/interfaces/{nics[0]}", {"peer_interface_id": nics[0]}),
        "hosts": Cable(
            api, f"/api/interfaces/{nics[1]}", f"/api/interfaces/{nics[2]}", {"peer_interface_id": nics[2]},
        ),
        "hosts_turned": Cable(
            api, f"/api/interfaces/{nics[2]}", f"/api/interfaces/{nics[1]}", {"peer_interface_id": nics[1]},
        ),
        "other": Cable(api, _port_url(sw, a[3]), _port_url(rt, b[3]), {"peer_port_id": b[3]}),
    }


def _at(device, position=None) -> dict:
    return {"device_id": device["id"], "position": position}


def _names(r) -> list:
    assert r.status_code == 200, r.text
    return [(s["name"], s["position"]) for s in r.json()["path"]]



def _used(api, device) -> list[int]:
    return api.c.get(f"/api/in-line-devices/{device['id']}").json()["used"]


def _refused(r, code, status):
    assert r.status_code == status, r.text
    assert code in r.text, r.text


# ---- a path ------------------------------------------------------------


@pytest.mark.parametrize("which", ["ports", "host", "hosts", "hosts_turned"])
def test_a_path_reads_in_order_from_both_ends(api, device, cables, which):
    panel, socket = device(positions=24, name="panel"), device("wall_socket", "socket", positions=2)
    surge = device("surge_protector", "surge")
    cable = cables[which]
    assert cable.connect([_at(panel, 7), _at(socket, 2), _at(surge)]).status_code == 201
    there = [("panel", 7), ("socket", 2), ("surge", None)]
    same = [_at(panel, 7), _at(socket, 2), _at(surge)]
    # The same path again, from either end, is no conflict with itself.
    assert _names(cable.write(same)) == there
    assert _names(cable.write(same[::-1], end=1)) == there[::-1]
    assert _names(cable.write([same[1], same[0], same[2]])) == [there[1], there[0], there[2]]
    assert _names(cable.write([_at(panel, 8)], end=1)) == [("panel", 8)]
    assert (_used(api, panel), _used(api, socket), _used(api, surge)) == ([8], [], [])
    assert _names(cable.write([])) == []


# An interface's own disconnect is for a cable between two hosts.
@pytest.mark.parametrize("which, end", [("ports", 0), ("ports", 1), ("host", 0), ("hosts", 0), ("hosts", 1)])
def test_a_disconnect_frees_the_positions(api, device, cables, which, end):
    panel = device(positions=24)
    cable = cables[which]
    assert cable.connect([_at(panel, 7)]).status_code == 201
    cable.disconnect(end)
    assert _used(api, panel) == []
    assert cable.connect().status_code == 201
    assert _names(cable.write([_at(panel, 7)])) == [("patch_panel", 7)]


def test_nothing_to_write_a_path_on(device, cables):
    panel = device()
    _refused(cables["ports"].write([_at(panel)]), "port_not_connected", 404)
    _refused(cables["hosts"].write([_at(panel)]), "interface_not_cabled", 404)


def test_what_a_path_refuses(api, device, cables):
    panel, one = device(positions=24, name="panel"), device("wall_socket", "one")
    modem, ont = device("modem"), device("ont")
    cable = cables["ports"]
    assert cable.connect().status_code == 201
    _refused(cable.write([_at(panel)]), "path_position_required", 422)
    _refused(cable.write([_at(panel, 25)]), "path_position_missing", 422)
    _refused(cable.write([_at(panel, 0)]), "in_line_positions_out_of_range", 422)
    _refused(cable.write([_at(panel, 1), _at(panel, 2)]), "path_device_twice", 422)
    _refused(cable.write([_at(modem)]), "path_line_only", 422)
    _refused(cable.write([_at(ont)]), "path_line_only", 422)
    _refused(cable.write([{"device_id": str(uuid4())}]), "in_line_device_not_found", 404)
    assert cable.write([_at(one)] * 17).status_code == 422
    # A refused connect leaves no cable behind.
    _refused(cables["other"].connect([_at(modem)]), "path_line_only", 422)
    assert cables["other"].connect().status_code == 201


def test_one_cable_per_position(api, device, cables):
    panel, one = device(positions=24, name="panel"), device("wall_socket", "one")
    assert cables["ports"].connect([_at(panel, 7), _at(one)]).status_code == 201
    r = cables["host"].connect([_at(panel, 7)])
    _refused(r, "path_position_taken", 409)
    assert "panel" in r.text and "7" in r.text
    _refused(cables["hosts"].connect([_at(one)]), "path_device_taken", 409)
    assert cables["host"].connect([_at(panel, 8)]).status_code == 201
    _refused(cables["host"].write([_at(panel, 7)]), "path_position_taken", 409)
    assert _used(api, panel) == [7, 8]


def test_sixteen_devices_is_the_most(device, cables):
    many = [_at(device("surge_protector", f"s{i}")) for i in range(17)]
    assert cables["ports"].connect(many[:16]).status_code == 201
    assert cables["ports"].write(many).status_code == 422


def test_deleting_a_port_or_a_device(api, site, device, cables):
    panel, socket = device(positions=24, name="panel"), device("wall_socket", "socket")
    cable = cables["ports"]
    assert cable.connect([_at(panel, 1), _at(socket)]).status_code == 201
    assert api.c.delete(f"/api/in-line-devices/{panel['id']}").status_code == 200
    assert _names(cable.write([_at(socket)])) == [("socket", None)]
    assert api.c.delete(cable.ends[1]).status_code == 200
    assert _used(api, socket) == []


# ---- an Internet line --------------------------------------------------


@pytest.fixture
def line(api, site):
    """A router's WAN port: `line(path=…)` saves its line."""
    router = api.appliance(site, "gw-01", kind="router")
    url = _port_url(router, _ports(api, router)[1])

    def save(**fields):
        return api.c.put(f"{url}/uplink", json={"kind": "fiber", "make_wan": True, **fields})
    save.url = url
    return save


def _line_path(r) -> list:
    assert r.status_code == 200, r.text
    return [(s["name"], s["position"]) for s in r.json()["path"]]


def test_a_line_passes_through_a_modem(api, site, device, line):
    ont, surge = device("ont"), device("surge_protector", "surge")
    want = [("surge", None), ("ont", None)]
    assert _line_path(line(path=[_at(surge), _at(ont)])) == want
    assert _line_path(line()) == want  # omitted keeps it
    assert _line_path(line(path=None)) == want
    overview = api.c.get("/api/sites/overview", params={"site_id": site}).json()[0]
    assert [s["name"] for s in overview["uplinks"][0]["path"]] == ["surge", "ont"]
    _refused(line(path=[_at(device("poe_injector"))]), "path_cable_only", 422)
    assert _line_path(line(path=[])) == []
    assert _line_path(line(path=[_at(ont)])) == [("ont", None)]
    assert api.c.delete(f"{line.url}/uplink").status_code == 200
    assert _used(api, ont) == []


def test_a_cellular_port_is_its_own_modem(api, device, line):
    modem = device("modem")
    assert line(path=[_at(modem)]).status_code == 200
    _refused(api.c.put(line.url, json={"media": "LTE", "speed": None}), "port_line_has_path", 409)
    assert line(path=[]).status_code == 200
    r = api.c.put(line.url, json={"media": "LTE", "speed": None})
    assert r.status_code == 200, r.text
    _refused(line(path=[_at(modem)]), "path_on_cellular", 422)


def test_the_line_of_a_host(api, device):
    nic = api.interface(api.host("vps-01")["id"], "eth0")["id"]
    modem = device("modem")
    r = api.c.put(f"/api/interfaces/{nic}/uplink", json={"kind": "cable", "path": [_at(modem)]})
    assert _line_path(r) == [("modem", None)]


# ---- the device --------------------------------------------------------


def test_a_device_is_recorded(api, site, device):
    made = device("poe_injector", "  inj-01 ", model="PI-30", poe_standard="at")
    assert (made["name"], made["positions"], made["used"]) == ("inj-01", 1, [])
    url = f"/api/in-line-devices/{made['id']}"
    assert api.c.get(url).json() == made
    assert [d["id"] for d in api.c.get("/api/in-line-devices").json()] == [made["id"]]
    assert api.c.put(url, json={"description": "attic", "positions": 4}).json()["positions"] == 4
    _refused(api.c.put(url, json={"kind": "wall_socket"}), "in_line_poe_injector_only", 422)
    assert api.c.put(url, json={"kind": "wall_socket", "poe_standard": None}).status_code == 200
    assert api.c.delete(url).status_code == 200
    assert api.c.get(url).status_code == 404


@pytest.mark.parametrize("fields, status", [
    ({"kind": "switch"}, 422), ({"name": "  "}, 422), ({"positions": 0}, 422), ({"positions": 145}, 422),
    ({"poe_standard": "at"}, 422), ({"kind": "poe_injector", "poe_standard": "ax"}, 422),
    ({"site_id": str(uuid4())}, 404), ({"name": "taken"}, 409),
])
def test_what_a_device_refuses(api, site, device, fields, status):
    device(name="taken")
    other = device(name="other")
    body = {"kind": "patch_panel", "name": "new", "site_id": site, **fields}
    assert api.c.post("/api/in-line-devices", json=body).status_code == status
    assert api.c.put(f"/api/in-line-devices/{other['id']}", json=fields).status_code == status


@pytest.mark.parametrize("field", ["kind", "name", "site_id", "positions"])
def test_what_a_device_always_has(api, device, field):
    assert api.c.put(f"/api/in-line-devices/{device()['id']}", json={field: None}).status_code == 422


def test_while_a_cable_goes_through_it(api, site, device, cables):
    panel, elsewhere = device(positions=24), api.site("Shed")["id"]
    url = f"/api/in-line-devices/{panel['id']}"
    assert cables["ports"].connect([_at(panel, 1)]).status_code == 201
    assert cables["host"].connect([_at(panel, 7)]).status_code == 201
    _refused(api.c.put(url, json={"kind": "wall_socket"}), "in_line_in_use", 409)
    _refused(api.c.put(url, json={"site_id": elsewhere}), "in_line_in_use", 409)
    _refused(api.c.put(url, json={"positions": 6}), "in_line_position_used", 409)
    # The values it has already are no change.
    r = api.c.put(url, json={"kind": "patch_panel", "site_id": site, "positions": 7, "name": "rack panel"})
    assert r.status_code == 200, r.text
    cables["host"].disconnect()
    assert api.c.put(url, json={"positions": 1}).status_code == 200
    assert _names(cables["ports"].write([_at(panel)])) == [("rack panel", None)]


def test_another_workspace_has_its_own(make_client, device, cables):
    from tests.conftest import login, register
    panel = device()
    other = make_client()
    register(other, "other-user")
    login(other, "other-user")
    url = f"/api/in-line-devices/{panel['id']}"
    assert other.get("/api/in-line-devices").json() == []
    assert [other.get(url).status_code, other.put(url, json={"name": "x"}).status_code, other.delete(url).status_code] == [404] * 3


# ---- what is read ------------------------------------------------------


def _overview(api, device) -> dict:
    r = api.c.get("/api/in-line-devices/overview", params={"device_id": device["id"]})
    assert r.status_code == 200, r.text
    return r.json()[0]


def test_what_goes_through_a_device(api, device, cables, line):
    panel, socket, modem = device(positions=24, name="panel"), device("wall_socket", "socket"), device("modem")
    assert cables["host"].connect([_at(panel, 2), _at(socket)]).status_code == 201
    assert cables["hosts"].connect([_at(panel, 5)]).status_code == 201
    assert line(path=[_at(panel, 9), _at(modem)], carrier="Example Fibre").status_code == 200
    got = _overview(api, panel)
    assert got["used"] == [2, 5, 9]
    first, second, third = got["passes"]
    assert (first["a"]["appliance_name"], first["b"]["hostname"], first["uplink"]) == ("sw-core", "nas-01", None)
    assert [(s["name"], s["position"]) for s in first["path"]] == [("panel", 2), ("socket", None)]
    assert {second["a"]["hostname"], second["b"]["hostname"]} == {"nas-01", "pc-01"}
    assert (third["a"]["appliance_name"], third["b"], third["uplink"]["carrier"]) == ("gw-01", None, "Example Fibre")
    assert len(api.c.get("/api/in-line-devices/overview").json()) == 3
    missing = api.c.get("/api/in-line-devices/overview", params={"device_id": str(uuid4())})
    _refused(missing, "in_line_device_not_found", 404)


def test_the_topology_has_the_path(api, device, cables):
    panel, socket = device(positions=24, name="panel"), device("wall_socket", "socket")
    assert cables["ports"].connect([_at(panel, 1), _at(socket)]).status_code == 201
    assert cables["hosts"].connect([_at(panel, 2)]).status_code == 201
    edges = {e["id"].split(":")[0]: e["data"]["path"] for e in api.c.get("/api/topology").json()["edges"]
             if e["id"].startswith(("cable:", "hcable:"))}
    assert [s["name"] for s in edges["cable"]] == ["panel", "socket"]
    assert [(s["name"], s["position"]) for s in edges["hcable"]] == [("panel", 2)]


# ---- PoE ---------------------------------------------------------------


@pytest.fixture
def ap(api, site):
    """An access point that needs 802.3at on a switch that supplies af."""
    sw = api.appliance(site, "sw-poe", ports=None)
    port = api._post(f"/api/appliances/{sw['id']}/ports", {"number": 1, "media": "RJ45", "poe_standard": "af"})
    ap = api._post("/api/appliances", {"site_id": site, "name": "ap-hall", "kind": "ap", "poe_needed": "at"})
    return sw, ap, Cable(api, _port_url(sw, port["id"]), _port_url(ap, _ports(api, ap)[0]), {"peer_port_id": _ports(api, ap)[0]})


def _port_of(api, appliance) -> dict:
    return api.c.get("/api/appliances/overview", params={"appliance_id": appliance["id"]}).json()[0]["ports"][0]


def test_the_nearest_injector_powers_it(api, device, ap):
    sw, hall, cable = ap
    far, near = device("poe_injector", "far", poe_standard="bt4"), device("poe_injector", "near")
    assert cable.connect().status_code == 201
    assert (_port_of(api, sw)["poe_out"], _port_of(api, hall)["poe_in"]) == ("short", "short")
    # Far from the access point, near to it; a standard nobody recorded is enough.
    assert cable.write([_at(far), _at(near)]).status_code == 200
    port = _port_of(api, hall)
    assert (port["poe_in"], port["poe_injector"]["name"]) == ("powered", "near")
    assert [s["name"] for s in port["path"]] == ["near", "far"]
    port = _port_of(api, sw)
    assert (port["poe_out"], port["poe_in"], port["poe_injector"]) == (None, None, None)
    assert (_overview(api, near)["passes"][0]["powers"], _overview(api, far)["passes"][0]["powers"]) == ("b", None)
    assert cable.write([]).status_code == 200
    weak = device("poe_injector", "weak", poe_standard="af")
    assert cable.write([_at(weak)]).status_code == 200
    assert _port_of(api, hall)["poe_in"] == "short"


def test_an_injector_between_two_hosts(api, device):
    cam, nvr = api.host("cam-01"), api.host("nvr-01")
    a = api.interface(cam["id"], "eth0", poe_needed="af")["id"]
    b = api.interface(nvr["id"], "eth0")["id"]
    injector = device("poe_injector", "inj", poe_standard="at")
    assert Cable(api, f"/api/interfaces/{b}", "", {"peer_interface_id": a}).connect([_at(injector)]).status_code == 201

    def nic(host):
        return api.c.get("/api/hosts/overview", params={"host_id": host["id"]}).json()[0]["interfaces"][0]
    assert (nic(cam)["poe_in"], nic(cam)["poe_injector"]["name"]) == ("powered", "inj")
    assert (nic(nvr)["poe_in"], nic(nvr)["poe_injector"]) == (None, None)
    assert [s["name"] for s in nic(nvr)["path"]] == ["inj"]
    got = _overview(api, injector)["passes"][0]
    assert got[got["powers"]]["hostname"] == "cam-01"
