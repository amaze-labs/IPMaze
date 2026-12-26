"""`python -m account_recovery` (#665): what whoever runs the installation does
for a user who can't sign in any more."""
import builtins

import pytest
from sqlmodel import Session, select

import account_recovery
import mfa
from dependencies import engine
from models import AuditEvent, UserPasskey
from tests.conftest import login
from tests.test_identity_proof import _authenticator, _change, _codes_left, _give_codes
from tests.test_mfa import _code_for, _enrol, _password_step
from tests.test_mfa_encryption_startup import COLUMNS, _account, _row
from tests.test_passkey_login import _public_url  # noqa: F401

DISABLE, REMOVE = "disable-mfa", "remove-passkeys"


def _run(*argv: str) -> int:
    return account_recovery.main(list(argv))


def _passkeys(username: str = "alice") -> int:
    with Session(engine) as s:
        return len(s.exec(select(UserPasskey).where(UserPasskey.user_id == _row(username)["id"])).all())


def _events() -> list[AuditEvent]:
    with Session(engine) as s:
        return list(s.exec(select(AuditEvent).where(AuditEvent.actor_label == "command line")).all())


def _answer(monkeypatch, answer: str, meanwhile=lambda: None) -> None:
    """What is typed at the question, and what happens while it is open."""
    def ask(prompt: str = "") -> str:
        print(prompt)
        meanwhile()
        return answer
    monkeypatch.setattr(builtins, "input", ask)


# ---------------------------------------------------------------------
# disable-mfa
# ---------------------------------------------------------------------

def test_two_factor_is_turned_off_and_the_password_signs_in(user_client, make_client):
    _enrol(user_client)
    assert _run(DISABLE, "alice", "--yes") == 0
    row = _row("alice")
    assert [row[c] for c in COLUMNS] == [None, False, None, None, None]
    c = make_client()
    assert "mfa_required" not in {k for k, v in _password_step(c).json().items() if v}
    assert c.get("/api/users/me").status_code == 200
    _enrol(c)
    assert _row("alice")["mfa_enabled"] is True


def test_every_session_ends_and_the_api_tokens_keep_working(user_client, make_client):
    _enrol(user_client)
    token = user_client.post("/api/users/me/api-tokens", json={"name": "script", "scope": "read"}).json()["token"]
    # Between the password and the code when the command runs.
    waiting = make_client()
    _password_step(waiting)
    assert _run(DISABLE, "alice", "--yes") == 0
    assert user_client.get("/api/users/me").status_code == 401
    r = waiting.post("/api/login/mfa", json={"code": "123456"})
    assert (r.status_code, r.json()["code"]) == (401, "mfa_challenge_expired")
    r = make_client().get("/api/hosts", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200, r.text


def test_only_that_account_changes(user_client, make_client):
    _enrol(user_client)
    _enrol(_account(make_client, "bob"))
    before = _row("bob")
    assert _run(DISABLE, "alice", "--yes") == 0
    assert _row("bob") == before


def test_the_passkeys_and_their_codes_stay(user_client, capsys):
    _enrol(user_client)
    _authenticator()
    assert _run(DISABLE, "alice", "--yes") == 0
    assert (_passkeys(), _codes_left()) == (1, 10)
    assert "remove-passkeys alice" in capsys.readouterr().out


def test_a_workspace_that_requires_two_factor_stays_closed(user_client, make_client):
    _enrol(user_client)
    t = user_client.post("/api/tenants", json={"name": "Team"}).json()["id"]
    assert user_client.put(f"/api/tenants/{t}/mfa-policy", json={"require_mfa": True}).status_code == 200
    assert _run(DISABLE, "alice", "--yes") == 0
    c = make_client()
    login(c, "alice")
    r = c.get("/api/hosts", headers={"X-Tenant-ID": t})
    assert (r.status_code, r.json()["code"]) == (403, "workspace_mfa_required")
    _enrol(c)
    assert c.get("/api/hosts", headers={"X-Tenant-ID": t}).status_code == 200


# ---------------------------------------------------------------------
# remove-passkeys
# ---------------------------------------------------------------------

def test_the_passkeys_go_with_the_recovery_codes(user_client, make_client):
    _authenticator(name="Laptop")
    _authenticator(name="Phone")
    _give_codes()
    assert _run(REMOVE, "alice", "--yes") == 0
    assert (_passkeys(), _codes_left()) == (0, None)
    assert user_client.get("/api/users/me").status_code == 401
    # The way back in: the password alone proves it again.
    c = make_client()
    login(c, "alice")
    assert len(_enrol(c)[1]) == 10


def test_only_that_accounts_passkeys_go(user_client, make_client):
    _account(make_client, "bob")
    _authenticator("alice")
    _authenticator("bob")
    before = _row("bob")
    assert _run(REMOVE, "alice", "--yes") == 0
    assert (_passkeys("alice"), _passkeys("bob")) == (0, 1)
    assert _row("bob") == before


def test_not_while_two_factor_is_on(user_client, capsys):
    """With the authenticator app the user does it in Settings."""
    _enrol(user_client)
    _authenticator()
    before = _row("alice")
    assert _run(REMOVE, "alice", "--yes") == 1
    assert "disable-mfa alice" in capsys.readouterr().err
    assert (_passkeys(), _row("alice"), _events()) == (1, before, [])


# ---------------------------------------------------------------------
# Both
# ---------------------------------------------------------------------

def _ready(command: str, client) -> list[str]:
    """alice has what the command removes. Returns what it must never print."""
    if command == DISABLE:
        secret, codes = _enrol(client)
        return [secret, *codes, _row("alice")["mfa_recovery_codes"]]
    _authenticator(name="Laptop")
    return [*_give_codes(), _row("alice")["mfa_recovery_codes"]]


def _untouched(command: str) -> bool:
    return _row("alice")["mfa_enabled"] is True if command == DISABLE else _passkeys() == 1


@pytest.mark.parametrize("command, says, action", [
    (DISABLE, "Two-factor:    on, since 20", "auth.mfa.reset_by_operator"),
    (REMOVE, "Laptop, added 20", "auth.passkey.reset_by_operator"),
])
def test_it_shows_the_account_asks_and_leaves_a_record(
    user_client, monkeypatch, capsys, command, says, action
):
    private = _ready(command, user_client)
    _answer(monkeypatch, "y")
    assert _run(command, "alice") == 0
    out = capsys.readouterr().out
    assert "Account:       alice" in out and "Last sign-in:  20" in out and says in out
    assert not _untouched(command)
    [event] = _events()
    assert (event.action, event.category, event.target_type, event.target_id, event.target_label) == (
        action, "security", "user", str(_row("alice")["id"]), "alice",
    )
    assert not [p for p in private if p in out or p in event.model_dump_json()]


@pytest.mark.parametrize("command", [DISABLE, REMOVE])
@pytest.mark.parametrize("answer", ["", "n", "yep"])
def test_anything_but_yes_changes_nothing(user_client, monkeypatch, command, answer):
    _ready(command, user_client)
    before = _row("alice")
    _answer(monkeypatch, answer)
    assert _run(command, "alice") == 1
    assert _untouched(command) and _row("alice") == before and _events() == []


@pytest.mark.parametrize("command", [DISABLE, REMOVE])
def test_without_a_terminal_it_asks_for_yes(user_client, monkeypatch, capsys, command):
    _ready(command, user_client)

    def closed(prompt: str = "") -> str:
        raise EOFError
    monkeypatch.setattr(builtins, "input", closed)
    assert _run(command, "alice") == 1
    assert "--yes" in capsys.readouterr().err
    assert _untouched(command) and _events() == []


@pytest.mark.parametrize("command, account, says", [
    (DISABLE, "nobody", "No account"),
    (REMOVE, "nobody", "No account"),
    (DISABLE, "Alice", "No account"),  # as the sign-in reads it
    (DISABLE, "plain", "is not on"),
    (DISABLE, "pending", "is not on"),
    (REMOVE, "plain", "no passkey"),
    (DISABLE, "sso", "single sign-on"),
    (REMOVE, "sso", "single sign-on"),
])
def test_refused_without_a_change(user_client, make_client, capsys, command, account, says):
    _account(make_client, "plain")
    pending = _account(make_client, "pending")
    pending.post("/api/users/me/mfa/setup", json={"password": "correct horse battery staple"})
    _account(make_client, "sso")
    _change("sso", password_hash=None, oidc_sub="provider-id")
    before = {name: _row(name) for name in ("alice", "plain", "pending", "sso")}
    assert _run(command, account, "--yes") == 1
    err = capsys.readouterr().err
    assert says in err and account in err
    assert {name: _row(name) for name in before} == before
    assert _events() == []


@pytest.mark.parametrize("command, meanwhile, says", [
    (DISABLE, {"mfa_enabled": False, "mfa_secret": None}, "is not on"),
    (REMOVE, {"mfa_enabled": True}, "disable-mfa alice"),
])
def test_the_account_is_looked_at_again_after_the_answer(
    user_client, monkeypatch, capsys, command, meanwhile, says
):
    """The question can stay open for minutes: nothing is held meanwhile."""
    _ready(command, user_client)
    _answer(monkeypatch, "y", lambda: _change("alice", **meanwhile))
    assert _run(command, "alice") == 1
    assert says in capsys.readouterr().err
    assert _events() == []


def test_the_account_deleted_while_it_asks(user_client, monkeypatch, capsys):
    _ready(DISABLE, user_client)

    def delete():
        from sqlalchemy import delete as sql_delete

        from models import User
        with engine.begin() as conn:
            conn.execute(sql_delete(User).where(User.username == "alice"))
    _answer(monkeypatch, "y", delete)
    assert _run(DISABLE, "alice") == 1
    assert "No account" in capsys.readouterr().err


@pytest.mark.parametrize("argv", [[], ["alice"], [DISABLE], [DISABLE, "alice", "--force"], [REMOVE, "a", "b"]])
def test_a_wrong_call_changes_nothing(argv):
    with pytest.raises(SystemExit) as stopped:
        _run(*argv)
    assert stopped.value.code == 2
