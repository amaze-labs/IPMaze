from datetime import datetime, timedelta, timezone

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import dependencies


def test_asymmetric_sessions_reject_legacy_and_rotated_keys(monkeypatch):
    private_key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(dependencies, "_session_signing_key", private_key)
    token = dependencies.create_access_token({"user_id": "user", "sv": 1})
    claims = jwt.decode(token, private_key.public_key(), algorithms=["EdDSA"])
    assert dependencies.decode_access_token(token) == claims
    assert claims["sv"] == 1

    legacy = jwt.encode(claims, dependencies.SECRET_KEY, algorithm="HS256")
    with pytest.raises(jwt.InvalidTokenError):
        dependencies.decode_access_token(legacy)

    wrong_kid = jwt.encode(claims, private_key, algorithm="EdDSA", headers={"kid": "wrong"})
    with pytest.raises(jwt.InvalidTokenError):
        dependencies.decode_access_token(wrong_kid)

    monkeypatch.setattr(dependencies, "_session_signing_key", Ed25519PrivateKey.generate())
    with pytest.raises(jwt.InvalidTokenError):
        dependencies.decode_access_token(token)


def test_legacy_mode_maintains_existing_sessions():
    claims = {"user_id": "user", "exp": datetime.now(timezone.utc) + timedelta(minutes=5)}
    token = jwt.encode(claims, dependencies.SECRET_KEY, algorithm="HS256")
    assert dependencies.decode_access_token(token)["user_id"] == "user"


def test_configured_signer_requires_ed25519_private_key(monkeypatch):
    private_key = Ed25519PrivateKey.generate()
    pem = private_key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    monkeypatch.setenv("SESSION_SIGNING_PRIVATE_KEY", pem.decode())
    assert dependencies._load_session_signing_key().public_key().public_bytes_raw() == (
        private_key.public_key().public_bytes_raw()
    )
    monkeypatch.setenv("SESSION_SIGNING_PRIVATE_KEY", "invalid")
    with pytest.raises(RuntimeError, match="SESSION_SIGNING_PRIVATE_KEY"):
        dependencies._load_session_signing_key()


# ---- #470: an empty value is "not set", and a .env can carry the PEM -----
def test_an_empty_or_blank_key_is_not_set(monkeypatch):
    for value in ("", "   ", "\n"):
        monkeypatch.setenv("SESSION_SIGNING_PRIVATE_KEY", value)
        assert dependencies._load_session_signing_key() is None


def test_a_pem_on_one_line_with_escaped_newlines_loads(monkeypatch):
    """A .env file / docker `env_file` holds one line per variable: the PEM
    is written there with `\\n` for its line breaks."""
    private_key = Ed25519PrivateKey.generate()
    pem = private_key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    monkeypatch.setenv("SESSION_SIGNING_PRIVATE_KEY", pem.strip().replace("\n", "\\n"))
    assert dependencies._load_session_signing_key().public_key().public_bytes_raw() == (
        private_key.public_key().public_bytes_raw()
    )
