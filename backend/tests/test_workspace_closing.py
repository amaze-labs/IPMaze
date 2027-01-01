"""A shared workspace all of whose owners are being deleted (#681): its members
can export it from the scheduling on, and once the last owner is suspended
nobody writes to it any more."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

import rate_limit
from models import Site
from tests.conftest import give_email, invite, login, prove_deletion, register
from tests.test_account_deletion import DELETION, _member, _rows, _workspace, mail  # noqa: F401
from tests.test_account_deletion_wait import _delete, _in, _schedule_me, wait  # noqa: F401
from tests.test_account_schedule import LATER, SOON, _schedule, _unschedule
from tests.test_identity_proof import _change, _said
from tests.test_password_reset import smtp as _smtp  # noqa: F401

PAST = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(days=1)
CLOSING = (403, "workspace_closing")
ADMIN_ONLY = (403, "transfer_admin_only")


def _bearer(client, path: str, **body) -> dict[str, str]:
    r = client.post(path, json=body)
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


@pytest.fixture
def team(user_client, make_client):
    """alice, the only owner; mia, a manager; and the ways to call it."""
    team = _workspace(user_client, "team")
    mia = _member(make_client, user_client, team, "mia", "manager")
    scope = {"X-Tenant-ID": team}
    script = _bearer(mia, "/api/users/me/api-tokens", name="script", scope="read-write")
    service = _bearer(user_client, f"/api/tenants/{team}/tokens", name="agent", role="manager")
    callers = {
        "manager": (mia, scope),
        "manager's ipmz_ token": (make_client(), scope | script),
        "ipmzt_ manager": (make_client(), service),
    }
    return team, callers


WHO = ["manager", "manager's ipmz_ token", "ipmzt_ manager"]


@pytest.mark.parametrize("who", WHO)
def test_a_closing_workspace_is_read_only(team, who):
    _, callers = team
    c, headers = callers[who]
    r = c.post("/api/sites", json={"name": "site-a"}, headers=headers)
    assert r.status_code == 201, r.text
    site = f"/api/sites/{r.json()['id']}"
    _schedule("alice", suspended_from=PAST)

    assert c.get("/api/sites", headers=headers).status_code == 200
    assert c.get(site, headers=headers).status_code == 200
    for method, path, body in (
        ("POST", "/api/sites", {"name": "site-b"}),
        ("PUT", site, {"name": "site-b"}),
        ("DELETE", site, None),
        ("POST", "/api/import", {}),
        ("POST", f"{site}/agent/report", {"download_mbps": 900.0, "upload_mbps": 90.0}),
        ("POST", f"{site}/agent/scan", {"subnet": "10.20.0.0/24", "method": "ping", "answers": []}),
    ):
        assert _said(c.request(method, path, json=body, headers=headers)) == CLOSING, (method, path)
    assert [s.name for s in _rows(Site)] == ["site-a"]


def test_an_agent_that_names_no_workspace_is_refused_too(team):
    """The speedtest agent calls with a personal token and no X-Tenant-ID."""
    _, callers = team
    c, headers = callers["manager's ipmz_ token"]
    site = c.post("/api/sites", json={"name": "site-a"}, headers=headers).json()["id"]
    alone = {"Authorization": headers["Authorization"]}
    ip = {"public_ip": "198.51.100.7"}
    assert c.put(f"/api/sites/{site}/public-ip", json=ip, headers=alone).status_code == 204
    _schedule("alice", suspended_from=PAST)
    assert _said(c.put(f"/api/sites/{site}/public-ip", json=ip, headers=alone)) == CLOSING
    assert c.get(f"/api/sites/{site}/speedtests", headers=alone).status_code == 200


def test_personal_is_not_touched(team):
    _, callers = team
    _schedule("alice", suspended_from=PAST)
    assert callers["manager"][0].post("/api/personal").status_code == 200
    assert callers["manager"][0].post("/api/sites", json={"name": "home"}).status_code == 201


def test_it_is_not_before_its_last_owner_is_suspended(user_client, make_client, team):
    tenant, callers = team
    mia, scope = callers["manager"]

    def write(name: str):
        return mia.post("/api/sites", json={"name": name}, headers=scope)

    _schedule("alice", suspended_from=SOON, delete_after=LATER)
    assert write("site-a").status_code == 201
    _unschedule("alice")
    _member(make_client, user_client, tenant, "bob", "owner")
    _schedule("alice", suspended_from=PAST)
    assert write("site-b").status_code == 201
    _schedule("bob", suspended_from=SOON, delete_after=LATER)
    assert write("site-c").status_code == 201
    _schedule("bob", suspended_from=PAST)
    assert _said(write("site-d")) == CLOSING


def test_leaving_it_stays_possible(team):
    tenant, callers = team
    mia, _ = callers["manager"]
    _schedule("alice", suspended_from=PAST)
    me = mia.get("/api/users/me").json()["id"]
    assert mia.delete(f"/api/tenants/{tenant}/members/{me}").status_code == 200
    assert mia.get("/api/tenants").json() == []


def test_a_new_owner_opens_it_again(user_client, make_client, team):
    """Named before the only one is suspended. An admin alone doesn't: an
    invitation sent before still brings one in, and it goes on closing."""
    tenant, callers = team
    mia, scope = callers["manager"]
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    invite(user_client, tenant, "bob", "admin")
    _schedule("alice", suspended_from=PAST)
    pending = bob.get("/api/invitations").json()[0]["id"]
    assert bob.post(f"/api/invitations/{pending}/accept").status_code == 200
    assert _said(mia.post("/api/sites", json={"name": "site-a"}, headers=scope)) == CLOSING
    owner = f"/api/tenants/{tenant}/owners/{bob.get('/api/users/me').json()['id']}"
    assert _said(user_client.put(owner)) == (403, "account_suspended")
    _schedule("alice", suspended_from=SOON, delete_after=LATER)
    assert user_client.put(owner).status_code == 200
    _schedule("alice", suspended_from=PAST)
    assert mia.post("/api/sites", json={"name": "site-a"}, headers=scope).status_code == 201


def test_any_member_can_export_it(user_client, make_client, team):
    tenant, callers = team
    scope = {"X-Tenant-ID": tenant}
    viewer = _member(make_client, user_client, tenant, "vic", "viewer")
    tokens = [callers[who] for who in WHO[1:]]
    script = _bearer(viewer, "/api/users/me/api-tokens", name="script", scope="read")
    tokens.append((make_client(), scope | script))

    def said(c, headers):
        r = c.get("/api/export", headers=headers)
        return 200 if r.status_code == 200 else _said(r)

    assert said(viewer, scope) == ADMIN_ONLY
    for start in (SOON, PAST):  # scheduled, then suspended
        _schedule("alice", suspended_from=start, delete_after=LATER)
        assert said(viewer, scope) == 200
        assert said(callers["manager"][0], scope) == 200
        assert [said(*token) for token in tokens] == [ADMIN_ONLY] * 3
    # Importing stays the admins', whatever is coming.
    _schedule("alice", suspended_from=SOON, delete_after=LATER)
    mia = callers["manager"][0]
    document = mia.get("/api/export", headers=scope).json()
    assert _said(mia.post("/api/import", json=document, headers=scope)) == ADMIN_ONLY


def test_a_cancel_opens_it_again(user_client, team):
    _, callers = team
    mia, scope = callers["manager"]
    _schedule("alice", suspended_from=PAST)
    assert _said(mia.post("/api/sites", json={"name": "site-a"}, headers=scope)) == CLOSING
    assert user_client.delete(DELETION).status_code == 200
    assert mia.post("/api/sites", json={"name": "site-a"}, headers=scope).status_code == 201
    assert _said(mia.get("/api/export", headers=scope)) == ADMIN_ONLY


def test_the_list_carries_the_dates(team):
    tenant, callers = team
    mia, _ = callers["manager"]
    other = _workspace(mia, "other")

    def read() -> dict[str, tuple]:
        listed = {t["id"]: t for t in mia.get("/api/tenants").json()}
        fields = ("read_only_from", "delete_after", "read_only")
        found = {i: tuple(t[f] for f in fields) for i, t in listed.items()}
        for i in listed:
            one = mia.get(f"/api/tenants/{i}").json()
            assert tuple(one[f] for f in fields) == found[i]
        assert found[other] == (None, None, False)
        return found[tenant]

    assert read() == (None, None, False)
    _schedule("alice", suspended_from=SOON, delete_after=LATER)
    start, end, read_only = read()
    assert (datetime.fromisoformat(start), datetime.fromisoformat(end), read_only) == (SOON, LATER, False)
    _schedule("alice", suspended_from=PAST)
    assert read()[2] is True
    # An admin still at work renames it: the answer carries them too.
    _schedule("mia", suspended_from=SOON, delete_after=LATER)
    r = mia.put(f"/api/tenants/{other}", json={"description": "shared"})
    assert datetime.fromisoformat(r.json()["delete_after"]) == LATER


# ---------------------------------------------------------------------
# The email to the members
# ---------------------------------------------------------------------

@pytest.fixture
def people(user_client, make_client):
    """alice deletes; bob's address is confirmed, carl's isn't, dana has none,
    erin comes from an identity provider."""
    team = _workspace(user_client, "team")
    for name in ("bob", "carl", "dana", "erin"):
        _member(make_client, user_client, team, name, "viewer")
    give_email("alice", "alice@example.com")
    give_email("bob", "bob@example.com")
    give_email("carl", "carl@example.com", confirmed=False)
    give_email("erin", "erin@example.com", confirmed=False)
    _change("erin", password_hash=None, oidc_sub="sub-erin")
    return team


def _told(sent) -> list[str]:
    return sorted(m["To"] for m in sent if "code" not in m["Subject"])


def test_the_members_get_one_email(user_client, people, mail, wait):
    # Asked of a mailbox alice doesn't have here: the code is not under test.
    _change("alice", email=None)
    _schedule_me(user_client, [people], active_until=_in(10).isoformat())
    assert _told(mail) == ["bob@example.com", "erin@example.com"]
    text = mail[0].get_content()
    assert '"team"' in text and '"team"' in mail[0]["Subject"]
    # Where this workspace is exported: "Manage workspace" is Personal's.
    assert "Export in the notice" in text and "Manage tenant > Backup" in text
    assert "Settings" not in text
    for day in (_in(10), _in(40)):
        assert f"{day.day} {day:%B %Y}" in text
    assert "alice" not in text
    assert f"ask an owner to hand it over to somebody else before {_in(10).day} {_in(10):%B %Y}" in text


def test_the_email_of_one_that_is_read_only_already(user_client, people, mail, wait):
    """Too late to hand it over: the owner is suspended."""
    _change("alice", email=None)
    _schedule_me(user_client, [people])
    text = mail[0].get_content()
    assert "read-only from now on" in text and "hand it over" not in text
    assert "ask an owner to call off the deletion of their account" in text


def test_an_admin_who_stays_does_not_keep_it(user_client, make_client, people, mail, wait):
    _member(make_client, user_client, people, "fay", "admin")
    give_email("fay", "fay@example.com")
    _change("alice", email=None)
    _schedule_me(user_client, [people])
    assert _told(mail) == ["bob@example.com", "erin@example.com", "fay@example.com"]
    assert "Its other admins don't keep it" in mail[0].get_content()


def test_a_line_break_in_the_name_does_not_stop_the_email(user_client, people, mail, wait):
    _change("alice", email=None)
    r = user_client.put(f"/api/tenants/{people}", json={"name": "te\r\nam"})
    assert r.status_code == 200, r.text
    _schedule_me(user_client, [people], active_until=_in(10).isoformat())
    assert _told(mail) == ["bob@example.com", "erin@example.com"]
    assert '"te am"' in mail[0]["Subject"] and '"te am"' in mail[0].get_content()


def test_without_mail_the_deletion_goes_on(user_client, people, wait):
    _schedule_me(user_client, [people])


def test_a_workspace_that_stays_tells_nobody(user_client, make_client, people, mail, wait):
    _member(make_client, user_client, people, "fay", "owner")
    _change("alice", email=None)
    _schedule_me(user_client)
    assert _told(mail) == []


def test_over_the_mail_limit_the_deletion_goes_on(user_client, people, mail, wait, monkeypatch):
    _change("alice", email=None)
    monkeypatch.setattr(rate_limit, "mail_allowed", lambda purpose, *a, **k: purpose != "closing")
    _schedule_me(user_client, [people])
    assert _told(mail) == []


def test_an_owner_going_at_once_leaves_it_to_one_already_going(user_client, make_client, people, mail):
    """No wait: alice goes now, and the workspace with the owner who chose a
    later day. It is closing from this moment on, so it is said now."""
    _member(make_client, user_client, people, "fay", "owner")
    _schedule("fay", suspended_from=SOON, delete_after=LATER)
    _change("alice", email=None)
    prove_deletion(user_client)
    assert _delete(user_client, [people]).status_code == 200
    assert _told(mail) == ["bob@example.com", "erin@example.com"]
