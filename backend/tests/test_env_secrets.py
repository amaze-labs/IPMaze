"""Secrets from a file named by `<NAME>_FILE` (#696)."""

import base64
import os
import pathlib
import secrets
import subprocess
import sys

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import env_secrets
import mailer
from env_secrets import SECRET_VARIABLES, env_secret

BACKEND = pathlib.Path(env_secrets.__file__).parent


@pytest.fixture
def secret_file(tmp_path, monkeypatch):
    """Writes a file and points SMTP_PASSWORD_FILE at it."""
    monkeypatch.delenv("SMTP_PASSWORD", raising=False)

    def write(content: bytes) -> pathlib.Path:
        path = tmp_path / "smtp_password"
        path.write_bytes(content)
        monkeypatch.setenv("SMTP_PASSWORD_FILE", str(path))
        return path

    return write


def _start(tmp_path, code="import main", **env):
    return subprocess.run(
        [sys.executable, "-c", code], cwd=BACKEND,
        env={**os.environ, "DATABASE_FILE": str(tmp_path / "x.db"), **env},
        capture_output=True, text=True, timeout=60,
    )


def test_the_variable_works_as_before(monkeypatch):
    monkeypatch.setenv("SMTP_PASSWORD", " kept as it is ")
    assert env_secret("SMTP_PASSWORD") == " kept as it is "
    monkeypatch.delenv("SMTP_PASSWORD_FILE")
    assert env_secret("SMTP_PASSWORD") == " kept as it is "
    monkeypatch.delenv("SMTP_PASSWORD")
    assert env_secret("SMTP_PASSWORD") == ""


@pytest.mark.parametrize("content", [b" pass word ", b" pass word \n", b" pass word \r\n"])
def test_only_the_line_break_at_the_end_is_dropped(secret_file, content):
    secret_file(content)
    assert env_secret("SMTP_PASSWORD") == " pass word "


def test_a_blank_variable_is_not_set(secret_file, monkeypatch):
    secret_file(b"from-file")
    monkeypatch.setenv("SMTP_PASSWORD", " ")
    assert env_secret("SMTP_PASSWORD") == "from-file"


def test_both_are_refused(secret_file, monkeypatch):
    secret_file(b"from-file")
    monkeypatch.setenv("SMTP_PASSWORD", "from-env")
    with pytest.raises(RuntimeError, match="SMTP_PASSWORD and SMTP_PASSWORD_FILE are both set") as e:
        env_secret("SMTP_PASSWORD")
    assert "from-" not in str(e.value)


@pytest.mark.parametrize("content,message", [
    (b"", "is empty"), (b" \n", "is empty"), (b"hunter2\xff", "is not UTF-8 text"),
])
def test_a_file_that_holds_no_secret_is_refused(secret_file, content, message):
    secret_file(content)
    with pytest.raises(RuntimeError, match=f"SMTP_PASSWORD_FILE {message}") as e:
        env_secret("SMTP_PASSWORD")
    assert "hunter2" not in str(e.value)


def test_a_secret_put_in_place_of_the_path_is_not_shown(tmp_path):
    run = _start(tmp_path, SMTP_PASSWORD_FILE="hunter2-not-a-path")
    assert run.returncode != 0
    last = run.stderr.strip().splitlines()[-1]
    assert last.startswith("RuntimeError: The file named by SMTP_PASSWORD_FILE can't be read")
    assert "hunter2" not in run.stderr + run.stdout


def test_other_variables_have_no_file():
    with pytest.raises(KeyError):
        env_secret("DATABASE")


def test_an_email_still_never_raises(secret_file):
    secret_file(b"from-file").unlink()
    mailer.send("someone@example.com", "Subject", "Text")


def test_every_secret_is_read_from_its_file(tmp_path):
    pem = Ed25519PrivateKey.generate().private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
    ).decode()
    values = {
        "SECRET_KEY": secrets.token_hex(32),
        "SESSION_SIGNING_PRIVATE_KEY": pem,
        "MFA_ENCRYPTION_KEYS": base64.b64encode(secrets.token_bytes(32)).decode(),
        "DATABASE_URL": f"sqlite:///{tmp_path / 'named-by-url.db'}",
        "SMTP_USERNAME": "mail-user",
        "SMTP_PASSWORD": "mail-password",
        "OIDC_CLIENT_SECRET": "oidc-secret",
    }
    assert set(values) == set(SECRET_VARIABLES)
    env = {
        "AUTH_MODE": "oidc", "OIDC_ISSUER": "https://idp.example.com", "OIDC_CLIENT_ID": "ipmaze",
        "OIDC_REDIRECT_URI": "https://ipmaze.example.com/api/auth/oidc/callback",
    }
    for name, value in values.items():
        path = tmp_path / name
        path.write_text(value + "\n")
        env |= {name: "", f"{name}_FILE": str(path)}
    run = _start(tmp_path, code=(
        "import dependencies as d, mailer, mfa\n"
        "print(d.SECRET_KEY, d.database_url, d.auth_config.oidc.client_secret,\n"
        "      mailer.settings()['username'], mailer.settings()['password'],\n"
        "      d._session_signing_key is not None, mfa.KEY_RING.size, sep='\\n')"
    ), **env)
    assert run.returncode == 0, run.stderr
    assert run.stdout.splitlines() == [
        values["SECRET_KEY"], values["DATABASE_URL"], "oidc-secret", "mail-user", "mail-password", "True", "1",
    ]
