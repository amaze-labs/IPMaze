"""`OIDC_LINK_LOCAL_BY_USERNAME` hands a provider identity a local account
only when the provider also asserts a VERIFIED email equal to the account's
(#310): the username claim alone is editable at many providers."""

import pytest

from models import User
from routers import auth_oidc
from routers.auth_oidc import _may_link_local


@pytest.fixture
def link_on(monkeypatch):
    monkeypatch.setattr(auth_oidc, "OIDC_LINK_LOCAL_BY_USERNAME", True)


def _local(email="alice@example.com", sub=None):
    return User(username="alice", email=email, password_hash="x", oidc_sub=sub)


@pytest.mark.parametrize("verified", [True, "true"])
def test_a_matching_verified_email_links(link_on, verified):
    claims = {"email_verified": verified}
    assert _may_link_local(_local(), claims, "Alice@Example.com")


@pytest.mark.parametrize("claims", [{}, {"email_verified": None}, {"email_verified": False}, {"email_verified": "false"}])
def test_an_unverified_or_unflagged_email_does_not_link(link_on, claims):
    assert not _may_link_local(_local(), claims, "alice@example.com")


def test_a_different_email_does_not_link(link_on):
    assert not _may_link_local(_local(), {"email_verified": True}, "mallory@example.com")


@pytest.mark.parametrize("email", [None, ""])
def test_a_missing_email_on_either_side_does_not_link(link_on, email):
    assert not _may_link_local(_local(email=None), {"email_verified": True}, "alice@example.com")
    assert not _may_link_local(_local(), {"email_verified": True}, email)


def test_an_account_already_bound_to_a_provider_is_not_relinked(link_on):
    assert not _may_link_local(_local(sub="other-sub"), {"email_verified": True}, "alice@example.com")


def test_nothing_links_without_the_flag():
    assert not _may_link_local(_local(), {"email_verified": True}, "alice@example.com")


def test_no_account_no_link(link_on):
    assert not _may_link_local(None, {"email_verified": True}, "alice@example.com")
