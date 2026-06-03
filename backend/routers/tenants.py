from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends
from sqlmodel import Session, select, func

from models import (
    ROLE_ADMIN,
    Tenant,
    TenantCreate,
    TenantRead,
    TenantUpdate,
    TenantMembership,
    TenantMemberRead,
    TenantWithRoleRead,
    MemberAddRequest,
    MemberRoleUpdate,
    User,
    normalize_email_address,
)
from dependencies import get_session, verify_jwt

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


# ---------------------------------------------------------------------
# Tenant CRUD
# ---------------------------------------------------------------------
@router.post("/api/tenants", response_model=TenantRead, tags=["tenants"])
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
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only for this tenant. Update name/description."""
    _require_admin(session, tenant_id, user_data["user_id"])
    tenant = session.get(Tenant, tenant_id)
    for key, value in update.model_dump(exclude_unset=True).items():
        setattr(tenant, key, value)
    session.add(tenant)
    session.commit()
    session.refresh(tenant)
    return tenant


@router.delete("/api/tenants/{tenant_id}", tags=["tenants"])
def delete_tenant(
    tenant_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Admin-only. The DB-level `ondelete=CASCADE` on tenant_id removes
    every membership and every resource owned by this tenant."""
    _require_admin(session, tenant_id, user_data["user_id"])
    tenant = session.get(Tenant, tenant_id)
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
        )
        for user, role in rows
    ]


@router.post(
    "/api/tenants/{tenant_id}/members",
    response_model=TenantMemberRead,
    tags=["tenants"],
)
def add_member(
    tenant_id: UUID,
    payload: MemberAddRequest,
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
        # whitespace match how emails are stored.
        try:
            normalized = normalize_email_address(identifier)
        except ValueError:
            normalized = None
        if normalized:
            user = session.exec(
                select(User).where(User.email == normalized)
            ).first()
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
    session.commit()
    return TenantMemberRead(
        user_id=user.id,
        username=user.username,
        full_name=user.full_name,
        email=user.email,
        role=payload.role,
    )


@router.patch(
    "/api/tenants/{tenant_id}/members/{member_user_id}",
    response_model=TenantMemberRead,
    tags=["tenants"],
)
def update_member_role(
    tenant_id: UUID,
    member_user_id: UUID,
    payload: MemberRoleUpdate,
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

    membership.role = payload.role
    session.add(membership)
    session.commit()
    session.refresh(membership)

    user = session.get(User, member_user_id)
    return TenantMemberRead(
        user_id=user.id,
        username=user.username,
        full_name=user.full_name,
        email=user.email,
        role=membership.role,
    )


@router.delete(
    "/api/tenants/{tenant_id}/members/{member_user_id}", tags=["tenants"]
)
def remove_member(
    tenant_id: UUID,
    member_user_id: UUID,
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

    session.delete(membership)
    session.commit()
    return {"message": "Member removed"}
