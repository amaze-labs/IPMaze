"""Hiding the personal workspace (#294): a UI preference, never a scope rule."""

HIDE = "hide_personal_workspace"


def _me(api) -> dict:
    return api.c.get("/api/users/me").json()


def _put(api, **body):
    return api.c.put(f"/api/users/{_me(api)['id']}", json=body)


def _tenant(api, name: str = "acme") -> dict:
    r = api.c.post("/api/tenants", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()


def test_off_by_default_and_personal_starts_empty(api):
    me = _me(api)
    assert me[HIDE] is False
    assert me["personal_workspace_empty"] is True


def test_hide_with_the_default_in_the_same_put(api):
    t = _tenant(api)
    r = _put(api, hide_personal_workspace=True, default_tenant_id=t["id"])
    assert r.status_code == 200, r.text
    assert r.json()[HIDE] is True
    assert _me(api)[HIDE] is True


def test_hiding_needs_a_default_tenant(api):
    _tenant(api)
    r = _put(api, hide_personal_workspace=True)
    assert r.status_code == 422
    assert _me(api)[HIDE] is False


def test_hiding_needs_an_empty_personal_workspace(api):
    t = _tenant(api)
    api.site("Site A")  # no X-Tenant-ID: personal scope
    me = _me(api)
    assert me["personal_workspace_empty"] is False
    r = _put(api, hide_personal_workspace=True, default_tenant_id=t["id"])
    assert r.status_code == 409
    assert _me(api)[HIDE] is False


def test_the_api_keeps_working_in_personal_scope_and_brings_it_back(api):
    t = _tenant(api)
    assert _put(api, hide_personal_workspace=True, default_tenant_id=t["id"]).status_code == 200
    # Hiding is not an access rule: a personal write still lands.
    site = api.site("Site A")
    assert site["tenant_id"] is None
    me = _me(api)
    assert me[HIDE] is False  # effective: Personal holds a row now
    assert me["personal_workspace_empty"] is False
    # Emptied again, the stored preference applies again.
    assert api.c.delete(f"/api/sites/{site['id']}").status_code == 200
    assert _me(api)[HIDE] is True


def test_default_tenant_deleted_brings_personal_back(api):
    t = _tenant(api)
    assert _put(api, hide_personal_workspace=True, default_tenant_id=t["id"]).status_code == 200
    assert api.c.delete(f"/api/tenants/{t['id']}").status_code == 200
    me = _me(api)
    assert me["default_tenant_id"] is None
    assert me[HIDE] is False
    # Any later PUT still goes through (no 422 on a stored flag).
    assert _put(api, full_name="Alice").status_code == 200


def test_personal_as_the_default_shows_it(api):
    a, b = _tenant(api, "acme"), _tenant(api, "beta")
    assert _put(api, hide_personal_workspace=True, default_tenant_id=a["id"]).status_code == 200
    assert _put(api, default_tenant_id=b["id"]).json()[HIDE] is True
    r = _put(api, default_tenant_id=None)
    assert r.status_code == 200
    assert r.json()[HIDE] is False
    # The preference itself was cleared, not just masked.
    assert _put(api, default_tenant_id=a["id"]).json()[HIDE] is False


def test_null_leaves_the_preference(api):
    t = _tenant(api)
    assert _put(api, hide_personal_workspace=True, default_tenant_id=t["id"]).status_code == 200
    assert _put(api, hide_personal_workspace=None).json()[HIDE] is True
    assert _put(api, hide_personal_workspace=False).json()[HIDE] is False


def test_convert_to_personal_clears_the_preference(api):
    keep, gone = _tenant(api, "acme"), _tenant(api, "beta")
    assert _put(api, hide_personal_workspace=True, default_tenant_id=keep["id"]).status_code == 200
    api.c.post("/api/sites", json={"name": "Site B", "latitude": 1, "longitude": 1},
               headers={"X-Tenant-ID": gone["id"]})
    r = api.c.post(f"/api/tenants/{gone['id']}/convert-to-personal")
    assert r.status_code == 200, r.text
    me = _me(api)
    assert me[HIDE] is False
    # Emptied again, it stays shown: hiding it is the user's own choice.
    site = api.c.get("/api/sites").json()[0]
    assert api.c.delete(f"/api/sites/{site['id']}").status_code == 200
    assert _me(api)[HIDE] is False
