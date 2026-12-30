"""End-to-end encrypted Wi-Fi passwords (#351).

The server never sees the passphrase: it stores the vault (Argon2id params,
salt, verifier) and envelopes, enforces all-or-nothing per scope, and swaps
a scope's passwords in one transaction only when nothing moved meanwhile."""

from __future__ import annotations

import pytest

from conftest import join, login, register


def env(tag: str) -> str:
    """A well-formed envelope; the server only checks its shape."""
    return f"ipmzv1:{(tag * 16)[:16]}:{(tag * 40)[:40]}"


VAULT = {
    "kdf": "argon2id",
    "memory_kib": 65536,
    "iterations": 3,
    "parallelism": 1,
    "salt": "c2FsdHNhbHRzYWx0c2FsdA",
    "verifier": env("v"),
}


def wifi(c, ssid: str, password: str | None = None, **kw) -> dict:
    body = {"ssid": ssid, **kw}
    if password is not None:
        body.update(password=password, security="WPA2")
    r = c.post("/api/wifis", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def enable(c, swaps: list[dict], vault: dict = VAULT, **kw):
    return c.put("/api/wifi-vault", json={"vault": vault, "passwords": swaps}, **kw)


def test_off_by_default_and_plain_passwords_work(user_client):
    assert user_client.get("/api/wifi-vault").json() == {"enabled": False, "vault": None}
    w = wifi(user_client, "home", "correct-horse")
    assert w["password"] == "correct-horse"
    # An envelope in a plain scope is refused: it would be unreadable.
    r = user_client.post("/api/wifis", json={"ssid": "x", "password": env("a"), "security": "WPA2"})
    assert r.status_code == 422 and r.json()["code"] == "wifi_password_must_be_plain"


def test_enable_swaps_every_password_and_then_only_envelopes_go_in(user_client):
    a = wifi(user_client, "a", "pw-a")
    b = wifi(user_client, "b", "pw-b")
    wifi(user_client, "open")  # no password: not part of the swap
    r = enable(user_client, [
        {"wifi_id": a["id"], "old": "pw-a", "new": env("a")},
        {"wifi_id": b["id"], "old": "pw-b", "new": env("b")},
    ])
    assert r.status_code == 200, r.text
    assert r.json()["enabled"] is True
    assert user_client.get("/api/wifi-vault").json()["vault"]["salt"] == VAULT["salt"]
    stored = {w["ssid"]: w["password"] for w in user_client.get("/api/wifis").json()}
    assert stored == {"a": env("a"), "b": env("b"), "open": None}

    r = user_client.post("/api/wifis", json={"ssid": "c", "password": "plain", "security": "WPA2"})
    assert r.status_code == 422 and r.json()["code"] == "wifi_password_must_be_encrypted"
    r = user_client.put(f"/api/wifis/{a['id']}", json={"password": "plain"})
    assert r.status_code == 422 and r.json()["code"] == "wifi_password_must_be_encrypted"
    # Editing other fields leaves the envelope alone; a new envelope goes in.
    assert user_client.put(f"/api/wifis/{a['id']}", json={"description": "x"}).json()["password"] == env("a")
    assert wifi(user_client, "c", env("c"))["password"] == env("c")


def test_a_swap_that_misses_a_wifi_or_a_concurrent_edit_is_409(user_client):
    a = wifi(user_client, "a", "pw-a")
    b = wifi(user_client, "b", "pw-b")
    # Missing b.
    r = enable(user_client, [{"wifi_id": a["id"], "old": "pw-a", "new": env("a")}])
    assert r.status_code == 409 and r.json()["code"] == "wifi_vault_stale"
    # b changed after the browser read it.
    r = enable(user_client, [
        {"wifi_id": a["id"], "old": "pw-a", "new": env("a")},
        {"wifi_id": b["id"], "old": "stale", "new": env("b")},
    ])
    assert r.status_code == 409
    # Nothing moved: still plain, still no vault.
    assert {w["password"] for w in user_client.get("/api/wifis").json()} == {"pw-a", "pw-b"}
    assert user_client.get("/api/wifi-vault").json()["enabled"] is False
    # A plaintext `new` is refused when switching on.
    r = enable(user_client, [
        {"wifi_id": a["id"], "old": "pw-a", "new": env("a")},
        {"wifi_id": b["id"], "old": "pw-b", "new": "oops"},
    ])
    assert r.status_code == 422 and r.json()["code"] == "wifi_password_must_be_encrypted"


def test_change_passphrase_disable_and_reset(user_client):
    a = wifi(user_client, "a", "pw-a")
    enable(user_client, [{"wifi_id": a["id"], "old": "pw-a", "new": env("a")}])
    # Change: old envelope -> new envelope, new vault.
    r = enable(
        user_client,
        [{"wifi_id": a["id"], "old": env("a"), "new": env("z")}],
        vault={**VAULT, "salt": "bmV3c2FsdG5ld3NhbHRuZXc", "verifier": env("w")},
    )
    assert r.status_code == 200
    assert user_client.get(f"/api/wifis/{a['id']}").json()["password"] == env("z")
    # Disable: back to plain text.
    r = user_client.post("/api/wifi-vault/disable", json={"passwords": [
        {"wifi_id": a["id"], "old": env("z"), "new": "pw-a"},
    ]})
    assert r.status_code == 200 and r.json()["enabled"] is False
    assert user_client.get(f"/api/wifis/{a['id']}").json()["password"] == "pw-a"
    assert user_client.post("/api/wifi-vault/disable", json={"passwords": []}).status_code == 409
    # Reset (lost passphrase): the passwords go, the Wi-Fi keeps the rest.
    enable(user_client, [{"wifi_id": a["id"], "old": "pw-a", "new": env("a")}])
    r = user_client.post("/api/wifi-vault/reset")
    assert r.status_code == 200
    row = user_client.get(f"/api/wifis/{a['id']}").json()
    assert (row["ssid"], row["password"], row["security"]) == ("a", None, "WPA2")
    assert user_client.post("/api/wifi-vault/reset").status_code == 409


def test_vault_shape_is_validated(user_client):
    for bad in (
        {**VAULT, "kdf": "pbkdf2"},
        {**VAULT, "memory_kib": 1024},
        {**VAULT, "verifier": "plain"},
        {**VAULT, "salt": "short"},
    ):
        assert enable(user_client, [], vault=bad).status_code == 422, bad
    r = user_client.post("/api/wifis", json={"ssid": "x", "password": "ipmzv1:nope", "security": "WPA2"})
    # Validator errors are pydantic 422s: the code is the entry's `type`.
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "wifi_secret_invalid"
    r = user_client.post("/api/wifis", json={"ssid": "x", "password": "p" * 129, "security": "WPA2"})
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "wifi_password_too_long"


@pytest.fixture
def workspace(user_client, make_client):
    t = user_client.post("/api/tenants", json={"name": "acme"}).json()["id"]
    roles = {}
    for name, role in (("bob", "manager"), ("carol", "viewer")):
        c = make_client()
        register(c, name)
        login(c, name)
        join(user_client, c, t, name, role)
        c.headers["X-Tenant-ID"] = t
        roles[role] = c
    user_client.headers["X-Tenant-ID"] = t
    return t, roles


def test_only_the_admin_from_a_browser_manages_the_vault(workspace, user_client, make_client):
    t, roles = workspace
    for c in roles.values():
        assert enable(c, []).status_code == 403
        assert c.post("/api/wifi-vault/reset").status_code == 403
        # Everyone reads it: it is useless without the passphrase.
        assert c.get("/api/wifi-vault").status_code == 200
    tok = user_client.post("/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"}).json()["token"]
    scripted = make_client()
    scripted.headers.update({"Authorization": f"Bearer {tok}", "X-Tenant-ID": t})
    assert enable(scripted, []).status_code == 403
    svc = user_client.post(f"/api/tenants/{t}/tokens", json={"name": "svc", "role": "manager"}).json()["token"]
    robot = make_client()
    robot.headers["Authorization"] = f"Bearer {svc}"
    assert enable(robot, []).status_code in (401, 403)

    assert enable(user_client, []).status_code == 200
    # The manager adds an encrypted Wi-Fi; a token can't slip plain text in.
    assert wifi(roles["manager"], "guest", env("g"))["password"] == env("g")
    r = scripted.post("/api/wifis", json={"ssid": "x", "password": "plain", "security": "WPA2"})
    assert r.status_code == 422
    # The personal scope is untouched by the workspace's vault.
    personal = make_client()
    login(personal, "alice")
    assert personal.get("/api/wifi-vault").json()["enabled"] is False


def test_the_vault_survives_the_admin_and_follows_conversion(workspace, user_client, make_client):
    t, roles = workspace
    enable(user_client, [])
    # Convert back to personal: the vault moves with the Wi-Fis.
    del user_client.headers["X-Tenant-ID"]
    assert user_client.post(f"/api/tenants/{t}/convert-to-personal").status_code == 200
    assert user_client.get("/api/wifi-vault").json()["vault"]["salt"] == VAULT["salt"]
    # And into a new workspace again.
    t2 = user_client.post("/api/personal/convert-to-tenant", json={"name": "again"}).json()["id"]
    assert user_client.post("/api/personal").status_code == 200
    assert user_client.get("/api/wifi-vault").json()["enabled"] is False
    assert user_client.get("/api/wifi-vault", headers={"X-Tenant-ID": t2}).json()["enabled"] is True
    # Deleting Personal drops a personal vault.
    user_client.headers.pop("X-Tenant-ID", None)
    enable(user_client, [])
    assert user_client.delete("/api/personal").status_code == 200
    assert user_client.get("/api/wifi-vault").json()["enabled"] is False


def test_export_import_round_trip_keeps_the_vault(user_client):
    a = wifi(user_client, "a", "pw-a")
    enable(user_client, [{"wifi_id": a["id"], "old": "pw-a", "new": env("a")}])
    doc = user_client.get("/api/export").json()
    assert doc["wifi_vault"]["verifier"] == VAULT["verifier"]
    assert doc["wifis"][0]["password"] == env("a")

    user_client.post("/api/wifi-vault/reset")
    assert user_client.post("/api/import", json=doc).status_code == 200
    assert user_client.get("/api/wifi-vault").json()["vault"]["salt"] == VAULT["salt"]
    assert user_client.get("/api/wifis").json()[0]["password"] == env("a")

    # All or nothing in the document too.
    mixed = {**doc, "wifis": [{**doc["wifis"][0], "password": "plain"}]}
    r = user_client.post("/api/import", json=mixed)
    assert r.status_code == 422 and r.json()["code"] == "import_wifi_password_not_encrypted"
    orphan = {**doc, "wifi_vault": None}
    r = user_client.post("/api/import", json=orphan)
    assert r.status_code == 422 and r.json()["code"] == "import_wifi_password_needs_vault"
    # A plain document restores a plain scope.
    plain = {**doc, "wifi_vault": None, "wifis": [{**doc["wifis"][0], "password": "pw-a"}]}
    assert user_client.post("/api/import", json=plain).status_code == 200
    assert user_client.get("/api/wifi-vault").json()["enabled"] is False


@pytest.fixture
def token_client(user_client, make_client):
    """A script: another client, signed in only with alice's read-write token."""
    r = user_client.post("/api/users/me/api-tokens", json={"name": "ci", "scope": "read-write"})
    c = make_client()
    c.headers["Authorization"] = f"Bearer {r.json()['token']}"
    return c


OTHER_VAULT = {**VAULT, "salt": "bmV3c2FsdG5ld3NhbHRuZXc", "verifier": env("w")}


def _refused(r) -> bool:
    return r.status_code == 403 and r.json()["code"] == "workspace_admin_browser_only"


@pytest.mark.parametrize("scope", ["personal", "workspace"])
def test_a_token_import_cannot_switch_the_vault_on(scope, request, user_client, token_client):
    if scope == "workspace":
        tenant_id, _ = request.getfixturevalue("workspace")
        token_client.headers["X-Tenant-ID"] = tenant_id
    wifi(user_client, "a", "pw-a")
    doc = token_client.get("/api/export").json()
    doc["wifi_vault"] = VAULT
    doc["wifis"][0]["password"] = env("a")
    for replace in ("true", "false"):
        assert _refused(token_client.post(f"/api/import?replace={replace}", json=doc))
    assert user_client.get("/api/wifi-vault").json() == {"enabled": False, "vault": None}
    assert user_client.get("/api/wifis").json()[0]["password"] == "pw-a"
    # The same document from the browser goes in.
    assert user_client.post("/api/import", json=doc).status_code == 200
    assert user_client.get("/api/wifi-vault").json()["vault"] == VAULT


def test_a_token_import_cannot_change_the_vault_or_switch_it_off(user_client, token_client):
    wifi(user_client, "a")
    assert enable(user_client, []).status_code == 200
    doc = token_client.get("/api/export").json()
    without = {k: v for k, v in doc.items() if k != "wifi_vault"}
    changes = [{**doc, "wifi_vault": {**VAULT, k: OTHER_VAULT[k]}} for k in ("salt", "verifier")]
    changes += [{**doc, "wifi_vault": {**VAULT, k: VAULT[k] + 1}}
                for k in ("memory_kib", "iterations", "parallelism")]
    for changed in (*changes, {**doc, "wifi_vault": None}, without):
        assert _refused(token_client.post("/api/import", json=changed)), changed.get("wifi_vault")
    assert user_client.get("/api/wifi-vault").json()["vault"] == VAULT
    assert [w["ssid"] for w in user_client.get("/api/wifis").json()] == ["a"]


def test_a_token_import_that_keeps_the_vault_still_works(user_client, token_client):
    # No vault on either side.
    wifi(user_client, "a", "pw-a")
    plain = token_client.get("/api/export").json()
    assert token_client.post("/api/import", json=plain).status_code == 200
    # The same vault on both.
    a = user_client.get("/api/wifis").json()[0]
    enable(user_client, [{"wifi_id": a["id"], "old": "pw-a", "new": env("a")}])
    doc = token_client.get("/api/export").json()
    user_client.delete(f"/api/wifis/{a['id']}")
    assert token_client.post("/api/import", json=doc).status_code == 200
    assert user_client.get("/api/wifi-vault").json()["vault"] == VAULT
    assert user_client.get("/api/wifis").json()[0]["password"] == env("a")


def test_an_invalid_document_is_a_422_before_the_vault_is_looked_at(user_client, token_client):
    wifi(user_client, "a", "pw-a")
    doc = token_client.get("/api/export").json()
    # A vault, but a plain password under it.
    r = token_client.post("/api/import", json={**doc, "wifi_vault": VAULT})
    assert r.status_code == 422 and r.json()["code"] == "import_wifi_password_not_encrypted"
    # A reference to nothing, checked later than the passwords.
    doc["wifis"][0]["password"] = env("a")
    broken = {**doc, "wifi_vault": VAULT, "hosts": [{"ref": "h_0", "hostname": "h", "label_refs": ["l_9"]}]}
    r = token_client.post("/api/import", json=broken)
    assert r.status_code == 422 and r.json()["code"] == "import_label_ref_not_found"


def test_a_service_token_still_cannot_import(workspace, user_client, make_client):
    t, _ = workspace
    doc = user_client.get("/api/export").json()
    svc = user_client.post(f"/api/tenants/{t}/tokens", json={"name": "svc", "role": "manager"}).json()["token"]
    robot = make_client()
    robot.headers["Authorization"] = f"Bearer {svc}"
    r = robot.post("/api/import", json={**doc, "wifi_vault": VAULT})
    assert r.status_code == 403 and r.json()["code"] == "transfer_admin_only"


def test_csp_lets_the_argon2_wasm_run(client):
    csp = client.get("/health").headers["Content-Security-Policy"]
    assert "'wasm-unsafe-eval'" in csp and "'unsafe-eval'" not in csp.replace("'wasm-unsafe-eval'", "")
    # Breach check off in the test env: HIBP is not reachable from the page.
    assert "pwnedpasswords" not in csp
