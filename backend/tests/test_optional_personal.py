"""An account may have no personal workspace (#735): it is there unless the
account has none, and always while it holds data."""

from __future__ import annotations

import pytest
from sqlmodel import Session, select

from dependencies import engine
from models import User
from routers._personal import needs_workspace_choice, personal_workspace_exists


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
