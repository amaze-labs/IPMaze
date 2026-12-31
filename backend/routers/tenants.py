from collections.abc import Callable
from datetime import datetime, timezone
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request
from sqlalchemy import and_, or_
from sqlmodel import Session, select, func

from models import (
    ROLE_VIEWER,
    ROLE_ADMIN,
    AuditEvent,
    AuditEventRead,
    Tenant,
    TenantCreate,
    TenantRead,
    TenantUpdate,
    TenantMfaPolicy,
    TenantMembership,
    TenantMemberRead,
    TenantWithRoleRead,
    TenantToken,
    TenantTokenCreate,
    TenantTokenCreated,
    TenantTokenRead,
    TenantTokenUpdate,
    TokenAddressRead,
    InvitationCreate,
    TenantInvitation,
    TenantInvitationRead,
    MemberUpdate,
    SiteLimit,
    User,
    access_end,
    build_gravatar_url,
    current,
    owns,
)
import invitations
from openapi_contract import datetime_query
import mailer
from db_lock import hold_and_refresh, lock_row
from dependencies import (
    generate_tenant_token,
    get_session,
    hash_api_token,
    lacks_required_mfa,
    require_workspace_mfa,
    verify_jwt,
    workspace_admin_session,
)
from account_deletion import name_owners, owned_by, refuse_if_scheduled
from api_errors import api_error
import rate_limit
import site_access
import token_addresses
from account_schedule import closing_fields, closing_workspaces, other_owners, tenant_read
from logging_config import get_logger
from rate_limit import enforce, invitation_create_limiter
from audit import record_audit, request_fields
from routers._iface_wifi import hold_wifi_links
from site_choice import held_limit_of, hold_choice, keep_to, limit_of, limits_of, names_of, site_change, site_fields
from routers._personal import oldest_tenant_id, personal_workspace_exists
from routers._token_limits import settle_limits
from site_routes import check_site_route
from tenant_access import access_change, access_fields, remove_membership
from token_expiry import expiry_change, refuse_change_if_expired
from token_workspaces import refuse_kept, refuse_outside

# Every endpoint requires an authenticated caller. Note: tenant-management
# routes resolve the tenant from the URL PATH and explicitly do NOT consult
# the `X-Tenant-ID` header (that header drives resource scoping elsewhere).
# Membership / admin checks therefore go through the local helpers below,
# NOT through `get_context` / `require_admin` (which read the header).
log = get_logger("tenants")

router = APIRouter(dependencies=[Depends(verify_jwt)])


# ---------------------------------------------------------------------
# Local membership helpers — PATH-scoped, header-independent
# ---------------------------------------------------------------------
def _load_membership(
    session: Session, tenant_id: UUID, user_id: UUID
) -> TenantMembership | None:
    """The user's membership of `tenant_id` as the database has it now, also
    when the session read it before a lock; or None, also from the moment the
    access ends (#742)."""
    return session.exec(
        select(TenantMembership)
        .where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
            current(),
        )
        .execution_options(populate_existing=True)
    ).first()


def _require_member(
    request: Request, session: Session, tenant_id: UUID, user_id: UUID, *,
    mfa_gap_ok: bool = False,
) -> TenantMembership:
    """Resolve the caller's membership (403 if not a member — of a workspace
    that doesn't exist too, as `get_context` answers: the two must not be
    told apart), and hold the workspace's MFA policy (#414: 403
    `workspace_mfa_required`) unless `mfa_gap_ok` — only leaving the
    workspace is open to a member who doesn't meet it. A token kept to other
    workspaces is refused before any of it (#741). Returns the membership."""
    refuse_outside(request, tenant_id)
    membership = _load_membership(session, tenant_id, user_id)
    if membership is None:
        raise api_error("not_a_member")
    if not mfa_gap_ok:
        require_workspace_mfa(
            session, tenant_id, user_id, signed_in_with=request.state.signed_in_with
        )
    if site_access.access_of(session, membership) is not None:
        check_site_route(request)
    return membership


def _require_admin(
    request: Request, session: Session, tenant_id: UUID, user_id: UUID
) -> TenantMembership:
    """Like `_require_member`, but additionally require the admin role."""
    membership = _require_member(request, session, tenant_id, user_id)
    if membership.role != ROLE_ADMIN:
        raise api_error("admin_required")
    return membership


def _require_owner(
    request: Request, session: Session, tenant_id: UUID, user_id: UUID
) -> TenantMembership:
    """Like `_require_member`, but additionally require an owner (#738)."""
    membership = _require_member(request, session, tenant_id, user_id)
    if tenant_id not in owned_by(session, user_id):
        raise api_error("owner_required")
    return membership


def _held_tenant(
    request: Request, session: Session, tenant_id: UUID, user_id: UUID,
    require: Callable[[Request, Session, UUID, UUID], TenantMembership],
) -> Tenant:
    """The tenant, held until the commit, for a caller who passes `require`:
    asked before, and again once it is held, since they may have lost the role
    while this waited. Held before anything is written: a row that references
    the tenant, the audit's too, would keep a deletion of it waiting while
    this waits for the deletion."""
    require(request, session, tenant_id, user_id)
    lock_row(session, Tenant, tenant_id, key_share=True)
    require(request, session, tenant_id, user_id)
    return session.get(Tenant, tenant_id, populate_existing=True)


def _member_read(user: User, membership: TenantMembership, sites: Optional[SiteLimit]) -> TenantMemberRead:
    return TenantMemberRead(
        user_id=user.id,
        username=user.username,
        full_name=user.full_name,
        email=user.email,
        role=membership.role,
        is_owner=owns(membership),
        access_ends_at=access_end(membership),
        sites=sites,
        avatar_base64=user.avatar_base64,
        gravatar_url=build_gravatar_url(user.email),
    )


def _audit_tenant_event(
    request: Request,
    session: Session,
    user_data: dict,
    *,
    action: str,
    tenant_id: UUID,
    category: str = "security",
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    target_label: Optional[str] = None,
    metadata: Optional[dict] = None,
) -> None:
    """Stage an explicit audit row (same session/transaction as the change)
    and mark the request handled so the generic middleware skips it. These
    routes are verify_jwt-gated, so the actor is always a real user."""
    record_audit(
        session,
        category=category,
        action=action,
        tenant_id=tenant_id,
        actor_user_id=user_data["user_id"],
        actor_label=user_data["username"],
        target_type=target_type,
        target_id=target_id,
        target_label=target_label,
        metadata=metadata,
        **request_fields(request),
    )
    request.state.audit_handled = True


# ---------------------------------------------------------------------
# Tenant CRUD
# ---------------------------------------------------------------------
@router.post("/api/tenants", status_code=201, response_model=TenantRead, tags=["tenants"])
def create_tenant(
    tenant: TenantCreate,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Any authenticated user can create a tenant. The creator is its first
    member, and its owner: an admin who can also delete it and name others. A
    personal workspace stays; who has none and is in no tenant gets this one
    as the default. Not with a token kept to some workspaces, which would never
    be in the new one (403)."""
    refuse_kept(request)
    refuse_if_scheduled(session, user_data["user_id"])  # holds the user
    db_tenant = Tenant(**tenant.model_dump())
    session.add(db_tenant)
    session.flush()  # populate db_tenant.id before building the membership
    user = session.get(User, user_data["user_id"])
    if user.personal_workspace is None:
        # A tenant next to Personal, not in its place: that is a conversion.
        user.personal_workspace = True
    elif (
        not personal_workspace_exists(session, user)
        and oldest_tenant_id(session, user.id) is None
    ):
        user.default_tenant_id = db_tenant.id
    session.add(user)
    session.add(
        TenantMembership(
            tenant_id=db_tenant.id,
            user_id=user_data["user_id"],
            role=ROLE_ADMIN,
            is_owner=True,
        )
    )
    session.commit()
    session.refresh(db_tenant)
    return tenant_read(session, db_tenant)


@router.get(
    "/api/tenants",
    response_model=list[TenantWithRoleRead],
    tags=["tenants"],
)
def list_my_tenants(
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Tenants the caller belongs to, each annotated with the caller's role,
    and with whether they are an owner of it (`is_owner`). Feeds the tenant
    switcher in the SPA. `access_ends_at` is when the caller's access ends
    (#742), null = never: from then on the tenant isn't here; `sites` is what
    they are kept to there, null = they see everything. A token kept to some
    workspaces sees only those."""
    kept = request.state.token_workspaces
    rows = session.exec(
        select(Tenant, TenantMembership)
        .join(TenantMembership, TenantMembership.tenant_id == Tenant.id)
        .where(TenantMembership.user_id == user_data["user_id"], current())
    ).all()
    rows = [(tenant, m) for tenant, m in rows if kept is None or kept.allows(tenant.id)]
    lacks_mfa = lacks_required_mfa(
        session.get(User, user_data["user_id"]), signed_in_with=request.state.signed_in_with
    )
    closing = closing_workspaces(session, [tenant.id for tenant, _ in rows])
    limits = limits_of(session, [m for _, m in rows])
    return [
        TenantWithRoleRead(
            **tenant.model_dump(), **closing_fields(closing.get(tenant.id)),
            role=membership.role, is_owner=owns(membership),
            access_ends_at=access_end(membership), sites=limits.get(membership.id),
            mfa_blocked=tenant.require_mfa and lacks_mfa,
        )
        for tenant, membership in rows
    ]


@router.get(
    "/api/tenants/{tenant_id}", response_model=TenantRead, tags=["tenants"]
)
def read_tenant(
    tenant_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    _require_member(request, session, tenant_id, user_data["user_id"])
    return tenant_read(session, session.get(Tenant, tenant_id))


@router.put(
    "/api/tenants/{tenant_id}", response_model=TenantRead, tags=["tenants"]
)
def update_tenant(
    tenant_id: UUID,
    update: TenantUpdate,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only for this tenant. Update name/description."""
    tenant = _held_tenant(request, session, tenant_id, user_data["user_id"], _require_admin)
    changes = update.model_dump(exclude_unset=True)
    for key, value in changes.items():
        setattr(tenant, key, value)
    session.add(tenant)
    _audit_tenant_event(
        request, session, user_data,
        action="tenant.update", tenant_id=tenant_id,
        target_type="tenant", target_id=str(tenant_id),
        target_label=tenant.name, metadata={"changed": sorted(changes.keys())},
    )
    session.commit()
    session.refresh(tenant)
    return tenant_read(session, tenant)


@router.delete(
    "/api/tenants/{tenant_id}",
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def delete_tenant(
    tenant_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Owners only, and any of them alone. Everything in the tenant goes with
    it, and every member loses access; there is no way back."""
    # The DB-level `ondelete=CASCADE` on tenant_id removes every membership and
    # every resource.
    tenant = _held_tenant(request, session, tenant_id, user_data["user_id"], _require_owner)
    hold_wifi_links(session, tenant_id=tenant_id)
    _audit_tenant_event(
        request, session, user_data,
        action="tenant.delete", tenant_id=tenant_id,
        target_type="tenant", target_id=str(tenant_id), target_label=tenant.name,
    )
    session.delete(tenant)
    session.commit()
    return {"message": "Tenant deleted"}


@router.put(
    "/api/tenants/{tenant_id}/mfa-policy",
    response_model=TenantRead,
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def set_tenant_mfa_policy(
    tenant_id: UUID,
    policy: TenantMfaPolicy,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only, browser session. Require two-factor authentication of
    every member (#414): from then on a local account without MFA is
    refused this workspace — its data and its administration — until it
    turns MFA on or signs in with a passkey; leaving stays possible.
    Accounts an identity provider signs in (OIDC) are trusted to it. Turning
    it on needs the caller to meet it (409): MFA on their own account, or a
    session opened with a passkey, so no admin can lock themselves out."""
    tenant = _held_tenant(request, session, tenant_id, user_data["user_id"], _require_admin)
    if policy.require_mfa and lacks_required_mfa(
        session.get(User, user_data["user_id"]), signed_in_with=request.state.signed_in_with
    ):
        raise api_error("mfa_policy_needs_own_mfa")
    if tenant.require_mfa != policy.require_mfa:
        tenant.require_mfa = policy.require_mfa
        session.add(tenant)
        _audit_tenant_event(
            request, session, user_data,
            action="tenant.mfa_policy", tenant_id=tenant_id,
            target_type="tenant", target_id=str(tenant_id), target_label=tenant.name,
            metadata={"require_mfa": policy.require_mfa},
        )
        session.commit()
        session.refresh(tenant)
    return tenant_read(session, tenant)


# ---------------------------------------------------------------------
# Membership management
# ---------------------------------------------------------------------
@router.get(
    "/api/tenants/{tenant_id}/members",
    response_model=list[TenantMemberRead],
    tags=["tenants"],
)
def list_members(
    tenant_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Any member can list the tenant's members; `access_ends_at` is when
    somebody's access ends (#742), null = never, and `sites` what they are
    kept to, null = everything; with no site left they see nothing. A member
    kept to some sites gets their own row alone."""
    own = _require_member(request, session, tenant_id, user_data["user_id"])
    query = (
        select(User, TenantMembership)
        .join(TenantMembership, TenantMembership.user_id == User.id)
        .where(TenantMembership.tenant_id == tenant_id, current())
    )
    if site_access.access_of(session, own) is not None:
        query = query.where(User.id == own.user_id)
    rows = session.exec(query).all()
    limits = limits_of(session, [m for _, m in rows])
    return [_member_read(user, m, limits.get(m.id)) for user, m in rows]


@router.post(
    "/api/tenants/{tenant_id}/invitations", status_code=201,
    response_model=TenantInvitationRead,
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def create_invitation(
    tenant_id: UUID,
    payload: InvitationCreate,
    request: Request,
    background: BackgroundTasks,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. Invite by username or email (#304). What the identifier
    matched is never reported: the answer is the same for an existing
    account, an unknown one and a bare address. `access_ends_at` (#742) is when
    the access it gives ends, for a viewer or a manager: another date than
    `expires_at`, until when it can be accepted. `sites` keeps them to some of
    its sites, with the Wi-Fi passwords there or without; null = everything.
    Inviting the same identifier again replaces the invitation, both included."""
    _require_admin(request, session, tenant_id, user_data["user_id"])
    if payload.role == ROLE_ADMIN and payload.access_ends_at is not None:
        raise api_error("access_end_not_for_admin")
    enforce(invitation_create_limiter, f"invite:user:{user_data['user_id']}")
    now = datetime.now(timezone.utc)
    identifier = payload.identifier.strip()
    if not identifier:
        raise api_error("invitation_identifier_blank")
    resolution = invitations.resolve(session, identifier, mailer.configured())
    invitee = resolution.invitee
    if invitee is not None and _load_membership(session, tenant_id, invitee.id) is not None:
        raise api_error("invitation_already_member")
    sites = hold_choice(session, tenant_id, payload.role, payload.sites)
    invitations.prune_expired(session, tenant_id, now)
    # Re-inviting replaces (= resends): one live row per typed identifier.
    for old in session.exec(
        select(TenantInvitation).where(
            TenantInvitation.tenant_id == tenant_id,
            TenantInvitation.identifier == identifier,
        )
    ).all():
        session.delete(old)
    session.flush()
    token = invitations.new_token()
    token_hash = invitations.hash_token(token)   # same work with or without a mail
    inv = TenantInvitation(
        tenant_id=tenant_id,
        role=payload.role,
        identifier=identifier,
        email=resolution.email,
        invitee_user_id=invitee.id if invitee is not None else None,
        token_hash=token_hash if resolution.email else None,
        signup_allowed=resolution.signup_allowed,
        invited_by_user_id=user_data["user_id"],
        expires_at=now + invitations.TTL,
        access_ends_at=payload.access_ends_at,
    )
    keep_to(session, inv, sites)
    if resolution.email:
        tenant = session.get(Tenant, tenant_id)
        link = f"{mailer.public_base_url()}/invite?token={token}"
        subject, body = invitations.email_text(
            inviter=user_data["username"],
            tenant_name=tenant.name,
            role=payload.role,
            link=link,
            has_account=invitee is not None,
            can_sign_up=resolution.signup_allowed,
            access_ends_at=payload.access_ends_at,
            site_names=names_of(session, sites),
        )
        # Capped per workspace and address, per inviter and per instance
        # (#458); over it no mail goes out and the answer is the same 201.
        if rate_limit.mail_allowed(
            "invitation", f"{tenant_id}:{resolution.email}",
            sender=str(user_data["user_id"]), address=resolution.email,
        ):
            background.add_task(mailer.send, resolution.email, subject, body)
        else:
            log.warning("Invitation mail not sent: over the mail limit")
    _audit_tenant_event(
        request, session, user_data,
        action="invitation.create", tenant_id=tenant_id,
        target_type="invitation", target_id=str(inv.id), target_label=identifier,
        metadata={"role": payload.role, **access_fields(payload.access_ends_at), **site_fields(session, sites)},
    )
    session.commit()
    session.refresh(inv)
    return _invitation_read(inv, user_data["username"], sites)


def _invitation_read(
    inv: TenantInvitation, inviter: Optional[str], sites: Optional[SiteLimit]
) -> TenantInvitationRead:
    return TenantInvitationRead(
        id=inv.id, identifier=inv.identifier, role=inv.role, invited_by=inviter,
        created_at=inv.created_at, expires_at=inv.expires_at,
        access_ends_at=inv.access_ends_at, sites=sites,
    )


@router.get(
    "/api/tenants/{tenant_id}/invitations",
    response_model=list[TenantInvitationRead],
    tags=["tenants"],
)
def list_invitations(
    tenant_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. The live invitations of this workspace, newest first."""
    _require_admin(request, session, tenant_id, user_data["user_id"])
    now = datetime.now(timezone.utc)
    rows = session.exec(
        select(TenantInvitation, User.username)
        .join(User, User.id == TenantInvitation.invited_by_user_id, isouter=True)
        .where(
            TenantInvitation.tenant_id == tenant_id,
            TenantInvitation.expires_at > now,
        )
        .order_by(TenantInvitation.created_at.desc())
    ).all()
    limits = limits_of(session, [inv for inv, _ in rows])
    return [_invitation_read(inv, name, limits.get(inv.id)) for inv, name in rows]


@router.delete(
    "/api/tenants/{tenant_id}/invitations/{invitation_id}",
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def cancel_invitation(
    tenant_id: UUID,
    invitation_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    _require_admin(request, session, tenant_id, user_data["user_id"])
    inv = session.get(TenantInvitation, invitation_id)
    if inv is None or inv.tenant_id != tenant_id:
        raise api_error("invitation_not_found")
    _audit_tenant_event(
        request, session, user_data,
        action="invitation.cancel", tenant_id=tenant_id,
        target_type="invitation", target_id=str(inv.id), target_label=inv.identifier,
        metadata={"role": inv.role},
    )
    session.delete(inv)
    session.commit()
    return {"message": "Invitation cancelled"}


def _held_member(
    request: Request, session: Session, tenant_id: UUID, caller_id: UUID, member_id: UUID,
    *, leaving: bool = False,
) -> TenantMembership:
    """The member an admin is about to change, or who is `leaving`, with the
    tenant held until the commit. The caller was checked before: here again,
    since both may have changed while this waited. An owner is touched only by
    an owner (#738)."""
    lock_row(session, Tenant, tenant_id, key_share=True)
    name_owners(session, [tenant_id])
    caller = None if leaving else _require_admin(request, session, tenant_id, caller_id)
    membership = _load_membership(session, tenant_id, member_id)
    if membership is None:
        raise api_error("member_not_found")
    if caller is not None and owns(membership) and not owns(caller):
        raise api_error("owner_required")
    return membership


def _held_for_owners(
    request: Request, session: Session, tenant_id: UUID, caller_id: UUID, member_id: UUID
) -> TenantMembership:
    """The same for the two routes that are the owners' alone. Who isn't one
    is never told who is a member."""
    _held_tenant(request, session, tenant_id, caller_id, _require_owner)
    # Or naming one would take it from an admin who only counted as one.
    name_owners(session, [tenant_id])
    membership = _load_membership(session, tenant_id, member_id)
    if membership is None:
        raise api_error("member_not_found")
    return membership


def _change_access(
    request: Request, session: Session, user_data: dict, membership: TenantMembership, user: Optional[User],
    role: str, ends_at: Optional[datetime], sites: Optional[SiteLimit],
) -> None:
    """Give the member this role, this end of the access and these sites
    (#742), and write what moved of the last two in the audit log."""
    changed = {
        **access_change(ends_at, access_end(membership)),
        **site_change(session, sites, limit_of(session, membership)),
    }
    membership.role, membership.access_ends_at = role, ends_at
    keep_to(session, membership, sites)
    if changed:
        _audit_tenant_event(
            request, session, user_data,
            action="member.access_change", tenant_id=membership.tenant_id,
            target_type="user", target_id=str(membership.user_id),
            target_label=user.username if user else None,
            metadata=changed,
        )


@router.patch(
    "/api/tenants/{tenant_id}/members/{member_user_id}",
    response_model=TenantMemberRead,
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def update_member_role(
    tenant_id: UUID,
    member_user_id: UUID,
    payload: MemberUpdate,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only, and on an owner only another owner or themselves. Change a
    member's role, when their access ends, what they see; what is left out stays. A
    role other than admin takes the owner's mark away too, so it is refused on
    the last owner; admin leaves an owner one.

    `access_ends_at` (#742) is for a viewer or a manager, null = never: from
    that moment they are not a member, and only a new invitation brings them
    back. `sites` is for them too: the only sites they see from the next request
    on, set whole, null = everything. Becoming an admin, or stopping being one,
    takes both off."""
    _require_admin(request, session, tenant_id, user_data["user_id"])
    membership = _held_member(request, session, tenant_id, user_data["user_id"], member_user_id)

    old_role, role = membership.role, payload.role or membership.role
    if role == ROLE_ADMIN and payload.access_ends_at is not None:
        raise api_error("access_end_not_for_admin")
    # Left out it stays; an admin has neither, and whoever stops being one
    # starts with neither.
    keeps = ROLE_ADMIN not in (old_role, role)
    if keeps and "sites" not in payload.model_fields_set:
        sites = held_limit_of(session, membership)
    else:
        sites = hold_choice(session, tenant_id, role, payload.sites)
    was_owner = owns(membership)
    if was_owner and role != ROLE_ADMIN and other_owners(session, tenant_id, member_user_id) == 0:
        raise api_error("last_owner")

    if not was_owner or role != ROLE_ADMIN:
        # Also when they weren't one: a mark left on another role by a version
        # that didn't know it must not make an owner of a new admin (#738).
        membership.is_owner = False

    user = session.get(User, member_user_id)
    if payload.role is not None:
        stopped = {"owner_removed": True} if was_owner and not membership.is_owner else {}
        _audit_tenant_event(
            request, session, user_data,
            action="member.role_change", tenant_id=tenant_id,
            target_type="user", target_id=str(member_user_id),
            target_label=user.username if user else None,
            metadata={"old_role": old_role, "new_role": role, **stopped},
        )
    # An admin's row may have a date from the version before, long gone: as a
    # viewer they would be out at once.
    dated = "access_ends_at" in payload.model_fields_set or not keeps
    ends_at = payload.access_ends_at if dated else membership.access_ends_at
    _change_access(request, session, user_data, membership, user, role, ends_at, sites)

    session.commit()
    session.refresh(membership)
    return _member_read(user, membership, sites)


@router.delete(
    "/api/tenants/{tenant_id}/members/{member_user_id}", tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def remove_member(
    tenant_id: UUID,
    member_user_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only, OR a member removing themselves ("leave"); an owner is
    removed only by another one. Refuses to remove the last owner."""
    caller_id = user_data["user_id"]
    is_self = member_user_id == caller_id
    if is_self:
        # Self-removal: the caller only needs to be a member — even one the
        # MFA policy keeps out (#414): leaving is always possible.
        _require_member(request, session, tenant_id, caller_id, mfa_gap_ok=True)
    else:
        _require_admin(request, session, tenant_id, caller_id)

    membership = _held_member(request, session, tenant_id, caller_id, member_user_id, leaving=is_self)
    if owns(membership) and other_owners(session, tenant_id, member_user_id) == 0:
        raise api_error("last_owner")

    removed_role = membership.role
    stopped = {"owner_removed": True} if owns(membership) else {}
    # Held before the membership goes: deleting the account takes the two in
    # this order.
    lock_row(session, User, member_user_id, key_share=True)
    removed_user = session.get(User, member_user_id, populate_existing=True)
    remove_membership(session, membership, removed_user)
    _audit_tenant_event(
        request, session, user_data,
        action="member.remove", tenant_id=tenant_id,
        target_type="user", target_id=str(member_user_id),
        target_label=removed_user.username if removed_user else None,
        metadata={"role": removed_role, "self": is_self, **stopped},
    )
    session.commit()
    return {"message": "Member removed"}


@router.put(
    "/api/tenants/{tenant_id}/owners/{member_user_id}",
    response_model=TenantMemberRead,
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def add_owner(
    tenant_id: UUID,
    member_user_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Owners only. Make a member an owner of the tenant (#738), and an admin
    if they weren't, who sees everything and whose access no longer ends: they
    can then delete it, and name and remove owners, the caller included. No
    body; on somebody who is an owner already it changes nothing. A 409 `owner_unavailable`: not this
    person, for now."""
    membership = _held_for_owners(request, session, tenant_id, user_data["user_id"], member_user_id)
    # Their account too, after the tenant as when an account is deleted: it may
    # be going, and the tenant would be left with an owner who isn't there.
    lock_row(session, User, member_user_id, key_share=True)
    user = session.get(User, member_user_id, populate_existing=True)
    if user is None:
        raise api_error("member_not_found")
    if owns(membership):
        return _member_read(user, membership, None)
    if user.delete_after is not None:
        raise api_error("owner_unavailable")
    old_role = membership.role
    membership.is_owner = True
    _audit_tenant_event(
        request, session, user_data,
        action="member.owner_add", tenant_id=tenant_id,
        target_type="user", target_id=str(member_user_id), target_label=user.username,
        metadata={"old_role": old_role},
    )
    _change_access(request, session, user_data, membership, user, ROLE_ADMIN, None, None)
    read = _member_read(user, membership, None)
    session.commit()
    return read


@router.delete(
    "/api/tenants/{tenant_id}/owners/{member_user_id}",
    response_model=TenantMemberRead,
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def remove_owner(
    tenant_id: UUID,
    member_user_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Owners only, on another one or on themselves. The owner stays in the
    tenant as an admin; on somebody who isn't an owner it changes nothing.
    Refuses to remove the last owner."""
    membership = _held_for_owners(request, session, tenant_id, user_data["user_id"], member_user_id)
    user = session.get(User, member_user_id)
    if not owns(membership):
        return _member_read(user, membership, limit_of(session, membership))
    if other_owners(session, tenant_id, member_user_id) == 0:
        raise api_error("last_owner")
    membership.is_owner = False
    membership.access_ends_at = None  # left by a version that didn't know it
    keep_to(session, membership, None)
    _audit_tenant_event(
        request, session, user_data,
        action="member.owner_remove", tenant_id=tenant_id,
        target_type="user", target_id=str(member_user_id), target_label=user.username,
    )
    read = _member_read(user, membership, None)
    session.commit()
    return read


# ---------------------------------------------------------------------
# Service-account tokens
# ---------------------------------------------------------------------
# All token routes are admin-only and gated by `verify_jwt` (the router
# default), so an `ipmzt_` service-account token can never reach them:
# tokens cannot mint, list, or revoke tokens. The tenant comes from the URL
# path, like every other route in this file.
def _load_token(
    session: Session, tenant_id: UUID, token_id: UUID
) -> TenantToken | None:
    """Return the token row IFF it exists AND belongs to `tenant_id`.
    Cross-tenant ids resolve to None (treated as 404 by callers) so a token
    in tenant A can't be touched via tenant B's URL."""
    token = session.get(TenantToken, token_id)
    if token is None or token.tenant_id != tenant_id:
        return None
    return token


def _token_read(
    token: TenantToken, sites: Optional[SiteLimit], used_from: Optional[str] = None
) -> TenantTokenRead:
    read = TenantTokenRead.model_validate(token, from_attributes=True)
    return read.model_copy(update={"last_used_from": used_from, "sites": sites})


@router.post(
    "/api/tenants/{tenant_id}/tokens", status_code=201,
    response_model=TenantTokenCreated,
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def create_token(
    tenant_id: UUID,
    payload: TenantTokenCreate,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. Mint a new service-account token for this tenant. The
    role is manager|viewer (model-validated; admin is rejected). `sites` keeps
    it to some of the sites (#742), next to its `limits`. The token is returned
    here ONCE: only its hash is stored (#323)."""
    _require_admin(request, session, tenant_id, user_data["user_id"])

    limits = settle_limits(None, payload, can_write=payload.role != ROLE_VIEWER)
    sites = hold_choice(session, tenant_id, payload.role, payload.sites)
    value = generate_tenant_token()
    token = TenantToken(
        tenant_id=tenant_id,
        name=payload.name,
        role=payload.role,
        limits=limits,
        expires_at=payload.expires_at,
        token_hash=hash_api_token(value),
        hint=value[-4:],
        created_by=user_data["user_id"],
    )
    keep_to(session, token, sites)
    _audit_tenant_event(
        request, session, user_data,
        action="tenant_token.create", tenant_id=tenant_id,
        target_type="tenant_token", target_id=str(token.id),
        target_label=token.name,
        metadata={
            "role": token.role,
            **({"limits": limits} if limits else {}),
            **({"expires_at": token.expires_at.isoformat()} if token.expires_at else {}),
            **site_fields(session, sites),
        },
    )
    session.commit()
    session.refresh(token)
    return TenantTokenCreated(
        **_token_read(token, sites).model_dump(), token=value,
    )


@router.get(
    "/api/tenants/{tenant_id}/tokens",
    response_model=list[TenantTokenRead],
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def list_tokens(
    tenant_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. List this tenant's service-account tokens: name, role,
    hint and last use — never the token, which only the create response
    carries (#323)."""
    _require_admin(request, session, tenant_id, user_data["user_id"])
    rows = session.exec(
        select(TenantToken)
        .where(TenantToken.tenant_id == tenant_id)
        .order_by(TenantToken.created_at)
    ).all()
    used_from = token_addresses.last_used_from(session, rows)
    limits = limits_of(session, rows)
    return [_token_read(t, limits.get(t.id), used_from.get(t.id)) for t in rows]


@router.get(
    "/api/tenants/{tenant_id}/tokens/{token_id}/addresses",
    response_model=list[TokenAddressRead],
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def list_token_addresses(
    tenant_id: UUID,
    token_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. Which addresses a service token was used from (#688), the
    last call first: at most 50, kept as long as the audit log. `matches` are
    the workspace's records with that address."""
    _require_admin(request, session, tenant_id, user_data["user_id"])
    token = _load_token(session, tenant_id, token_id)
    if token is None:
        raise api_error("tenant_token_not_found")
    return token_addresses.addresses_of(session, token)


@router.patch(
    "/api/tenants/{tenant_id}/tokens/{token_id}",
    response_model=TenantTokenRead,
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def update_token(
    tenant_id: UUID,
    token_id: UUID,
    payload: TenantTokenUpdate,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. Rename and/or switch the role (manager<->viewer), and
    change what it reads and writes (#688; null = everything its role allows).
    A manager with limits that becomes a viewer keeps what it reads; a viewer
    that becomes a manager writes nothing until its limits say it. `expires_at`
    moves when it stops working (#741; null = never), and `sites`, set whole,
    the ones it is kept to (#742; null = all). The token value itself is
    immutable, and an expired token can only be deleted (409). 404 if the token
    is missing or belongs to another tenant."""
    _require_admin(request, session, tenant_id, user_data["user_id"])

    token = _load_token(session, tenant_id, token_id)
    if token is None:
        raise api_error("tenant_token_not_found")

    choosing = "sites" in payload.model_fields_set
    if choosing:
        sites = hold_choice(session, tenant_id, payload.role or token.role, payload.sites)
        # As it is now: another save may have chosen others meanwhile.
        hold_and_refresh(session, token)
    refuse_change_if_expired(token)
    previous_sites = limit_of(session, token)

    previous_role, previous_limits, previous_expiry = token.role, token.limits, token.expires_at
    token.limits = settle_limits(
        token.limits, payload, can_write=(payload.role or token.role) != ROLE_VIEWER
    )
    for key, value in payload.model_dump(exclude_unset=True, exclude={"limits", "sites"}).items():
        setattr(token, key, value)
    session.add(token)
    # A viewer token turned manager writes from then on: audited like its
    # creation and revocation (#471).
    if token.role != previous_role:
        _audit_tenant_event(
            request, session, user_data,
            action="tenant_token.update", tenant_id=tenant_id,
            target_type="tenant_token", target_id=str(token.id),
            target_label=token.name,
            metadata={"role": token.role, "previous_role": previous_role},
        )
    if token.limits != previous_limits:
        _audit_tenant_event(
            request, session, user_data,
            action="tenant_token.limits", tenant_id=tenant_id,
            target_type="tenant_token", target_id=str(token.id),
            target_label=token.name,
            metadata={"limits": token.limits, "previous_limits": previous_limits},
        )
    if token.expires_at != previous_expiry:
        _audit_tenant_event(
            request, session, user_data,
            action="tenant_token.expiry", tenant_id=tenant_id,
            target_type="tenant_token", target_id=str(token.id),
            target_label=token.name,
            metadata=expiry_change(token.expires_at, previous_expiry),
        )
    if not choosing:
        sites = previous_sites
    elif sites != previous_sites:
        keep_to(session, token, sites)
        _audit_tenant_event(
            request, session, user_data,
            action="tenant_token.sites", tenant_id=tenant_id,
            target_type="tenant_token", target_id=str(token.id),
            target_label=token.name,
            metadata=site_change(session, sites, previous_sites),
        )
    session.commit()
    session.refresh(token)
    return _token_read(token, sites, token_addresses.last_used_from(session, [token]).get(token.id))


@router.delete(
    "/api/tenants/{tenant_id}/tokens/{token_id}", tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def revoke_token(
    tenant_id: UUID,
    token_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. Revoke (delete) a service-account token. Rows the token
    created survive — the DB-level `ondelete=SET NULL` on
    `created_by_token_id` just clears the audit pointer. 404 if the token is
    missing or belongs to another tenant."""
    _require_admin(request, session, tenant_id, user_data["user_id"])

    token = _load_token(session, tenant_id, token_id)
    if token is None:
        raise api_error("tenant_token_not_found")

    _audit_tenant_event(
        request, session, user_data,
        action="tenant_token.revoke", tenant_id=tenant_id,
        target_type="tenant_token", target_id=str(token_id),
        target_label=token.name,
    )
    session.delete(token)
    session.commit()
    return {"message": "Token revoked"}


# ---------------------------------------------------------------------
# Audit log (read-only, admin-only)
# ---------------------------------------------------------------------
# verify_jwt-gated like every route here, so an `ipmzt_` service token can't
# read it. Returns this tenant's events PLUS the CALLER's own account-level
# events (tenant_id NULL) — their logins, password and token changes — and
# never another member's (#413): joining a workspace must not hand its
# admins the member's sign-in IPs and account history, which belong to no
# workspace and may predate the membership. A token kept to some workspaces
# (#741) gets the tenant's alone: the account's events are of none of them.
def _audit_scope(request: Request, tenant_id: UUID, caller_id: UUID):
    if request.state.token_workspaces is not None:
        return AuditEvent.tenant_id == tenant_id
    return or_(
        AuditEvent.tenant_id == tenant_id,
        and_(
            AuditEvent.tenant_id.is_(None),
            AuditEvent.actor_user_id == caller_id,
        ),
    )


@router.get("/api/tenants/{tenant_id}/audit", tags=["tenants"])
def list_audit(
    tenant_id: UUID,
    request: Request,
    category: Optional[str] = Query(default=None),
    action: Optional[str] = Query(default=None),
    actor_user_id: Optional[UUID] = Query(default=None),
    since: Optional[datetime] = datetime_query("Only the events at or after this time."),
    until: Optional[datetime] = datetime_query("Only the events at or before this time."),
    limit: int = Query(default=50, ge=1, le=200),
    # Bounded: past SQLite's 64-bit integer an OFFSET is a 500 (#419).
    offset: int = Query(default=0, ge=0, le=1_000_000_000),
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """Admin-only audit log for this tenant. Newest-first, paginated."""
    _require_admin(request, session, tenant_id, user_data["user_id"])

    conds = [_audit_scope(request, tenant_id, user_data["user_id"])]
    if category is not None:
        conds.append(AuditEvent.category == category)
    if action is not None:
        conds.append(AuditEvent.action == action)
    if actor_user_id is not None:
        conds.append(AuditEvent.actor_user_id == actor_user_id)
    if since is not None:
        conds.append(AuditEvent.created_at >= since)
    if until is not None:
        conds.append(AuditEvent.created_at <= until)

    total = session.exec(
        select(func.count()).select_from(AuditEvent).where(*conds)
    ).one()
    rows = session.exec(
        select(AuditEvent)
        .where(*conds)
        .order_by(AuditEvent.created_at.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return {
        "items": [
            AuditEventRead.model_validate(e, from_attributes=True) for e in rows
        ],
        "total": total,
    }


@router.get("/api/tenants/{tenant_id}/audit/actions", tags=["tenants"])
def list_audit_actions(
    tenant_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> list[str]:
    """Distinct `action` values in this tenant's audit scope — feeds the
    filter dropdown."""
    _require_admin(request, session, tenant_id, user_data["user_id"])
    rows = session.exec(
        select(AuditEvent.action)
        .where(_audit_scope(request, tenant_id, user_data["user_id"]))
        .distinct()
    ).all()
    return sorted(rows)
