from datetime import datetime
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends, Query, Request
from sqlalchemy import and_, or_
from sqlmodel import Session, select, func

from models import (
    ROLE_ADMIN,
    AuditEvent,
    AuditEventRead,
    Tenant,
    TenantCreate,
    TenantRead,
    TenantUpdate,
    TenantMembership,
    TenantMemberRead,
    TenantWithRoleRead,
    TenantToken,
    TenantTokenCreate,
    TenantTokenCreated,
    TenantTokenRead,
    TenantTokenUpdate,
    MemberAddRequest,
    MemberRoleUpdate,
    User,
    build_gravatar_url,
    normalize_email_address,
)
from dependencies import (
    generate_tenant_token,
    get_session,
    hash_api_token,
    verify_jwt,
    workspace_admin_session,
)
from audit import record_audit, request_fields

# Every endpoint requires an authenticated caller. Note: tenant-management
# routes resolve the tenant from the URL PATH and explicitly do NOT consult
# the `X-Tenant-ID` header (that header drives resource scoping elsewhere).
# Membership / admin checks therefore go through the local helpers below,
# NOT through `get_context` / `require_admin` (which read the header).
router = APIRouter(dependencies=[Depends(verify_jwt)])


# ---------------------------------------------------------------------
# Local membership helpers — PATH-scoped, header-independent
# ---------------------------------------------------------------------
def _load_membership(
    session: Session, tenant_id: UUID, user_id: UUID
) -> TenantMembership | None:
    """Return the caller's membership row for `tenant_id`, or None."""
    return session.exec(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
        )
    ).first()


def _require_member(
    session: Session, tenant_id: UUID, user_id: UUID
) -> TenantMembership:
    """Resolve the tenant (404 if missing) and the caller's membership
    (403 if not a member). Returns the membership."""
    if not session.get(Tenant, tenant_id):
        raise HTTPException(status_code=404, detail="Tenant not found")
    membership = _load_membership(session, tenant_id, user_id)
    if membership is None:
        raise HTTPException(
            status_code=403, detail="You are not a member of this tenant"
        )
    return membership


def _require_admin(
    session: Session, tenant_id: UUID, user_id: UUID
) -> TenantMembership:
    """Like `_require_member`, but additionally require the admin role."""
    membership = _require_member(session, tenant_id, user_id)
    if membership.role != ROLE_ADMIN:
        raise HTTPException(
            status_code=403, detail="This action requires the tenant admin role"
        )
    return membership


def _count_admins(session: Session, tenant_id: UUID) -> int:
    """Number of admin memberships in this tenant. Used by the last-admin
    guard so a tenant can never be left with zero admins."""
    return session.exec(
        select(func.count())
        .select_from(TenantMembership)
        .where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.role == ROLE_ADMIN,
        )
    ).one()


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
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Any authenticated user can create a tenant. The creator is added as
    its first member with the admin role."""
    db_tenant = Tenant(**tenant.model_dump())
    session.add(db_tenant)
    session.flush()  # populate db_tenant.id before building the membership
    session.add(
        TenantMembership(
            tenant_id=db_tenant.id,
            user_id=user_data["user_id"],
            role=ROLE_ADMIN,
        )
    )
    session.commit()
    session.refresh(db_tenant)
    return db_tenant


@router.get(
    "/api/tenants",
    response_model=list[TenantWithRoleRead],
    tags=["tenants"],
)
def list_my_tenants(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Tenants the caller belongs to, each annotated with the caller's role.
    Feeds the tenant switcher in the SPA."""
    rows = session.exec(
        select(Tenant, TenantMembership.role)
        .join(TenantMembership, TenantMembership.tenant_id == Tenant.id)
        .where(TenantMembership.user_id == user_data["user_id"])
    ).all()
    return [
        TenantWithRoleRead(**tenant.model_dump(), role=role)
        for tenant, role in rows
    ]


@router.get(
    "/api/tenants/{tenant_id}", response_model=TenantRead, tags=["tenants"]
)
def read_tenant(
    tenant_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    tenant = session.get(Tenant, tenant_id)
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    if _load_membership(session, tenant_id, user_data["user_id"]) is None:
        raise HTTPException(
            status_code=403, detail="You are not a member of this tenant"
        )
    return tenant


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
    _require_admin(session, tenant_id, user_data["user_id"])
    tenant = session.get(Tenant, tenant_id)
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
    return tenant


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
    """Admin-only. The DB-level `ondelete=CASCADE` on tenant_id removes
    every membership and every resource owned by this tenant."""
    _require_admin(session, tenant_id, user_data["user_id"])
    tenant = session.get(Tenant, tenant_id)
    _audit_tenant_event(
        request, session, user_data,
        action="tenant.delete", tenant_id=tenant_id,
        target_type="tenant", target_id=str(tenant_id), target_label=tenant.name,
    )
    session.delete(tenant)
    session.commit()
    return {"message": "Tenant deleted"}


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
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Any member can list the tenant's members."""
    _require_member(session, tenant_id, user_data["user_id"])
    rows = session.exec(
        select(User, TenantMembership.role)
        .join(TenantMembership, TenantMembership.user_id == User.id)
        .where(TenantMembership.tenant_id == tenant_id)
    ).all()
    return [
        TenantMemberRead(
            user_id=user.id,
            username=user.username,
            full_name=user.full_name,
            email=user.email,
            role=role,
            avatar_base64=user.avatar_base64,
            gravatar_url=build_gravatar_url(user.email),
        )
        for user, role in rows
    ]


@router.post(
    "/api/tenants/{tenant_id}/members", status_code=201,
    response_model=TenantMemberRead,
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def add_member(
    tenant_id: UUID,
    payload: MemberAddRequest,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. Resolve `identifier` to an existing user by exact
    username OR normalized email, then create their membership."""
    _require_admin(session, tenant_id, user_data["user_id"])

    identifier = payload.identifier.strip()
    user = session.exec(
        select(User).where(User.username == identifier)
    ).first()
    if user is None:
        # Fall back to an email lookup. Normalize first so casing /
        # whitespace match how emails are stored. Email is neither
        # verified nor unique, so an ambiguous match must NOT silently
        # pick one account — the admin could grant tenant access to a
        # stranger who registered the same address first.
        try:
            normalized = normalize_email_address(identifier)
        except ValueError:
            normalized = None
        if normalized:
            matches = session.exec(
                select(User).where(User.email == normalized).limit(2)
            ).all()
            if len(matches) > 1:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        "Multiple accounts share this email; "
                        "use the username."
                    ),
                )
            user = matches[0] if matches else None
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")

    if _load_membership(session, tenant_id, user.id) is not None:
        raise HTTPException(
            status_code=409, detail="User is already a member of this tenant"
        )

    membership = TenantMembership(
        tenant_id=tenant_id, user_id=user.id, role=payload.role
    )
    session.add(membership)
    _audit_tenant_event(
        request, session, user_data,
        action="member.add", tenant_id=tenant_id,
        target_type="user", target_id=str(user.id), target_label=user.username,
        metadata={"role": payload.role},
    )
    session.commit()
    return TenantMemberRead(
        user_id=user.id,
        username=user.username,
        full_name=user.full_name,
        email=user.email,
        role=payload.role,
        avatar_base64=user.avatar_base64,
        gravatar_url=build_gravatar_url(user.email),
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
    payload: MemberRoleUpdate,
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. Change a member's role. Refuses to demote the last
    admin so a tenant always keeps at least one."""
    _require_admin(session, tenant_id, user_data["user_id"])

    membership = _load_membership(session, tenant_id, member_user_id)
    if membership is None:
        raise HTTPException(status_code=404, detail="Member not found")

    if (
        membership.role == ROLE_ADMIN
        and payload.role != ROLE_ADMIN
        and _count_admins(session, tenant_id) <= 1
    ):
        raise HTTPException(
            status_code=409,
            detail="A tenant must keep at least one admin",
        )

    old_role = membership.role
    membership.role = payload.role
    session.add(membership)

    user = session.get(User, member_user_id)
    _audit_tenant_event(
        request, session, user_data,
        action="member.role_change", tenant_id=tenant_id,
        target_type="user", target_id=str(member_user_id),
        target_label=user.username if user else None,
        metadata={"old_role": old_role, "new_role": payload.role},
    )

    session.commit()
    session.refresh(membership)
    return TenantMemberRead(
        user_id=user.id,
        username=user.username,
        full_name=user.full_name,
        email=user.email,
        role=membership.role,
        avatar_base64=user.avatar_base64,
        gravatar_url=build_gravatar_url(user.email),
    )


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
    """Admin-only, OR a member removing themselves ("leave"). Refuses to
    remove the last admin."""
    caller_id = user_data["user_id"]
    is_self = member_user_id == caller_id
    if is_self:
        # Self-removal: the caller only needs to be a member.
        _require_member(session, tenant_id, caller_id)
    else:
        _require_admin(session, tenant_id, caller_id)

    membership = _load_membership(session, tenant_id, member_user_id)
    if membership is None:
        raise HTTPException(status_code=404, detail="Member not found")

    if membership.role == ROLE_ADMIN and _count_admins(session, tenant_id) <= 1:
        raise HTTPException(
            status_code=409,
            detail="A tenant must keep at least one admin",
        )

    removed_role = membership.role
    removed_user = session.get(User, member_user_id)
    session.delete(membership)
    _audit_tenant_event(
        request, session, user_data,
        action="member.remove", tenant_id=tenant_id,
        target_type="user", target_id=str(member_user_id),
        target_label=removed_user.username if removed_user else None,
        metadata={"role": removed_role, "self": is_self},
    )
    session.commit()
    return {"message": "Member removed"}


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
    role is manager|viewer (model-validated; admin is rejected). The token
    is returned here ONCE: only its hash is stored (#323)."""
    _require_admin(session, tenant_id, user_data["user_id"])

    value = generate_tenant_token()
    token = TenantToken(
        tenant_id=tenant_id,
        name=payload.name,
        role=payload.role,
        token_hash=hash_api_token(value),
        hint=value[-4:],
        created_by=user_data["user_id"],
    )
    session.add(token)
    session.flush()  # populate token.id for the audit row
    _audit_tenant_event(
        request, session, user_data,
        action="tenant_token.create", tenant_id=tenant_id,
        target_type="tenant_token", target_id=str(token.id),
        target_label=token.name, metadata={"role": token.role},
    )
    session.commit()
    session.refresh(token)
    return TenantTokenCreated(
        **TenantTokenRead.model_validate(token, from_attributes=True).model_dump(),
        token=value,
    )


@router.get(
    "/api/tenants/{tenant_id}/tokens",
    response_model=list[TenantTokenRead],
    tags=["tenants"],
    dependencies=[Depends(workspace_admin_session)],
)
def list_tokens(
    tenant_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. List this tenant's service-account tokens: name, role,
    hint and last use — never the token, which only the create response
    carries (#323)."""
    _require_admin(session, tenant_id, user_data["user_id"])
    return session.exec(
        select(TenantToken)
        .where(TenantToken.tenant_id == tenant_id)
        .order_by(TenantToken.created_at)
    ).all()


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
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. Rename and/or switch the role (manager<->viewer). The
    token value itself is immutable. 404 if the token is missing or belongs
    to another tenant."""
    _require_admin(session, tenant_id, user_data["user_id"])

    token = _load_token(session, tenant_id, token_id)
    if token is None:
        raise HTTPException(status_code=404, detail="Token not found")

    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(token, key, value)
    session.add(token)
    session.commit()
    session.refresh(token)
    return token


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
    _require_admin(session, tenant_id, user_data["user_id"])

    token = _load_token(session, tenant_id, token_id)
    if token is None:
        raise HTTPException(status_code=404, detail="Token not found")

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
# read it. Returns this tenant's events PLUS account-level events
# (tenant_id NULL) authored by one of the tenant's members — so an admin can
# see, e.g., a member's login from inside the tenant.
def _audit_scope(session: Session, tenant_id: UUID):
    member_ids = session.exec(
        select(TenantMembership.user_id).where(
            TenantMembership.tenant_id == tenant_id
        )
    ).all()
    return or_(
        AuditEvent.tenant_id == tenant_id,
        and_(
            AuditEvent.tenant_id.is_(None),
            AuditEvent.actor_user_id.in_(member_ids),
        ),
    )


@router.get("/api/tenants/{tenant_id}/audit", tags=["tenants"])
def list_audit(
    tenant_id: UUID,
    category: Optional[str] = Query(default=None),
    action: Optional[str] = Query(default=None),
    actor_user_id: Optional[UUID] = Query(default=None),
    since: Optional[datetime] = Query(default=None),
    until: Optional[datetime] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> dict:
    """Admin-only audit log for this tenant. Newest-first, paginated."""
    _require_admin(session, tenant_id, user_data["user_id"])

    conds = [_audit_scope(session, tenant_id)]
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
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
) -> list[str]:
    """Distinct `action` values in this tenant's audit scope — feeds the
    filter dropdown."""
    _require_admin(session, tenant_id, user_data["user_id"])
    rows = session.exec(
        select(AuditEvent.action)
        .where(_audit_scope(session, tenant_id))
        .distinct()
    ).all()
    return sorted(rows)
