"""What a provider sends at sign-in (#560)."""

import asyncio
import dataclasses
import time

import pytest
from joserfc import jwt as jose_jwt
from joserfc.jwk import RSAKey
from sqlmodel import Session

from routers import auth_oidc

ISSUER = "https://idp.example.com"


@pytest.fixture
def oidc(monkeypatch):
    """The router configured for a provider, profile editing off."""
    from dependencies import OIDCConfig

    fields = {f.name: f for f in dataclasses.fields(OIDCConfig)}
    given = {"issuer": ISSUER, "client_id": "ipmaze", "profile_editing_enabled": False}
    blank = {n: () if "uple" in str(f.type) else "" for n, f in fields.items()
             if f.default is dataclasses.MISSING and f.default_factory is dataclasses.MISSING}
    settings = OIDCConfig(**{**blank, **given})
    monkeypatch.setattr(auth_oidc, "auth_config", dataclasses.replace(auth_oidc.auth_config, mode="oidc", oidc=settings))


def _validate(monkeypatch, **claims):
    key = RSAKey.generate_key(2048, {"kid": "k", "alg": "RS256"})
    now = int(time.time())
    token = jose_jwt.encode(
        {"alg": "RS256", "kid": "k"},
        {"iss": ISSUER, "aud": "ipmaze", "sub": "1", "nonce": "n", "iat": now, "exp": now + 300,
         **{k: now + v for k, v in claims.items()}},
        key,
    )

    async def jwks():
        return {"keys": [key.as_dict(private=False)]}

    async def discovery():
        return {"issuer": ISSUER}

    monkeypatch.setattr(auth_oidc, "_get_jwks", jwks)
    monkeypatch.setattr(auth_oidc, "_get_discovery", discovery)
    return asyncio.run(auth_oidc._validate_id_token(token, "n"))


@pytest.mark.parametrize("claims", [{"iat": 30}, {"nbf": 30}, {"exp": -30}])
def test_a_clock_a_little_off_still_signs_in(oidc, monkeypatch, claims):
    assert _validate(monkeypatch, **claims)["sub"] == "1"


@pytest.mark.parametrize("claims", [{"iat": 600}, {"nbf": 600}, {"exp": -600}])
def test_a_clock_far_off_does_not(oidc, monkeypatch, claims):
    with pytest.raises(auth_oidc._OidcError):
        _validate(monkeypatch, **claims)


def _sync(name, claim):
    """Sign `name` in with the username claim `claim`; the name after it."""
    from sqlmodel import select

    from dependencies import engine
    from models import User

    with Session(engine) as s:
        u = s.exec(select(User).where(User.username == name)).one()
        auth_oidc._sync_oidc_profile(s, u, claim, None, None)
        s.add(u)
        s.commit()
        return u.username


def test_a_colliding_username_keeps_its_suffix(oidc, client):
    from tests.conftest import register

    register(client, "frank")
    register(client, "sso")
    first = _sync("sso", "frank")
    assert first.startswith("frank-") and len(first) == len("frank-") + 8
    assert _sync(first, "frank") == first
    # A new claim is a new name, and the plain one comes back once it is free.
    register(client, "grace")
    second = _sync(first, "grace")
    assert second.startswith("grace-")
    assert _sync(second, "heidi") == "heidi"


def test_the_longest_name_keeps_its_suffix_too(oidc, client):
    from tests.conftest import register
    from models import USERNAME_MAX

    long = "a" * USERNAME_MAX
    register(client, long)
    register(client, "sso")
    first = _sync("sso", long)
    assert len(first) == USERNAME_MAX
    assert _sync(first, long) == first
