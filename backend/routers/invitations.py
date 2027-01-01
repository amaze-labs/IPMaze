"""Workspace invitations, invitee side (#304): in the app and by link."""

from datetime import datetime, timezone
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from sqlmodel import Session, delete, select

import invitations
import password_reset
from account_deletion import name_owners
from account_email import accounts_with_email
from api_errors import api_error
from audit import record_audit, request_fields
from db_lock import hold_and_refresh, lock_row
from dependencies import (
    assert_password_compliant,
    auth_config,
    create_access_token,
    get_password_hash,
    get_session,
    mark_signed_in,
    require_browser_session,
    set_access_token_cookie,
    verify_jwt,
)
from models import (
    InvitationLinkRead,
    InvitationRegister,
    InvitationToken,
    MyInvitationRead,
    Tenant,
    TenantInvitation,
    TenantMembership,
    User,
    current,
)
from passkeys import session_claims
from site_choice import held_limit_of, keep_to, limit_of, limits_of, names_of, site_fields
from routers._personal import needs_workspace_choice, personal_workspace_exists
from tenant_access import access_fields, end_if_over
from usernames import username_taken
from token_workspaces import forget_personal, refuse_kept
from rate_limit import enforce, invitation_token_limiter, rate_key, register_limiter

router = APIRouter(tags=["invitations"])

_INVALID = "invitation_invalid"
_NOT_FOUND = "invitation_not_found"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _inviter_name(session: Session, inv: TenantInvitation) -> Optional[str]:
    if inv.invited_by_user_id is None:
        return None
    inviter = session.get(User, inv.invited_by_user_id)
    return inviter.username if inviter else None


def _audit(
    request: Request,
    session: Session,
    inv: TenantInvitation,
    action: str,
    *,
    user_id: Optional[UUID] = None,
    label: str,
    actor_label: Optional[str] = None,
) -> None:
    record_audit(
        session,
        category="security",
        action=action,
        tenant_id=inv.tenant_id,
        actor_user_id=user_id,
        actor_label=actor_label or label,
        target_type="invitation",
        target_id=str(inv.id),
        target_label=label,
        metadata={
            "role": inv.role, **access_fields(inv.access_ends_at), **site_fields(session, limit_of(session, inv)),
        },
        **request_fields(request),
    )
    request.state.audit_handled = True


def _claim(session: Session, inv: TenantInvitation, code: str) -> None:
    """Consume the invitation: a DELETE whose row count says whether THIS
    request got it. Two requests can both have read the row; only one
    deletes it, and the other answers ``code`` before writing anything.
    Never read-then-``session.delete``: that lets both through (#304)."""
    claimed = session.exec(
        delete(TenantInvitation).where(TenantInvitation.id == inv.id)
    ).rowcount
    if claimed != 1:
        session.rollback()
        raise api_error(code)


def _accept(
    session: Session,
    request: Request,
    inv: TenantInvitation,
    user_id: UUID,
    username: str,
    *,
    code: str = _INVALID,
) -> dict:
    """Claim the invitation, then join the workspace with its role (unless
    already a member) and audit it, all in one transaction. Shared by the
    in-app and the link accept, and by link sign-up (whose new account is
    only flushed, so it commits with the claim or not at all)."""
    tenant_id, role, ends_at = inv.tenant_id, inv.role, inv.access_ends_at
    # Before anything is written: the workspace may be going with its only
    # owner's account (#681), and its invitations with it.
    lock_row(session, Tenant, tenant_id, key_share=True)
    if session.exec(select(TenantInvitation.id).where(TenantInvitation.id == inv.id)).first() is None:
        raise api_error(code)
    invitations.refuse_if_access_ended(inv)
    # The sites with it, read before the claim takes them away. One that was
    # deleted since is gone: with none left they join and see nothing (#742).
    sites = held_limit_of(session, inv)
    # Somebody whose access here ended starts again: another membership, which
    # the tokens kept to the first one don't follow (#742).
    end_if_over(session, tenant_id, user_id)
    _audit(request, session, inv, "invitation.accept", user_id=user_id, label=username)
    _claim(session, inv, code)
    existing = session.exec(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
            current(),
        )
    ).first()
    if existing is None:
        user = session.get(User, user_id)
        hold_and_refresh(session, user)
        # Whoever starts from an invitation came for that workspace: a new
        # account gets no personal one next to it (#735). Any other keeps what
        # it has, and one that waited with no workspace lands here.
        if needs_workspace_choice(session, user):
            user.personal_workspace = False
            forget_personal(session, user_id)
        if user.default_tenant_id is None and not personal_workspace_exists(session, user):
            user.default_tenant_id = tenant_id
        session.add(user)
        # Never an owner (#738): those are named among the members.
        # Before they join: where nobody is one yet, every admin counts as one.
        name_owners(session, [tenant_id])
        keep_to(session, TenantMembership(
            tenant_id=tenant_id, user_id=user_id, role=role, access_ends_at=ends_at,
        ), sites)
        message = "You joined the workspace"
    else:
        message = "You're already a member of this workspace"
    session.commit()
    return {"message": message, "tenant_id": str(tenant_id)}


def _mine_live(session: Session, invitation_id: UUID, user_id: UUID) -> TenantInvitation:
    inv = session.get(TenantInvitation, invitation_id)
    if (
        inv is None
        or invitations.bound_user_id(inv) != user_id
        or invitations._aware(inv.expires_at) <= _now()
    ):
        raise api_error(_NOT_FOUND)
    return inv


def _by_token(session: Session, token: str) -> TenantInvitation:
    inv = invitations.live_by_token(session, token, _now())
    if inv is None:
        raise api_error(_INVALID)
    return inv


@router.get("/api/invitations", response_model=list[MyInvitationRead])
def list_my_invitations(
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """The live invitations addressed to my account, newest first. Not for a
    token kept to some workspaces (403): these are all to other ones."""
    refuse_kept(request)
    rows = session.exec(
        select(TenantInvitation, Tenant.name, User.username)
        .join(Tenant, Tenant.id == TenantInvitation.tenant_id)
        .join(User, User.id == TenantInvitation.invited_by_user_id, isouter=True)
        .where(
            TenantInvitation.invitee_user_id == user_data["user_id"],
            # An email invitation is its link only (#410): never in-app.
            ~TenantInvitation.identifier.contains("@"),
            TenantInvitation.expires_at > _now(),
        )
        .order_by(TenantInvitation.created_at.desc())
    ).all()
    limits = limits_of(session, [inv for inv, _, _ in rows])
    return [
        MyInvitationRead(
            id=inv.id,
            tenant_id=inv.tenant_id,
            tenant_name=tenant_name,
            invited_by=inviter,
            role=inv.role,
            access_ends_at=inv.access_ends_at,
            site_names=names_of(session, limits.get(inv.id)),
            expires_at=inv.expires_at,
        )
        for inv, tenant_name, inviter in rows
    ]


# The link routes come first: `/api/invitations/link/accept` would otherwise
# match `/api/invitations/{invitation_id}/accept` and 422 on the UUID.
# ---------------------------------------------------------------------
# By link
# ---------------------------------------------------------------------
@router.post("/api/invitations/link/lookup", response_model=InvitationLinkRead)
def lookup_link(
    payload: InvitationToken,
    request: Request,
    session: Session = Depends(get_session),
):
    """Public: what an emailed link points at."""
    enforce(invitation_token_limiter, f"invite-link:ip:{rate_key(request)}")
    inv = _by_token(session, payload.token)
    tenant = session.get(Tenant, inv.tenant_id)
    return InvitationLinkRead(
        tenant_name=tenant.name,
        invited_by=_inviter_name(session, inv),
        role=inv.role,
        access_ends_at=inv.access_ends_at,
        site_names=names_of(session, limit_of(session, inv)),
        email=inv.email,
        expires_at=inv.expires_at,
        can_register=invitations.can_register(session, inv),
        bound=invitations.bound_user_id(inv) is not None,
    )


@router.post("/api/invitations/link/accept")
def accept_link(
    payload: InvitationToken,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    # Joining a workspace is the person's, never a script's (#561).
    require_browser_session(request, "invitation_browser_only")
    enforce(invitation_token_limiter, f"invite-link:ip:{rate_key(request)}")
    inv = _by_token(session, payload.token)
    bound = invitations.bound_user_id(inv)
    if bound is not None and bound != user_data["user_id"]:
        raise api_error("invitation_for_another_account")
    return _accept(session, request, inv, user_data["user_id"], user_data["username"])


@router.post("/api/invitations/link/register")
def register_link(
    payload: InvitationRegister,
    request: Request,
    response: Response,
    session: Session = Depends(get_session),
) -> dict:
    """Public: create the account an invitation was sent to and join. Works
    with REGISTRATION_ENABLED=false: the link is the invitation. An address
    another account already has is a 409, unless `take_email`: the link proves
    the mailbox, so the address then moves to the new account."""
    ip = rate_key(request)
    enforce(invitation_token_limiter, f"invite-link:ip:{ip}")
    enforce(register_limiter, f"register:ip:{ip}")
    if auth_config.mode == "oidc":
        raise api_error("path_not_found")
    inv = _by_token(session, payload.token)
    if not invitations.can_register(session, inv):
        raise api_error("invitation_cannot_register")
    assert_password_compliant(payload.password)
    if username_taken(session, payload.username):
        raise api_error("username_exists")
    # #612: an address is one account's. Whoever holds the link reads the
    # mailbox, so an account that merely typed the address can't keep them out
    # (#410) — but it may be their own, so it is said before it loses it.
    holders = accounts_with_email(session, inv.email)
    if holders and not payload.take_email:
        raise api_error("email_taken")
    for holder in holders:
        holder.email = holder.email_key = None
        password_reset.clear(session, holder)
        session.add(holder)
        # Not the holder's doing: like a decline, it is whoever has the link.
        record_audit(
            session, category="security", action="user.email.change",
            actor_label="link holder", target_type="user",
            target_id=str(holder.id), target_label=holder.username,
            metadata={"moved_by": "invitation"}, **request_fields(request),
        )
    # Before the insert: the unit of work writes new rows first, and the
    # address must be free by then.
    session.flush()
    user = User(
        username=payload.username,
        password_hash=get_password_hash(payload.password),
        full_name=payload.full_name,
        email=inv.email,
        # The link was read in that mailbox (#614).
        email_verified_at=datetime.now(timezone.utc),
    )
    session.add(user)
    mark_signed_in(session, user)  # committed by _accept, with the account
    session.flush()
    # Before `_accept` commits: a later `session_version` must end it too.
    token = create_access_token(session_claims(user, passkey=False))
    result = _accept(session, request, inv, user.id, user.username)
    set_access_token_cookie(response, token)
    return {
        "detail": "Account created",
        "username": user.username,
        "tenant_id": result["tenant_id"],
    }


@router.post("/api/invitations/link/decline")
def decline_link(
    payload: InvitationToken,
    request: Request,
    session: Session = Depends(get_session),
):
    """Public: the link is the credential."""
    enforce(invitation_token_limiter, f"invite-link:ip:{rate_key(request)}")
    inv = _by_token(session, payload.token)
    tenant_id = inv.tenant_id
    _audit(
        request, session, inv, "invitation.decline",
        label=inv.identifier, actor_label="link holder",
    )
    _claim(session, inv, _INVALID)
    session.commit()
    return {"message": "Invitation declined", "tenant_id": str(tenant_id)}


@router.post("/api/invitations/{invitation_id}/accept")
def accept_invitation(
    invitation_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    require_browser_session(request, "invitation_browser_only")
    inv = _mine_live(session, invitation_id, user_data["user_id"])
    return _accept(
        session, request, inv, user_data["user_id"], user_data["username"],
        code=_NOT_FOUND,
    )


@router.post("/api/invitations/{invitation_id}/decline")
def decline_invitation(
    invitation_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    refuse_kept(request)
    inv = _mine_live(session, invitation_id, user_data["user_id"])
    tenant_id = inv.tenant_id
    _audit(
        request, session, inv, "invitation.decline",
        user_id=user_data["user_id"], label=user_data["username"],
    )
    _claim(session, inv, _NOT_FOUND)
    session.commit()
    return {"message": "Invitation declined", "tenant_id": str(tenant_id)}
