"""An account can't be deleted while it is the last admin of a workspace
(#452): the workspace would be left with members and service tokens nobody
can manage, revoke or delete. Handing the role over, or deleting the
workspace, comes first."""

from tests.conftest import PASSWORD, join, login, register


def _delete(client):
    return client.request("DELETE", "/api/users/me", json={"password": PASSWORD})


def _workspace(client, name="acme"):
    r = client.post("/api/tenants", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_the_last_admin_of_a_shared_workspace_cant_delete_the_account(
    user_client, make_client
):
    tid = _workspace(user_client)
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    join(user_client, bob, tid, "bob", "manager")
    r = user_client.post(f"/api/tenants/{tid}/tokens", json={"name": "agent", "role": "manager"})
    assert r.status_code == 201, r.text

    r = _delete(user_client)
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "account_delete_last_admin"
    assert r.json()["params"] == {"tenant": "acme"}
    assert user_client.get("/api/users/me").status_code == 200

    # Once bob is an admin too, alice can go; the workspace keeps an admin.
    bob_id = bob.get("/api/users/me").json()["id"]
    r = user_client.patch(f"/api/tenants/{tid}/members/{bob_id}", json={"role": "admin"})
    assert r.status_code == 200, r.text
    assert _delete(user_client).status_code == 200
    members = bob.get(f"/api/tenants/{tid}/members").json()
    assert [m["role"] for m in members] == ["admin"]


def test_the_sole_member_deletes_the_workspace_first(user_client):
    tid = _workspace(user_client, "solo")
    r = _delete(user_client)
    assert r.status_code == 409, r.text
    assert r.json()["params"] == {"tenant": "solo"}

    r = user_client.delete(f"/api/tenants/{tid}")
    assert r.status_code == 200, r.text
    assert _delete(user_client).status_code == 200


def test_a_manager_or_viewer_can_always_delete_the_account(user_client, make_client):
    tid = _workspace(user_client)
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    join(user_client, bob, tid, "bob", "viewer")
    assert _delete(bob).status_code == 200


def test_leaving_still_keeps_the_last_admin(user_client):
    tid = _workspace(user_client)
    me = user_client.get("/api/users/me").json()["id"]
    r = user_client.delete(f"/api/tenants/{tid}/members/{me}")
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "last_admin"
