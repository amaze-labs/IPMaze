"""Workspace invitations, invitee side (#304): in the app and by link."""

from datetime import datetime, timezone
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlmodel import Session, delete, select

import invitations
from audit import record_audit, request_fields
from dependencies import (
    assert_password_compliant,
    auth_config,
    create_access_token,
    get_password_hash,
    get_session,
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
)
from rate_limit import client_ip, enforce, invitation_token_limiter, register_limiter

router = APIRouter(tags=["invitations"])

_INVALID = "This invitation is invalid or has expired."
_NOT_FOUND = "Invitation not found"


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
        metadata={"role": inv.role},
        **request_fields(request),
    )
    request.state.audit_handled = True


def _claim(session: Session, inv: TenantInvitation, status: int, detail: str) -> None:
    """Consume the invitation: a DELETE whose row count says whether THIS
    request got it. Two requests can both have read the row; only one
    deletes it, and the other answers ``status`` before writing anything.
    Never read-then-``session.delete``: that lets both through (#304)."""
    claimed = session.exec(
        delete(TenantInvitation).where(TenantInvitation.id == inv.id)
    ).rowcount
    if claimed != 1:
        session.rollback()
        raise HTTPException(status_code=status, detail=detail)


def _accept(
    session: Session,
    request: Request,
    inv: TenantInvitation,
    user_id: UUID,
    username: str,
    *,
    status: int = 400,
    detail: str = _INVALID,
) -> dict:
    """Claim the invitation, then join the workspace with its role (unless
    already a member) and audit it, all in one transaction. Shared by the
    in-app and the link accept, and by link sign-up (whose new account is
    only flushed, so it commits with the claim or not at all)."""
    tenant_id, role = inv.tenant_id, inv.role
    _audit(request, session, inv, "invitation.accept", user_id=user_id, label=username)
    _claim(session, inv, status, detail)
    existing = session.exec(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
        )
    ).first()
    if existing is None:
        session.add(TenantMembership(tenant_id=tenant_id, user_id=user_id, role=role))
        message = "You joined the workspace"
    else:
        message = "You're already a member of this workspace"
    session.commit()
    return {"message": message, "tenant_id": str(tenant_id)}


def _mine_live(session: Session, invitation_id: UUID, user_id: UUID) -> TenantInvitation:
    inv = session.get(TenantInvitation, invitation_id)
    if (
        inv is None
        or inv.invitee_user_id != user_id
        or invitations._aware(inv.expires_at) <= _now()
    ):
        raise HTTPException(status_code=404, detail=_NOT_FOUND)
    return inv


def _by_token(session: Session, token: str) -> TenantInvitation:
    inv = invitations.live_by_token(session, token, _now())
    if inv is None:
        raise HTTPException(status_code=400, detail=_INVALID)
    return inv


@router.get("/api/invitations", response_model=list[MyInvitationRead])
def list_my_invitations(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """The live invitations addressed to my account, newest first."""
    rows = session.exec(
        select(TenantInvitation, Tenant.name, User.username)
        .join(Tenant, Tenant.id == TenantInvitation.tenant_id)
        .join(User, User.id == TenantInvitation.invited_by_user_id, isouter=True)
        .where(
            TenantInvitation.invitee_user_id == user_data["user_id"],
            TenantInvitation.expires_at > _now(),
        )
        .order_by(TenantInvitation.created_at.desc())
    ).all()
    return [
        MyInvitationRead(
            id=inv.id,
            tenant_id=inv.tenant_id,
            tenant_name=tenant_name,
            invited_by=inviter,
            role=inv.role,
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
    enforce(invitation_token_limiter, f"invite-link:ip:{client_ip(request)}")
    inv = _by_token(session, payload.token)
    tenant = session.get(Tenant, inv.tenant_id)
    return InvitationLinkRead(
        tenant_name=tenant.name,
        invited_by=_inviter_name(session, inv),
        role=inv.role,
        email=inv.email,
        expires_at=inv.expires_at,
        can_register=invitations.can_register(session, inv),
        bound=inv.invitee_user_id is not None,
    )


@router.post("/api/invitations/link/accept")
def accept_link(
    payload: InvitationToken,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    enforce(invitation_token_limiter, f"invite-link:ip:{client_ip(request)}")
    inv = _by_token(session, payload.token)
    if inv.invitee_user_id is not None and inv.invitee_user_id != user_data["user_id"]:
        raise HTTPException(
            status_code=403, detail="This invitation is for another account"
        )
    return _accept(session, request, inv, user_data["user_id"], user_data["username"])


@router.post("/api/invitations/link/register")
def register_link(
    payload: InvitationRegister,
    request: Request,
    response: Response,
    session: Session = Depends(get_session),
) -> dict:
    """Public: create the account an invitation was sent to and join. Works
    with REGISTRATION_ENABLED=false: the link is the invitation."""
    ip = client_ip(request)
    enforce(invitation_token_limiter, f"invite-link:ip:{ip}")
    enforce(register_limiter, f"register:ip:{ip}")
    if auth_config.mode == "oidc":
        raise HTTPException(status_code=404, detail="Not found")
    inv = _by_token(session, payload.token)
    if not invitations.can_register(session, inv):
        raise HTTPException(
            status_code=400, detail="This invitation can't create an account"
        )
    assert_password_compliant(payload.password)
    if session.exec(select(User).where(User.username == payload.username)).first():
        raise HTTPException(status_code=400, detail="Username already exists")
    user = User(
        username=payload.username,
        password_hash=get_password_hash(payload.password),
        full_name=payload.full_name,
        email=inv.email,
    )
    session.add(user)
    session.flush()
    result = _accept(session, request, inv, user.id, user.username)
    token = create_access_token(
        {"user_id": user.id, "username": user.username, "sv": user.session_version}
    )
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
    enforce(invitation_token_limiter, f"invite-link:ip:{client_ip(request)}")
    inv = _by_token(session, payload.token)
    tenant_id = inv.tenant_id
    _audit(
        request, session, inv, "invitation.decline",
        label=inv.identifier, actor_label="link holder",
    )
    _claim(session, inv, 400, _INVALID)
    session.commit()
    return {"message": "Invitation declined", "tenant_id": str(tenant_id)}


@router.post("/api/invitations/{invitation_id}/accept")
def accept_invitation(
    invitation_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    inv = _mine_live(session, invitation_id, user_data["user_id"])
    return _accept(
        session, request, inv, user_data["user_id"], user_data["username"],
        status=404, detail=_NOT_FOUND,
    )


@router.post("/api/invitations/{invitation_id}/decline")
def decline_invitation(
    invitation_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    inv = _mine_live(session, invitation_id, user_data["user_id"])
    tenant_id = inv.tenant_id
    _audit(
        request, session, inv, "invitation.decline",
        user_id=user_data["user_id"], label=user_data["username"],
    )
    _claim(session, inv, 404, _NOT_FOUND)
    session.commit()
    return {"message": "Invitation declined", "tenant_id": str(tenant_id)}
