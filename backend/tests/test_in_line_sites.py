"""In-line devices for somebody kept to some sites (#742, #749): a step at a
hidden site is told to be there and nothing else, a position taken is taken,
and nobody takes a device of theirs off a cable of another site."""

from __future__ import annotations

import pytest

from tests.test_site_routes import acme, erin, keep  # noqa: F401 (fixtures)
from tests.test_site_writes import milan_only, world  # noqa: F401
from tests.test_token_workspaces import _in


@pytest.fixture
def crossed(user_client, acme, milan_only, world):  # noqa: F811
    """A cable of Milan through both panels, one of Rome through Milan's."""
    milan, rome, _ = world

    def path(nic: str, *steps) -> None:
        r = user_client.put(
            f"/api/interfaces/{nic}/link/path", headers=_in(acme),
            json={"path": [{"device_id": d, "position": p} for d, p in steps]},
        )
        assert r.status_code == 200, r.text

    for d in (milan, rome):
        r = user_client.post(f"/api/interfaces/{d['free']}/link", json={"peer_interface_id": d["vnic"]}, headers=_in(acme))
        assert r.status_code == 201, r.text
    path(milan["free"], (milan["panel"], 1), (rome["panel"], 7))
    path(rome["free"], (milan["panel"], 2))
    return milan, rome


def _path(client, milan) -> list[dict]:
    host = client.get("/api/hosts/overview", params={"host_id": milan["node"]}).json()[0]
    return next(i["path"] for i in host["interfaces"] if i["id"] == milan["free"])


HIDDEN = {
    "device_id": None, "name": None, "kind": None, "position": None,
    "_withheld": ["device_id", "kind", "name", "position"],
}


def test_a_hidden_step_keeps_its_place(milan_only, crossed):  # noqa: F811
    milan, rome = crossed
    path = _path(milan_only, milan)
    assert path[0] == {"device_id": milan["panel"], "name": "milan-panel", "kind": "patch_panel", "position": 1}
    assert path[1:] == [HIDDEN]
    edges = milan_only.get("/api/topology").json()["edges"]
    # A cable between two hosts is drawn from either end.
    assert [HIDDEN in e["data"]["path"] for e in edges if e["id"].startswith("hcable:")] == [True]
    assert rome["panel"] not in milan_only.get("/api/topology").text


def test_a_position_taken_by_a_hidden_cable(milan_only, crossed):  # noqa: F811
    milan, rome = crossed
    (device,) = milan_only.get("/api/in-line-devices/overview").json()
    assert (device["used"], [x["position"] for x in device["passes"]]) == ([1, 2], [1])
    assert HIDDEN in device["passes"][0]["path"]
    (listed,) = milan_only.get("/api/in-line-devices").json()
    assert listed["used"] == [1, 2]
    assert milan_only.get(f"/api/in-line-devices/{rome['panel']}").status_code == 404


def test_what_passes_through_a_hidden_device_is_not_theirs_to_change(milan_only, crossed):  # noqa: F811
    milan, _ = crossed
    url = f"/api/interfaces/{milan['free']}/link/path"
    for path in ([], [{"device_id": milan["panel"], "position": 1}]):
        r = milan_only.put(url, json={"path": path})
        assert r.status_code in (403, 409), r.text
    assert len(_path(milan_only, milan)) == 2


def test_a_panel_a_hidden_cable_goes_through_cannot_go(milan_only, crossed):  # noqa: F811
    milan, _ = crossed
    r = milan_only.delete(f"/api/in-line-devices/{milan['panel']}")
    assert r.status_code in (403, 409), r.text
    assert milan_only.get(f"/api/in-line-devices/{milan['panel']}").json()["used"] == [1, 2]


def test_a_cable_through_a_hidden_device_stays(milan_only, crossed):  # noqa: F811
    """Disconnecting it would change what goes through the hidden one."""
    milan, _ = crossed
    r = milan_only.delete(f"/api/interfaces/{milan['free']}/link")
    assert (r.status_code, r.json()["code"]) == (409, "used_outside_your_sites")
    assert len(_path(milan_only, milan)) == 2
