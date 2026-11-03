"""`OIDC_ALLOWED_EMAILS` refuses an email the provider marks unverified
(#307): with a provider that lets a user type any address, the `email` claim
alone is something anyone can claim. A provider that never sends
`email_verified` (Microsoft Entra ID by default) keeps working."""

import pytest

from routers.auth_oidc import _allowlist_verdict

ALLOWED = ("alice@example.com",)


def test_no_allowlist_lets_everyone_in():
    assert _allowlist_verdict({}, None, ()) is None


@pytest.mark.parametrize("verified", [True, "true", "True"])
def test_a_verified_listed_email_is_let_in(verified):
    claims = {"email": "Alice@Example.com", "email_verified": verified}
    assert _allowlist_verdict(claims, "alice@example.com", ALLOWED) is None


@pytest.mark.parametrize("claims", [{}, {"email_verified": None}])
def test_a_provider_without_the_flag_is_trusted(claims):
    assert _allowlist_verdict(claims, "alice@example.com", ALLOWED) is None


@pytest.mark.parametrize("verified", [False, "false", "False"])
def test_an_unverified_listed_email_is_refused(verified):
    claims = {"email_verified": verified}
    assert _allowlist_verdict(claims, "alice@example.com", ALLOWED) == "email_not_verified"


@pytest.mark.parametrize("email", [None, "mallory@example.com"])
def test_an_unlisted_email_is_refused_verified_or_not(email):
    assert _allowlist_verdict({"email_verified": True}, email, ALLOWED) == "email_not_allowed"
