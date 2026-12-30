"""A member or an invitation kept to some sites (#742): who chooses them, what
is stored, and that the choice is read again on every request."""

from __future__ import annotations

import threading
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event
from sqlmodel import Session

from db_lock import lock_row
from dependencies import engine
from models import Site, TenantInvitation, TenantInvitationSite, TenantMembershipSite
from tests.conftest import invite, join
from tests.test_access_end_date import (
    END, _events, _id, _member, _member_of, _new, _patch, _rows, _said, _set, _url, _workspace,
)
from tests.test_invitations_accept import _capture, _token

UNKNOWN = (422, "site_access_unknown")
NOT_FOR_ADMIN = (422, "site_access_not_for_admin")


@pytest.fixture
def team(user_client, make_client):
    """alice, the owner of Acme Labs; vic, a viewer; two sites with a network each."""
    t = _workspace(user_client, "Acme Labs")
    vic = _member(make_client, user_client, t, "vic", "viewer")
    return t, user_client, vic, _site(user_client, t, "Milan"), _site(user_client, t, "Rome")


def _in(t: str) -> dict:
    return {"X-Tenant-ID": t}


def _site(admin, t: str, name: str) -> str:
    r = admin.post("/api/sites", json={"name": name}, headers=_in(t))
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _empty(r) -> bool:
    return r.status_code == 422 and [e["type"] for e in r.json()["detail"]] == ["site_access_empty"]


def _limit(*sites: str, wifi: bool = False) -> dict:
    return {"site_ids": list(sites), "wifi_passwords": wifi}


def _sees(client, t: str) -> list[str]:
    r = client.get("/api/sites", headers=_in(t))
    assert r.status_code == 200, r.text
    return sorted(s["name"] for s in r.json())


def _invited(admin, t: str, who: str, sites: dict | None, role: str = "viewer"):
    return admin.post(
        f"/api/tenants/{t}/invitations", json={"identifier": who, "role": role, "sites": sites}
    )


def _accept(client) -> None:
    [row] = client.get("/api/invitations").json()
    assert client.post(f"/api/invitations/{row['id']}/accept").status_code == 200


def _delete(admin, t: str, site: str) -> None:
    assert admin.delete(f"/api/sites/{site}", headers=_in(t)).status_code == 200


def _named(*sites: tuple[str, str], wifi: bool = False) -> dict:
    return {"sites": [{"id": i, "name": n} for i, n in sites], "wifi_passwords": wifi}


# ---------------------------------------------------------------------
# A member
# ---------------------------------------------------------------------

def test_from_the_next_request_they_see_only_those(team):
    t, alice, vic, milan, rome = team
    assert _sees(vic, t) == ["Milan", "Rome"]
    r = _patch(alice, t, vic, sites=_limit(milan))
    assert r.status_code == 200 and r.json()["sites"] == _limit(milan)
    assert _sees(vic, t) == ["Milan"]
    # Set whole, both ways.
    assert _patch(alice, t, vic, sites=_limit(rome, wifi=True)).json()["sites"] == _limit(rome, wifi=True)
    assert _sees(vic, t) == ["Rome"]
    assert _patch(alice, t, vic, sites=None).json()["sites"] is None
    assert _sees(vic, t) == ["Milan", "Rome"]
    assert _rows(TenantMembershipSite) == []


def test_a_token_of_theirs_follows_them(team):
    t, alice, vic, milan, _ = team
    token = vic.post("/api/users/me/api-tokens", json={"name": "script", "scope": "read"}).json()["token"]
    headers = {**_in(t), "Authorization": f"Bearer {token}"}
    assert len(alice.get("/api/sites", headers=headers).json()) == 2
    assert _patch(alice, t, vic, sites=_limit(milan)).status_code == 200
    assert [s["id"] for s in alice.get("/api/sites", headers=headers).json()] == [milan]


def test_what_is_left_out_stays(team):
    t, alice, vic, milan, _ = team
    assert _patch(alice, t, vic, sites=_limit(milan), access_ends_at=END.isoformat()).status_code == 200
    r = _patch(alice, t, vic, role="manager").json()
    assert (r["role"], r["sites"]) == ("manager", _limit(milan)) and r["access_ends_at"]
    r = _patch(alice, t, vic, access_ends_at=None).json()
    assert (r["access_ends_at"], r["sites"]) == (None, _limit(milan))
    assert _patch(alice, t, vic, sites=None, access_ends_at=END.isoformat()).json()["access_ends_at"]


def test_a_choice_names_sites_of_the_workspace_and_at_least_one(team, make_client):
    t, alice, vic, milan, _ = team
    other = _workspace(alice, "Umbrella")
    theirs = _site(alice, other, "Oslo")
    personal = alice.post("/api/sites", json={"name": "Home"}).json()["id"]
    assert _empty(_patch(alice, t, vic, sites=_limit()))
    for wrong in (theirs, personal, str(uuid4())):
        assert _said(_patch(alice, t, vic, sites=_limit(milan, wrong))) == UNKNOWN
        assert _said(_invited(alice, t, "bob", _limit(milan, wrong))) == UNKNOWN
    assert _empty(_invited(alice, t, "bob", _limit()))
    assert _sees(vic, t) == ["Milan", "Rome"] and _rows(TenantInvitation) == []
    # The same one twice is one.
    assert _patch(alice, t, vic, sites=_limit(milan, milan)).json()["sites"] == _limit(milan)


def test_an_admin_sees_everything(team):
    t, alice, vic, milan, _ = team
    assert _said(_patch(alice, t, vic, role="admin", sites=_limit(milan))) == NOT_FOR_ADMIN
    assert _said(_invited(alice, t, "bob", _limit(milan), role="admin")) == NOT_FOR_ADMIN
    assert _patch(alice, t, vic, sites=_limit(milan)).status_code == 200
    r = _patch(alice, t, vic, role="admin").json()
    assert (r["role"], r["sites"]) == ("admin", None)
    assert _sees(vic, t) == ["Milan", "Rome"]
    # Back to viewer: nothing comes back by itself, and one save can choose.
    assert _patch(alice, t, vic, role="viewer").json()["sites"] is None
    assert _patch(alice, t, vic, role="admin").status_code == 200
    assert _patch(alice, t, vic, role="viewer", sites=_limit(milan)).json()["sites"] == _limit(milan)


def test_naming_an_owner_takes_the_limit_off(team):
    t, alice, vic, milan, _ = team
    assert _patch(alice, t, vic, sites=_limit(milan)).status_code == 200
    r = alice.put(f"/api/tenants/{t}/owners/{_id(vic)}")
    assert r.status_code == 200 and r.json()["sites"] is None
    assert _sees(vic, t) == ["Milan", "Rome"] and _rows(TenantMembershipSite) == []


def test_a_mark_left_on_an_admin_says_nothing(team):
    """A version that doesn't know the rule can raise a role and leave it."""
    t, alice, vic, milan, _ = team
    assert _patch(alice, t, vic, sites=_limit(milan)).status_code == 200
    _set("vic", None, role="admin")
    assert _sees(vic, t) == ["Milan", "Rome"]
    assert _member_of(alice, t, "vic")["sites"] is None


def test_no_site_left_is_nothing_never_everything(team):
    t, alice, vic, milan, _ = team
    assert _patch(alice, t, vic, sites=_limit(milan)).status_code == 200
    _delete(alice, t, milan)
    assert _sees(vic, t) == []
    assert _member_of(alice, t, "vic")["sites"] == _limit()
    # What isn't sent still stays: a new role doesn't open the rest.
    assert _patch(alice, t, vic, role="manager").json()["sites"] == _limit()
    assert _sees(vic, t) == []


def test_who_reads_the_choice(team, make_client):
    t, alice, vic, milan, _ = team
    _member(make_client, alice, t, "bob", "viewer")
    assert _patch(alice, t, vic, sites=_limit(milan)).status_code == 200
    assert _member_of(alice, t, "vic")["sites"] == _limit(milan)
    assert _member_of(alice, t, "bob")["sites"] is None
    assert [m["username"] for m in vic.get(f"/api/tenants/{t}/members").json()] == ["vic"]
    [mine] = [x for x in vic.get("/api/tenants").json() if x["id"] == t]
    assert mine["sites"] == _limit(milan)
    assert [x["sites"] for x in alice.get("/api/tenants").json()] == [None]


def test_only_an_admin_from_the_browser_chooses(team):
    t, alice, vic, milan, _ = team
    assert _patch(vic, t, vic, sites=_limit(milan)).status_code == 403
    assert _patch(alice, t, vic, sites=_limit(milan)).status_code == 200
    assert _patch(vic, t, vic, sites=None).status_code == 403
    token = alice.post("/api/users/me/api-tokens", json={"name": "script", "scope": "read-write"}).json()["token"]
    r = vic.patch(_url(t, vic), json={"sites": None}, headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 403
    assert _sees(vic, t) == ["Milan"]


def test_a_limited_member_leaves(team):
    t, alice, vic, milan, _ = team
    assert _patch(alice, t, vic, sites=_limit(milan)).status_code == 200
    assert vic.delete(_url(t, vic)).status_code == 200
    assert _rows(TenantMembershipSite) == [] and _member_of(alice, t, "vic") is None


def test_the_log_says_what_changed_with_the_names(team):
    t, alice, vic, milan, rome = team
    _patch(alice, t, vic, sites=_limit(milan))
    _patch(alice, t, vic, sites=_limit(milan))  # nothing moved
    _patch(alice, t, vic, sites=_limit(milan, rome, wifi=True), access_ends_at=END.isoformat())
    _patch(alice, t, vic, role="admin")
    one, both = _named((milan, "Milan")), _named((milan, "Milan"), (rome, "Rome"), wifi=True)
    assert [e[3] for e in _events("member.access_change")] == [
        {"sites": one, "previous_sites": None},
        {"access_ends_at": END.isoformat(), "previous_access_ends_at": None, "sites": both, "previous_sites": one},
        {"access_ends_at": None, "previous_access_ends_at": END.isoformat(), "sites": None, "previous_sites": both},
    ]


def test_nobody_limited_costs_no_query(team):
    t, alice, _, milan, _ = team
    invite(alice, t, "bob", "viewer")
    seen: list[str] = []
    listen = lambda conn, cursor, statement, *a: seen.append(statement)  # noqa: E731
    event.listen(engine, "before_cursor_execute", listen)
    try:
        for path in ("/api/tenants", f"/api/tenants/{t}/members", f"/api/tenants/{t}/invitations", "/api/invitations"):
            assert alice.get(path).status_code == 200
    finally:
        event.remove(engine, "before_cursor_execute", listen)
    assert seen and not [s for s in seen if "_site " in s or "_site\n" in s]


# ---------------------------------------------------------------------
# An invitation
# ---------------------------------------------------------------------

def test_the_choice_travels_with_the_invitation(team, make_client):
    t, alice, _, milan, _ = team
    bob = _new(make_client, "bob")
    r = _invited(alice, t, "bob", _limit(milan, wifi=True), role="manager")
    assert r.status_code == 201 and r.json()["sites"] == _limit(milan, wifi=True)
    assert [i["sites"] for i in alice.get(f"/api/tenants/{t}/invitations").json()] == [_limit(milan, wifi=True)]
    [mine] = bob.get("/api/invitations").json()
    assert mine["site_names"] == ["Milan"]
    _accept(bob)
    assert _sees(bob, t) == ["Milan"]
    assert _member_of(alice, t, "bob")["sites"] == _limit(milan, wifi=True)
    assert _rows(TenantInvitationSite) == []
    said = {"role": "manager", "sites": _named((milan, "Milan"), wifi=True)}
    assert [e[3] for e in _events("invitation.create", "invitation.accept") if "sites" in e[3]] == [said, said]


def test_inviting_again_replaces_the_choice(team, make_client):
    t, alice, _, milan, rome = team
    bob = _new(make_client, "bob")
    _invited(alice, t, "bob", _limit(milan))
    _invited(alice, t, "bob", _limit(rome))
    assert len(_rows(TenantInvitationSite)) == 1
    _accept(bob)
    assert _sees(bob, t) == ["Rome"]


def test_a_site_gone_before_they_accept(team, make_client):
    t, alice, _, milan, rome = team
    bob, carol = _new(make_client, "bob"), _new(make_client, "carol")
    _invited(alice, t, "bob", _limit(milan))
    _invited(alice, t, "carol", _limit(milan, rome))
    _delete(alice, t, milan)
    [mine] = bob.get("/api/invitations").json()
    assert mine["site_names"] == []
    _accept(bob)
    _accept(carol)
    assert _sees(bob, t) == [] and _member_of(alice, t, "bob")["sites"] == _limit()
    assert _sees(carol, t) == ["Rome"]


def test_the_mail_and_the_link_name_the_sites(team, make_client, monkeypatch):
    t, alice, _, milan, rome = team
    sent = _capture(monkeypatch)
    assert _invited(alice, t, "dora@example.com", _limit(rome, milan)).status_code == 201
    assert "You will see only these sites: Milan, Rome." in sent[-1][2]
    r = make_client().post("/api/invitations/link/lookup", json={"token": _token(sent)})
    assert r.status_code == 200 and r.json()["site_names"] == ["Milan", "Rome"]
    assert _invited(alice, t, "dora@example.com", None).status_code == 201
    assert "sites" not in sent[-1][2]


def test_signing_up_from_the_link_keeps_the_choice(team, make_client, monkeypatch):
    t, alice, _, milan, _ = team
    sent = _capture(monkeypatch)
    assert _invited(alice, t, "dora@example.com", _limit(milan)).status_code == 201
    dora = make_client()
    r = dora.post("/api/invitations/link/register", json={
        "token": _token(sent), "username": "dora", "password": "correct-horse-battery",
    })
    assert r.status_code == 200, r.text
    assert _sees(dora, t) == ["Milan"]


# ---------------------------------------------------------------------
# At the same time
# ---------------------------------------------------------------------

def test_a_site_deleted_while_it_is_chosen(team):
    """Either the choice came first and lost its site, or it is refused:
    never a 500, never everything."""
    t, alice, vic, milan, _ = team
    out: dict = {}
    go = threading.Barrier(2)

    def run(name, call):
        go.wait()
        out[name] = call()

    threads = [
        threading.Thread(target=run, args=("choose", lambda: _patch(alice, t, vic, sites=_limit(milan)))),
        threading.Thread(target=run, args=("delete", lambda: alice.delete(f"/api/sites/{milan}", headers=_in(t)))),
    ]
    for x in threads:
        x.start()
    for x in threads:
        x.join(30)
    assert out["delete"].status_code == 200, out["delete"].text
    if out["choose"].status_code == 200:
        assert _sees(vic, t) == []
    else:
        assert _said(out["choose"]) == UNKNOWN
        assert _sees(vic, t) == ["Rome"]


def test_a_role_changed_while_a_site_of_theirs_goes(team):
    """The sites that aren't sent stay, less the one that went meanwhile."""
    t, alice, vic, milan, rome = team
    assert _patch(alice, t, vic, sites=_limit(milan, rome)).status_code == 200
    out: dict = {}
    with Session(engine) as s:
        lock_row(s, Site, UUID(milan))
        s.delete(s.get(Site, UUID(milan)))
        s.flush()
        thread = threading.Thread(target=lambda: out.update(r=_patch(alice, t, vic, role="manager")))
        thread.start()
        thread.join(0.7)
        assert thread.is_alive(), "it did not wait for the deletion"
        s.commit()
    thread.join(20)
    assert out["r"].status_code == 200, out["r"].text
    assert (out["r"].json()["role"], out["r"].json()["sites"]) == ("manager", _limit(rome))
