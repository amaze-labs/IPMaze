"""GRAVATAR_ENABLED (#435): off, no avatar URL is built from an email and
the CSP no longer allows gravatar.com."""

import main
import models
from tests.conftest import PASSWORD


def _set_email(client, email):
    me = client.get("/api/users/me").json()
    r = client.put(f"/api/users/{me['id']}", json={"email": email, "current_password": PASSWORD})
    assert r.status_code == 200, r.text


def test_on_by_default_the_avatar_comes_from_gravatar(user_client):
    _set_email(user_client, "alice@example.com")
    url = user_client.get("/api/users/me").json()["gravatar_url"]
    assert url.startswith("https://www.gravatar.com/avatar/")
    csp = user_client.get("/health").headers.get("content-security-policy", "")
    assert "https://www.gravatar.com" in csp


def test_off_no_url_is_built_from_the_email(user_client, monkeypatch):
    _set_email(user_client, "alice@example.com")
    monkeypatch.setattr(models, "GRAVATAR_ENABLED", False)
    assert models.build_gravatar_url("alice@example.com") is None
    assert user_client.get("/api/users/me").json()["gravatar_url"] is None


def test_off_the_csp_drops_gravatar():
    assert "gravatar.com" not in main._img_src(False)
    assert "https://tiles.openfreemap.org" in main._img_src(False)
    assert main._img_src(True).endswith(" https://www.gravatar.com")
