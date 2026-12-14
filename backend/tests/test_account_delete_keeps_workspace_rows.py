"""Deleting an account removes what is the account's, never a workspace's
(#443). A workspace row keeps its creator's `user_id`, and that foreign key
cascades: without a detach, the creator deleting their account took with it
every row they had made in any workspace — and whatever other members had
hung under those rows."""

from sqlmodel import Session, select

from dependencies import engine
from models import Network, Site
from tests.conftest import PASSWORD, Api, join, login, register


def _workspace(admin, member, role="manager"):
    r = admin.post("/api/tenants", json={"name": "acme"})
    assert r.status_code == 201, r.text
    tid = r.json()["id"]
    join(admin, member, tid, "bob", role)
    return tid


def _count(client, path, tid=None):
    headers = {"X-Tenant-ID": tid} if tid else {}
    r = client.get(path, headers=headers)
    assert r.status_code == 200, r.text
    return len(r.json())


def _delete_account(client):
    r = client.request("DELETE", "/api/users/me", json={"password": PASSWORD})
    assert r.status_code == 200, r.text


def _bob(make_client):
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    return bob


def test_an_ex_member_deleting_their_account_leaves_the_workspace_intact(
    user_client, make_client
):
    bob = _bob(make_client)
    tid = _workspace(user_client, bob)
    r = bob.post(
        "/api/sites",
        json={"name": "site-a", "latitude": 45.0, "longitude": 9.0},
        headers={"X-Tenant-ID": tid},
    )
    assert r.status_code == 201, r.text
    site = r.json()
    r = user_client.post(
        "/api/networks",
        json={"site_id": site["id"], "subnet": "10.20.0.0/24"},
        headers={"X-Tenant-ID": tid},
    )
    assert r.status_code == 201, r.text

    bob_id = bob.get("/api/users/me").json()["id"]
    r = user_client.delete(f"/api/tenants/{tid}/members/{bob_id}")
    assert r.status_code == 200, r.text

    _delete_account(bob)

    assert _count(user_client, "/api/sites", tid) == 1
    assert _count(user_client, "/api/networks", tid) == 1
    with Session(engine) as s:
        row = s.exec(select(Site).where(Site.name == "site-a")).one()
        # Detached like a service token's row: nobody's personally.
        assert row.user_id is None
        assert str(row.tenant_id) == tid


def test_a_member_deleting_their_account_leaves_their_workspace_rows(
    user_client, make_client
):
    bob = _bob(make_client)
    tid = _workspace(user_client, bob)
    r = bob.post(
        "/api/sites",
        json={"name": "site-b", "latitude": 45.0, "longitude": 9.0},
        headers={"X-Tenant-ID": tid},
    )
    assert r.status_code == 201, r.text

    _delete_account(bob)

    assert _count(user_client, "/api/sites", tid) == 1
    # The workspace keeps working on the detached row: it can be edited
    # and deleted by a member like any other.
    sid = r.json()["id"]
    r = user_client.put(
        f"/api/sites/{sid}", json={"name": "site-b2"}, headers={"X-Tenant-ID": tid}
    )
    assert r.status_code == 200, r.text
    r = user_client.delete(f"/api/sites/{sid}", headers={"X-Tenant-ID": tid})
    assert r.status_code == 200, r.text


def test_the_personal_rows_still_go_with_the_account(user_client, make_client):
    bob = _bob(make_client)
    api = Api(bob)
    site = api.site("home-b")
    api.network(site["id"], "10.30.0.0/24")

    _delete_account(bob)

    with Session(engine) as s:
        assert s.exec(select(Site).where(Site.name == "home-b")).first() is None
        assert s.exec(select(Network).where(Network.subnet == "10.30.0.0/24")).first() is None
