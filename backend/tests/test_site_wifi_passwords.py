"""The Wi-Fi passwords of an access kept to some sites (#742): hidden and said
so, unless an admin ticked "Wi-Fi passwords too"."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from sqlmodel import Session, select

import models as m
from dependencies import engine
from site_access import SiteAccess, limit_session
from tests.test_access_end_date import _said, _workspace
from tests.test_site_members import _in, _limit, _site
from tests.test_site_tokens import _call, _make, _patch
from tests.test_wifi_vault import VAULT, env

HIDDEN = (403, "wifi_passwords_hidden")


@pytest.fixture
def office(user_client):
    """alice's Acme Labs: Milan, where "office" is broadcast, on a network."""
    t = _workspace(user_client, "Acme Labs")
    milan = _site(user_client, t, "Milan")
    r = user_client.post("/api/networks", json={"subnet": "10.0.0.0/24", "site_id": milan}, headers=_in(t))
    network = r.json()["id"]
    r = user_client.post(
        "/api/wifis", headers=_in(t),
        json={"ssid": "office", "password": "correct-horse", "security": "WPA2", "network_ids": [network]},
    )
    assert r.status_code == 201, r.text
    return t, user_client, milan, network, r.json()["id"]


def _token(office, wifi: bool, **fields) -> dict:
    t, alice, milan, *_ = office
    return _make(alice, t, "manager", sites=_limit(milan, wifi=wifi), **fields)


def _stored(wifi_id: str) -> str | None:
    with Session(engine) as s:
        return s.exec(select(m.Wifi.password).where(m.Wifi.id == UUID(wifi_id))).one()


def test_hidden_and_said_unless_ticked(office, make_client):
    t, alice, milan, _, wifi = office
    made = _token(office, wifi=False)
    for path in ("/api/wifis", f"/api/wifis/{wifi}", "/api/wifis/overview"):
        answer = _call(make_client, made, path)
        assert answer.status_code == 200 and "correct-horse" not in answer.text
    [row] = _call(make_client, made, "/api/wifis").json()
    assert (row["ssid"], row["password"], row["_withheld"]) == ("office", None, ["password"])
    _patch(alice, t, made, sites=_limit(milan, wifi=True))
    [row] = _call(make_client, made, "/api/wifis").json()
    assert row["password"] == "correct-horse" and "_withheld" not in row


def test_hidden_whether_there_is_one_or_not(office, make_client):
    t, alice, _, network, _ = office
    r = alice.post("/api/wifis", json={"ssid": "guests", "security": "WPA2", "network_ids": [network]}, headers=_in(t))
    assert r.status_code == 201, r.text
    rows = _call(make_client, _token(office, wifi=False), "/api/wifis").json()
    assert [(w["password"], w["_withheld"]) for w in rows] == [(None, ["password"])] * 2


def test_they_never_write_what_they_do_not_read(office, make_client):
    *_, network, wifi = office
    made = _token(office, wifi=False)

    def put(**body):
        return _call(make_client, made, f"/api/wifis/{wifi}", "PUT", json=body)

    # The one in place, another and none get the same answer: nobody tries passwords here.
    assert [_said(put(password=p)) for p in ("correct-horse", "wrong", None)] == [HIDDEN] * 3
    new = {"ssid": "iot", "security": "WPA2", "network_ids": [network]}
    assert _said(_call(make_client, made, "/api/wifis", "POST", json={**new, "password": "mine-1234"})) == HIDDEN
    assert _stored(wifi) == "correct-horse"
    # The rest of it is theirs to change.
    changed = put(description="Second floor")
    assert changed.status_code == 200 and changed.json()["_withheld"] == ["password"], changed.text
    assert _call(make_client, made, "/api/wifis", "POST", json=new).status_code == 201
    assert _stored(wifi) == "correct-horse"


def test_ticked_they_write_it_too(office, make_client):
    *_, wifi = office
    r = _call(make_client, _token(office, wifi=True), f"/api/wifis/{wifi}", "PUT", json={"password": "battery-staple"})
    assert r.status_code == 200 and r.json()["password"] == "battery-staple" == _stored(wifi)


def test_encrypted_passwords(office, make_client):
    """Ticked: the encrypted text, and what a passphrase is checked with."""
    t, alice, milan, _, wifi = office
    swap = {"wifi_id": wifi, "old": "correct-horse", "new": env("a")}
    r = alice.put("/api/wifi-vault", json={"vault": VAULT, "passwords": [swap]}, headers=_in(t))
    assert r.status_code == 200, r.text
    made = _token(office, wifi=False)
    refused = _call(make_client, made, "/api/wifi-vault")
    assert _said(refused) == HIDDEN and VAULT["salt"] not in refused.text
    assert env("a") not in _call(make_client, made, "/api/wifis").text
    _patch(alice, t, made, sites=_limit(milan, wifi=True))
    assert _call(make_client, made, "/api/wifi-vault").json()["vault"]["salt"] == VAULT["salt"]
    assert _call(make_client, made, "/api/wifis").json()[0]["password"] == env("a")


def test_limits_that_show_it_do_not_bring_it_back(office, make_client):
    made = _token(office, wifi=False, limits={"areas": {"wifis": {"show": ["ssid", "password"]}}})
    [row] = _call(make_client, made, "/api/wifis").json()
    assert row["ssid"] == "office" and row["password"] is None
    assert "password" in row["_withheld"] and "_withheld" not in row["_withheld"]


@pytest.mark.parametrize("change", ["new", "changed", "cleared"])
def test_a_route_that_forgets_to_ask_is_stopped(office, change):
    t, _, milan, network, wifi = office
    with Session(engine) as s:
        access = SiteAccess(frozenset({UUID(milan)}))
        limit_session(s, UUID(t), access, writing=True)
        row = s.get(m.Wifi, UUID(wifi)) if change != "new" else m.Wifi(id=uuid4(), ssid="iot", tenant_id=UUID(t))
        row.password, row.security = None if change == "cleared" else "another-1234", "WPA2"
        s.add(row)
        with pytest.raises(RuntimeError, match="password"):
            s.commit()
    assert _stored(wifi) == "correct-horse"
