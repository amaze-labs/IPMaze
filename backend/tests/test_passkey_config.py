"""Where passkeys are available, which algorithms are offered, and the two
tables (#663). Also checks the software authenticator the other passkey tests
use, against the library the app uses."""

import dataclasses
import os
import pathlib
import subprocess
import sys
from datetime import datetime, timezone
from uuid import UUID

import pytest
from sqlmodel import Session, select
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import options_to_json_dict
from webauthn.helpers.exceptions import InvalidAuthenticationResponse, InvalidRegistrationResponse

import passkeys
from dependencies import engine
from models import UserPasskey
from routers import users as users_router
from tests._soft_authenticator import SoftAuthenticator
from tests.conftest import PASSWORD, login, register
from tests.test_identity_proof import _give_codes

URL = "https://ipam.example.com"
RP_ID = "ipam.example.com"


@pytest.fixture(autouse=True)
def _public_url(monkeypatch):
    monkeypatch.setenv("PUBLIC_BASE_URL", URL)
    monkeypatch.delenv("PASSKEY_DISABLED_ALGORITHMS", raising=False)


def _enabled(client, **kw) -> bool:
    return client.get("/api/auth/config", **kw).json()["passkeys_enabled"]


@pytest.mark.parametrize("url,rp", [
    ("https://ipam.example.com", "ipam.example.com"),
    ("https://ipam.example.com:8443/", "ipam.example.com"),
    ("http://localhost:5173", "localhost"),
    ("http://ipam.example.com", None),
    ("https://10.20.0.5", None),
    ("https://10.5", None),  # a browser reads it as 10.0.0.5
    ("https://[fd00::5]", None),
    ("https://ipam.example.com:port", None),
    ("https://user:pass@ipam.example.com", None),
    ("", None),
])
def test_where_passkeys_are_available(client, monkeypatch, url, rp):
    monkeypatch.setenv("PUBLIC_BASE_URL", url)
    found = passkeys.relying_party()
    assert (found and found.rp_id) == rp
    assert _enabled(client) is (rp is not None)


@pytest.mark.parametrize("url,origin", [
    ("https://ipam.example.com:8443/", "https://ipam.example.com:8443"),
    ("http://localhost:5173", "http://localhost:5173"),
    ("https://IPAM.example.com:443", "https://ipam.example.com"),
    ("http://localhost:80", "http://localhost"),
    ("https://ipam.example.com/app", "https://ipam.example.com"),
    ("https://bücher.example.com", "https://xn--bcher-kva.example.com"),
])
def test_the_origin_is_written_as_a_browser_does(monkeypatch, url, origin):
    monkeypatch.setenv("PUBLIC_BASE_URL", url)
    assert passkeys.relying_party().origin == origin


def test_the_host_header_changes_nothing(client, monkeypatch):
    before = passkeys.relying_party()
    assert _enabled(client, headers={"Host": "evil.example"}) is True
    assert passkeys.relying_party() == before == passkeys.RelyingParty(RP_ID, URL)
    monkeypatch.setenv("PUBLIC_BASE_URL", "")
    assert _enabled(client, headers={"Host": "localhost"}) is False


def test_the_offered_order():
    assert passkeys.allowed_algorithms() == [-49, -50, -48, -35, -257, -7]


@pytest.mark.parametrize("value,left", [
    ("ES256, rs256", [-49, -50, -48, -35]),
    ("ml-dsa-65,,ML_DSA_44,", [-50, -35, -257, -7]),
    (" ", [-49, -50, -48, -35, -257, -7]),
])
def test_disabled_algorithms_leave_the_list(monkeypatch, value, left):
    monkeypatch.setenv("PASSKEY_DISABLED_ALGORITHMS", value)
    assert passkeys.allowed_algorithms() == left


def test_an_unknown_algorithm_stops_the_start(tmp_path):
    run = subprocess.run(
        [sys.executable, "-c", "import main"],
        cwd=pathlib.Path(passkeys.__file__).parent,
        env={
            **os.environ, "DATABASE_FILE": str(tmp_path / "x.db"),
            "PASSKEY_DISABLED_ALGORITHMS": "ES256, ES265",
        },
        capture_output=True, text=True, timeout=60,
    )
    assert run.returncode != 0
    last = run.stderr.strip().splitlines()[-1]
    assert last.startswith("RuntimeError: PASSKEY_DISABLED_ALGORITHMS") and "ES265" in last


def test_all_disabled_means_not_available(client, monkeypatch):
    monkeypatch.setenv(
        "PASSKEY_DISABLED_ALGORITHMS", "ML-DSA-65,ML-DSA-87,ML-DSA-44,ES384,RS256,ES256"
    )
    assert passkeys.relying_party() is None
    assert _enabled(client) is False


def test_oidc_mode_has_no_passkeys(client, monkeypatch):
    settings = type("S", (), {"button_label": "SSO", "profile_editing_enabled": True})()
    oidc = dataclasses.replace(passkeys.auth_config, mode="oidc", oidc=settings)
    monkeypatch.setattr(passkeys, "auth_config", oidc)
    monkeypatch.setattr(users_router, "auth_config", oidc)
    assert passkeys.relying_party() is None
    assert _enabled(client) is False


def test_deleting_the_account_deletes_its_passkeys(make_client):
    for name in ("alice", "bob"):
        c = make_client()
        register(c, name)
        login(c, name)
        user_id = UUID(c.get("/api/users/me").json()["id"])
        with Session(engine) as s:
            s.add(UserPasskey(
                user_id=user_id, name="Laptop", credential_id=name.encode(),
                public_key=bytes(2592), algorithm=-50, rp_id=RP_ID,
                # The counter is 32 bits without a sign.
                sign_count=2**32 - 1, backup_eligible=True, backed_up=False,
            ))
            s.commit()
    # The key above can't answer: a recovery code confirms in its place.
    code = _give_codes("bob")[0]
    for step in ({"password": PASSWORD}, {"code": code}):
        r = c.post("/api/users/me/deletion/proof", json=step)
        assert r.status_code == 200, r.text
    r = c.request("DELETE", "/api/users/me", json={"workspace_ids": []})
    assert r.status_code == 200, r.text
    with Session(engine) as s:
        left = s.exec(select(UserPasskey)).one()
    assert (left.credential_id, left.public_key) == (b"alice", bytes(2592))
    assert left.sign_count == 2**32 - 1
    assert left.last_used_at is None and left.transports is None
    assert left.created_at.tzinfo is timezone.utc and left.created_at <= datetime.now(timezone.utc)


def _register(authenticator: SoftAuthenticator, **kw):
    options = generate_registration_options(
        rp_id=RP_ID, rp_name="IPMaze", user_name="alice", user_id=b"0123456789abcdef",
        supported_pub_key_algs=passkeys.allowed_algorithms(),
    )
    return verify_registration_response(
        credential=authenticator.create(options_to_json_dict(options), **kw),
        expected_challenge=options.challenge, expected_rp_id=RP_ID, expected_origin=URL,
        require_user_verification=True,
        supported_pub_key_algs=passkeys.allowed_algorithms(),
    )


def _sign_in(authenticator: SoftAuthenticator, public_key: bytes, challenge=None, **kw):
    options = generate_authentication_options(rp_id=RP_ID)
    return verify_authentication_response(
        credential=authenticator.get(options_to_json_dict(options), **kw),
        expected_challenge=challenge or options.challenge,
        expected_rp_id=RP_ID, expected_origin=URL, credential_public_key=public_key,
        credential_current_sign_count=0, require_user_verification=True,
    )


@pytest.mark.parametrize("alg", [-49, -50, -48, -35, -257, -7])
def test_the_library_verifies_what_the_authenticator_signs(alg):
    authenticator = SoftAuthenticator(alg, rp_id=RP_ID, origin=URL)
    made = _register(authenticator)
    assert made.credential_id == authenticator.credential_id
    assert made.user_verified and made.credential_backed_up
    used = _sign_in(authenticator, made.credential_public_key, sign_count=7)
    assert used.credential_id == authenticator.credential_id
    assert used.user_verified and used.new_sign_count == 7
    # Another passkey's key: the signature is really checked.
    other = _register(SoftAuthenticator(alg, rp_id=RP_ID, origin=URL))
    with pytest.raises(InvalidAuthenticationResponse, match="signature"):
        _sign_in(authenticator, other.credential_public_key)


def test_the_authenticator_can_answer_wrongly():
    good = SoftAuthenticator(-7, rp_id=RP_ID, origin=URL)
    key = _register(good).credential_public_key
    with pytest.raises(InvalidRegistrationResponse, match="verification"):
        _register(good, uv=False)
    with pytest.raises(InvalidAuthenticationResponse, match="verification"):
        _sign_in(good, key, uv=False)
    with pytest.raises(InvalidAuthenticationResponse, match="challenge"):
        _sign_in(good, key, challenge=b"another")
    good.origin = "https://evil.example"
    with pytest.raises(InvalidAuthenticationResponse, match="origin"):
        _sign_in(good, key)
    good.origin, good.rp_id = URL, "evil.example"
    with pytest.raises(InvalidAuthenticationResponse, match="RP ID"):
        _sign_in(good, key)
