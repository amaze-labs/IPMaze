"""Where a personal API token works (#741).

A token works in every workspace of its person, or is KEPT to some: Personal,
shared ones, or both. That only narrows: membership, role, scope, limits and
the workspace's MFA policy are checked as for any other call.

`resolve_api_token` puts what the token is kept to on
`request.state.token_workspaces`, None for a caller that isn't kept: a route
that takes `verify_jwt` alone and is about a workspace asks `refuse_outside`,
the others are covered by `get_context`. `tests/test_token_workspaces.py`
fails on a route nobody has decided about.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Optional
from uuid import UUID

from fastapi import Request
from sqlalchemy import delete, update
from sqlmodel import Session, select

from api_errors import api_error
from db_lock import hold_and_refresh, lock_rows
from models import (
    Tenant, TenantMembership, TokenWorkspaces, User, UserApiToken, UserApiTokenWorkspace,
    current,
)


@dataclass(frozen=True)
class Kept:
    """The workspaces a token is kept to. With none left it works nowhere."""
    personal: bool
    tenant_ids: frozenset[UUID]

    def allows(self, tenant_id: Optional[UUID]) -> bool:
        """`tenant_id` None is Personal."""
        return self.personal if tenant_id is None else tenant_id in self.tenant_ids


def kept_to(session: Session, tokens: Iterable[UserApiToken]) -> dict[UUID, Kept]:
    """What each of these tokens is kept to; a token of every workspace isn't
    in the answer."""
    kept = {token.id: token.in_personal for token in tokens if token.kept}
    if not kept:
        return {}
    tenants: dict[UUID, set[UUID]] = {}
    for token_id, tenant_id in session.exec(
        select(UserApiTokenWorkspace.token_id, TenantMembership.tenant_id)
        .join(TenantMembership, TenantMembership.id == UserApiTokenWorkspace.membership_id)
        .where(UserApiTokenWorkspace.token_id.in_(kept), current())
    ):
        tenants.setdefault(token_id, set()).add(tenant_id)
    return {
        token_id: Kept(personal, frozenset(tenants.get(token_id, ())))
        for token_id, personal in kept.items()
    }


def workspaces_read(kept: Optional[Kept]) -> Optional[TokenWorkspaces]:
    if kept is None:
        return None
    return TokenWorkspaces(personal=kept.personal, tenant_ids=sorted(kept.tenant_ids, key=str))


def refuse_outside(request: Request, tenant_id: Optional[UUID]) -> None:
    """403 for a token kept to other workspaces. Asked before the membership:
    every id outside its list gets this one answer."""
    kept: Optional[Kept] = request.state.token_workspaces
    if kept is not None and not kept.allows(tenant_id):
        raise api_error("token_workspace_not_allowed")


def refuse_kept(request: Request) -> None:
    """403 for any kept token, where the call is about a workspace that can't
    be in its list: a new one, one the person is only invited to."""
    if request.state.token_workspaces is not None:
        raise api_error("token_workspace_not_allowed")


def hold_choice(session: Session, user_id: UUID, chosen: Optional[TokenWorkspaces]) -> list[UUID]:
    """The memberships behind a choice of workspaces, for `keep_to`, held so
    that none can end before the commit: the tenants, then the user, the order
    of everybody else who takes the two. 422 when the person isn't a member of
    one, 409 for a Personal they don't have. Before anything is written."""
    from routers._personal import personal_workspace_exists

    if chosen is None:
        return []
    wanted = set(chosen.tenant_ids)

    def memberships() -> list[UUID]:
        found = session.exec(select(TenantMembership.id).where(
            TenantMembership.user_id == user_id, TenantMembership.tenant_id.in_(wanted), current()
        )).all()
        if len(found) != len(wanted):
            raise api_error("token_workspace_not_member")
        return list(found)

    if wanted:
        memberships()  # first: nobody holds a tenant they aren't in
        lock_rows(session, Tenant, Tenant.id.in_(wanted))
    user = session.get(User, user_id)
    hold_and_refresh(session, user)
    if chosen.personal and not personal_workspace_exists(session, user):
        raise api_error("personal_workspace_missing")
    return memberships()


def keep_to(
    session: Session, token: UserApiToken, chosen: Optional[TokenWorkspaces], memberships: list[UUID]
) -> None:
    """Write where the token works, None = everywhere; `memberships` are
    `hold_choice`'s."""
    token.kept = chosen is not None
    token.in_personal = chosen is not None and chosen.personal
    session.add(token)
    session.flush()
    session.exec(delete(UserApiTokenWorkspace).where(UserApiTokenWorkspace.token_id == token.id))
    session.add_all(UserApiTokenWorkspace(token_id=token.id, membership_id=m) for m in memberships)
    session.flush()


def named_workspaces(session: Session, kept: Optional[Kept]) -> Optional[dict]:
    """For the audit log, which outlives the workspaces: ids and names."""
    if kept is None:
        return None
    rows = session.exec(
        select(Tenant.id, Tenant.name).where(Tenant.id.in_(kept.tenant_ids)).order_by(Tenant.name, Tenant.id)
    ).all()
    return {"personal": kept.personal, "tenants": [{"id": str(i), "name": name} for i, name in rows]}


def forget_personal(session: Session, user_id: UUID) -> None:
    """The person's Personal goes away: the tokens kept to it lose it, so that
    another one opened later isn't theirs. With the caller's commit."""
    session.exec(
        update(UserApiToken)
        .where(UserApiToken.user_id == user_id, UserApiToken.in_personal)
        .values(in_personal=False)
    )
