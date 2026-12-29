"""An account may have no personal workspace (#735): it is there unless the
account has none, and always while it holds data."""

from __future__ import annotations

import re
from uuid import UUID

import pytest
from sqlmodel import Session, select

from dependencies import engine
from models import AuditEvent, Tenant, User
from routers._personal import needs_workspace_choice, personal_workspace_exists
from tests.conftest import PASSWORD, delete_account, invite, join, login, register
from tests.test_concurrent_writes import _while_another_writes


def _state(username: str = "alice") -> dict:
    """The column, and what the two rules make of it."""
    with Session(engine) as s:
        user = s.exec(select(User).where(User.username == username)).one()
        return {
            "column": user.personal_workspace,
            "exists": personal_workspace_exists(s, user),
            "choice": needs_workspace_choice(s, user),
        }


def _set(value: bool | None, username: str = "alice") -> None:
    with Session(engine) as s:
        user = s.exec(select(User).where(User.username == username)).one()
        user.personal_workspace = value
        s.add(user)
        s.commit()


def _tenant(api, name: str = "Acme Labs") -> dict:
    r = api.c.post("/api/tenants", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()


# ---- the rule --------------------------------------------------------


@pytest.mark.parametrize("in_a_tenant", [False, True])
@pytest.mark.parametrize(
    ("column", "with_data", "exists"),
    [
        (True, False, True),
        (True, True, True),
        (None, False, True),
        (None, True, True),
        (False, False, False),
        (False, True, True),
    ],
)
def test_personal_exists(api, column, with_data, exists, in_a_tenant):
    if in_a_tenant:
        _tenant(api)
    if with_data:
        api.site("Site A")
    _set(column)
    assert _state()["exists"] is exists


@pytest.mark.parametrize(
    ("column", "with_data", "in_a_tenant", "asked"),
    [
        (None, False, False, True),
        (None, True, False, False),
        (None, False, True, False),
        (True, False, False, False),
        (False, False, False, False),
    ],
)
def test_the_choice_is_for_a_fresh_account_only(api, column, with_data, in_a_tenant, asked):
    if in_a_tenant:
        _tenant(api)
    if with_data:
        api.site("Site A")
    _set(column)
    assert _state()["choice"] is asked


def test_a_new_account_has_not_chosen(api):
    assert _state() == {"column": None, "exists": True, "choice": True}


# ---- what changes it -------------------------------------------------


def _me(client) -> dict:
    return client.get("/api/users/me").json()


def _workspaces(client) -> tuple:
    """What `/api/users/me` says: Personal, the choice, the default tenant."""
    me = _me(client)
    assert me["hide_personal_workspace"] is not me["personal_workspace"]  # deprecated
    return me["personal_workspace"], me["needs_workspace_choice"], me["default_tenant_id"]


def _code(r) -> tuple[int, str]:
    return r.status_code, r.json().get("code")


def _convert(client, name: str = "Acme Labs") -> str:
    r = client.post("/api/personal/convert-to-tenant", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _put(client, **body):
    return client.put(f"/api/users/{_me(client)['id']}", json=body)


def _actions() -> list[str]:
    with Session(engine) as s:
        return [e.action for e in s.exec(select(AuditEvent).order_by(AuditEvent.created_at)) if "personal" in e.action]


@pytest.fixture
def bob(make_client):
    client = make_client()
    register(client, "bob")
    login(client, "bob")
    return client


def test_a_new_account_is_asked(api):
    assert _workspaces(api.c) == (True, True, None)


@pytest.mark.parametrize("with_data", [False, True])
def test_converting_personal_removes_it(api, with_data):
    """Empty, it is the choice page's "tenant"."""
    if with_data:
        api.site("Site A")
    tenant = _convert(api.c)
    assert _workspaces(api.c) == (False, False, tenant)
    sites = api.c.get("/api/sites", headers={"X-Tenant-ID": tenant}).json()
    assert len(sites) == with_data


def test_converting_without_personal(api):
    _convert(api.c)
    assert _code(api.c.post("/api/personal/convert-to-tenant", json={"name": "Again"})) == (
        409, "personal_workspace_missing",
    )
    assert len(api.c.get("/api/tenants").json()) == 1


def test_two_tabs_converting_make_one_tenant(api):
    """The second waits for the first, then finds nothing to convert."""

    def first_tab(s):
        user = s.exec(select(User)).one()
        user.personal_workspace = False
        s.add(user)

    r = _while_another_writes(
        first_tab, lambda: api.c.post("/api/personal/convert-to-tenant", json={"name": "Acme Labs"})
    )
    assert _code(r) == (409, "personal_workspace_missing")
    with Session(engine) as s:
        assert s.exec(select(Tenant)).all() == []


def test_converting_back_brings_personal_back(api):
    tenant = _convert(api.c)
    assert api.c.post(f"/api/tenants/{tenant}/convert-to-personal").status_code == 200
    assert _workspaces(api.c) == (True, False, None)


def test_a_new_tenant_keeps_personal(api):
    _tenant(api)
    assert _workspaces(api.c) == (True, False, None)
    assert _state()["column"] is True
    # It was not the choice: leaving that tenant asks nothing.
    tenant = api.c.get("/api/tenants").json()[0]["id"]
    assert api.c.delete(f"/api/tenants/{tenant}").status_code == 200
    assert _workspaces(api.c) == (True, False, None)


def test_a_new_tenant_leaves_an_absent_personal_absent(api):
    first = _convert(api.c)
    _tenant(api, "Second")
    assert _workspaces(api.c) == (False, False, first)


def test_a_tenant_for_who_has_no_workspace(api):
    assert api.c.post("/api/personal/close").status_code == 200
    tenant = _tenant(api)["id"]
    assert _workspaces(api.c) == (False, False, tenant)


def test_signing_up_from_a_link(user_client, make_client, monkeypatch):
    import mailer

    sent: list[str] = []
    monkeypatch.setattr(mailer, "send", lambda to, subject, text: sent.append(text))
    monkeypatch.setenv("SMTP_HOST", "smtp.test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://ipmaze.example.com")
    tenant = user_client.post("/api/tenants", json={"name": "Acme Labs"}).json()["id"]
    invite(user_client, tenant, "nina@example.com", "manager")
    token = re.search(r"/invite\?token=([\w-]+)", sent[-1]).group(1)
    nina = make_client()
    r = nina.post(
        "/api/invitations/link/register", json={"token": token, "username": "nina", "password": PASSWORD}
    )
    assert r.status_code == 200, r.text
    assert _workspaces(nina) == (False, False, tenant)


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("fresh", (False, "joined")),
        ("skipped", (False, "joined")),
        ("chose-personal", (True, None)),
        ("has-data", (True, None)),
        ("in-another-tenant", (False, "other")),
    ],
)
def test_accepting_an_invitation(api, bob, before, after):
    other = None
    if before == "skipped":
        bob.post("/api/personal/close")
    elif before == "chose-personal":
        bob.post("/api/personal")
    elif before == "has-data":
        bob.post("/api/sites", json={"name": "Site B"})
    elif before == "in-another-tenant":
        other = _convert(bob, "Second")
    tenant = _tenant(api)["id"]
    join(api.c, bob, tenant, "bob", "viewer")
    personal, default = after
    assert _workspaces(bob) == (personal, False, {"joined": tenant, "other": other}.get(default))


@pytest.mark.parametrize("how", ["leaves", "removed", "deleted", "account-deleted"])
def test_losing_the_last_tenant(api, bob, how):
    """Nothing is opened behind them: they have no workspace, and say so."""
    tenant = _tenant(api)["id"]
    join(api.c, bob, tenant, "bob", "viewer")
    if how == "deleted":
        r = api.c.delete(f"/api/tenants/{tenant}")
    elif how == "account-deleted":
        r = delete_account(api.c, [tenant])
    else:
        r = (bob if how == "leaves" else api.c).delete(f"/api/tenants/{tenant}/members/{_me(bob)['id']}")
    assert r.status_code in (200, 204), r.text
    assert _workspaces(bob) == (False, False, None)


def test_leaving_the_default_tenant_with_another_one_left(api, bob):
    first, second = _tenant(api)["id"], _tenant(api, "Second")["id"]
    join(api.c, bob, first, "bob", "viewer")
    join(api.c, bob, second, "bob", "viewer")
    assert bob.delete(f"/api/tenants/{first}/members/{_me(bob)['id']}").status_code == 200
    assert _workspaces(bob) == (False, False, second)


def test_leaving_the_default_tenant_with_personal(api, bob):
    tenant = _tenant(api)["id"]
    bob.post("/api/personal")
    join(api.c, bob, tenant, "bob", "viewer")
    assert _put(bob, default_tenant_id=tenant).status_code == 200
    assert bob.delete(f"/api/tenants/{tenant}/members/{_me(bob)['id']}").status_code == 200
    assert _workspaces(bob) == (True, False, None)


def test_opening_personal(api):
    tenant = _convert(api.c)
    for _ in range(2):
        r = api.c.post("/api/personal")
        assert r.status_code == 200 and r.json()["personal_workspace"] is True, r.text
        assert _workspaces(api.c) == (True, False, tenant)
    assert _actions().count("personal.open") == 1


def test_closing_personal(api):
    _tenant(api)
    second = _tenant(api, "Second")["id"]
    first = min(api.c.get("/api/tenants").json(), key=lambda t: t["created_at"])["id"]
    assert first != second
    for _ in range(2):
        r = api.c.post("/api/personal/close")
        assert r.status_code == 200 and r.json()["personal_workspace"] is False, r.text
        assert _workspaces(api.c) == (False, False, first)
    assert _actions().count("personal.close") == 1


def test_closing_personal_keeps_a_default_already_set(api):
    _tenant(api)
    second = _tenant(api, "Second")["id"]
    assert _put(api.c, default_tenant_id=second).status_code == 200
    assert api.c.post("/api/personal/close").json()["default_tenant_id"] == second


def test_closing_personal_with_data_in_it(api):
    _tenant(api)
    site = api.site("Site A")
    assert _code(api.c.post("/api/personal/close")) == (409, "personal_workspace_not_empty")
    assert _workspaces(api.c) == (True, False, None)
    assert api.c.delete(f"/api/sites/{site['id']}").status_code == 200
    assert api.c.post("/api/personal/close").status_code == 200


def test_skipping_the_choice(api):
    """Closing with no tenant to go to: valid, and it can be undone."""
    assert api.c.post("/api/personal/close").status_code == 200
    assert _workspaces(api.c) == (False, False, None)
    assert api.c.post("/api/personal").status_code == 200
    assert _workspaces(api.c) == (True, False, None)


def test_personal_is_no_default_when_there_is_none(api):
    tenant = _convert(api.c)
    assert _code(_put(api.c, default_tenant_id=None)) == (409, "personal_workspace_missing")
    assert _workspaces(api.c) == (False, False, tenant)
    # In no tenant the default is null already: a save that resends it goes through.
    assert api.c.delete(f"/api/tenants/{tenant}").status_code == 200
    assert _put(api.c, default_tenant_id=None, full_name="Alice").status_code == 200


def test_an_older_tab_changes_nothing_with_the_old_flag(api):
    tenant = _tenant(api)["id"]
    r = _put(api.c, hide_personal_workspace=True, default_tenant_id=tenant)
    assert r.status_code == 200, r.text
    assert _workspaces(api.c) == (True, False, tenant)


def test_a_vault_goes_with_the_personal_workspace(api):
    with Session(engine) as s:
        user = s.exec(select(User)).one()
        user.wifi_vault = {"salt": "x"}
        s.add(user)
        s.commit()
    assert api.c.post("/api/personal/close").status_code == 200
    with Session(engine) as s:
        assert s.exec(select(User)).one().wifi_vault is None


@pytest.mark.parametrize("path", ["/api/personal", "/api/personal/close"])
def test_only_the_person_opens_and_closes(api, make_client, path):
    key = api.c.post("/api/users/me/api-tokens", json={"name": "script", "scope": "read-write"}).json()["token"]
    script = make_client()
    r = script.post(path, headers={"Authorization": f"Bearer {key}"})
    assert _code(r) == (403, "workspace_admin_browser_only")
    assert make_client().post(path).status_code == 401
