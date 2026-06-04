"""
Personal-workspace lifecycle operations.

These endpoints are gated on `verify_jwt` (NOT `get_context`) on purpose: they
must ALWAYS target the caller's PERSONAL scope (rows with `tenant_id IS NULL`),
regardless of any `X-Tenant-ID` header the SPA may be sending because a tenant
is currently active. Tenant data is never touched here.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select, update as sql_update

from models import (
    ROLE_ADMIN,
    Cluster,
    Host,
    Interface,
    Label,
    Network,
    Site,
    SiteSpeedtest,
    SiteVpn,
    Tenant,
    TenantCreate,
    TenantMembership,
    TenantRead,
    TenantToken,
    Vip,
    Wifi,
)
from dependencies import get_session, verify_jwt
from logging_config import get_logger

log = get_logger("workspace")

# Every per-user-owned table that carries (user_id, tenant_id). Conversion
# moves a row between personal and tenant scope by flipping `tenant_id`.
OWNED_MODELS = (
    Site,
    Wifi,
    Network,
    Interface,
    Vip,
    Host,
    Label,
    Cluster,
    SiteVpn,
    SiteSpeedtest,
)

router = APIRouter(dependencies=[Depends(verify_jwt)], tags=["workspace"])


@router.delete("/api/personal")
def delete_personal_workspace(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Wipe the caller's PERSONAL data — every row they own with
    `tenant_id IS NULL`. Does NOT delete the user account, and does NOT touch
    any tenant the user belongs to (memberships or tenant-owned resources).

    Deletion order is cascade-safe; DB-level `ondelete` rules clean up the
    children we don't enumerate:
      Site → Network → Interface, Vip, SiteSpeedtest; SiteVpn (via site FKs)
      Host → Interface, HostLabel
      Label → HostLabel
      Wifi → sets Network.wifi_id NULL (moot — networks go via Site cascade)
      Cluster → sets Host/Vip.cluster_id NULL (moot — already deleted)

    Everything runs in one transaction, so a failure leaves the DB untouched.
    """
    user_id: UUID = user_data["user_id"]

    # Each query is pinned to (user_id == caller AND tenant_id IS NULL) so a
    # stray X-Tenant-ID header can never widen the blast radius to tenant rows.
    for model in (Host, Site, Label, Wifi, Cluster):
        rows = session.exec(
            select(model).where(
                model.user_id == user_id,
                model.tenant_id.is_(None),
            )
        ).all()
        for row in rows:
            session.delete(row)

    session.commit()
    log.info("Personal workspace wiped for user_id=%s", user_id)
    return {"status": "ok", "deleted_scope": "personal"}


@router.post("/api/personal/convert-to-tenant", response_model=TenantRead)
def convert_personal_to_tenant(
    payload: TenantCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Promote the caller's PERSONAL workspace into a new shared tenant.

    In one transaction: create the Tenant, make the caller its admin, and
    reassign every personal row (user_id == caller AND tenant_id IS NULL)
    into the tenant by stamping `tenant_id` (user_id is kept). Afterward the
    caller's personal workspace is empty and the data lives in the tenant.
    """
    user_id: UUID = user_data["user_id"]

    tenant = Tenant(**payload.model_dump())
    session.add(tenant)
    session.flush()  # populate tenant.id before we reference it

    session.add(
        TenantMembership(
            tenant_id=tenant.id, user_id=user_id, role=ROLE_ADMIN
        )
    )

    # Reassign personal rows. Pinned to (user_id == caller AND
    # tenant_id IS NULL) so a stray X-Tenant-ID header can't drag another
    # scope's rows in. Bulk UPDATE per table — no FK reshuffling, just the
    # scope column flips.
    for model in OWNED_MODELS:
        session.exec(
            sql_update(model)
            .where(model.user_id == user_id, model.tenant_id.is_(None))
            .values(tenant_id=tenant.id)
        )

    session.commit()
    session.refresh(tenant)
    log.info(
        "Personal workspace converted to tenant id=%s by user_id=%s",
        tenant.id,
        user_id,
    )
    return tenant


@router.post("/api/tenants/{tenant_id}/convert-to-personal")
def convert_tenant_to_personal(
    tenant_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Demote a tenant back into the caller's PERSONAL workspace.

    Admin-only (checked explicitly against the path tenant_id — this route is
    verify_jwt-gated and never consults X-Tenant-ID). Requires the caller's
    personal workspace to be EMPTY first (409 otherwise), because every tenant
    row is about to become a personal row owned by the caller.

    In one transaction: reassign every row with `tenant_id == this tenant` to
    personal scope (tenant_id NULL, user_id = caller, created_by_token_id
    NULL), then delete all the tenant's tokens, all its memberships, and the
    tenant itself.

    KNOWN RISK (v1): when a tenant had multiple members, their rows all
    collapse to user_id = caller. Per-user unique constraints
    (uq_*_user_*, e.g. two members each with a site named "home") can then
    collide, surfacing as a 409 from the global IntegrityError handler. We do
    NOT attempt rename-on-collision here — that's out of scope for v1.
    """
    user_id: UUID = user_data["user_id"]

    tenant = session.get(Tenant, tenant_id)
    if tenant is None:
        raise HTTPException(status_code=404, detail="Tenant not found")

    membership = session.exec(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
        )
    ).first()
    if membership is None or membership.role != ROLE_ADMIN:
        raise HTTPException(
            status_code=403, detail="This action requires the tenant admin role"
        )

    # Personal workspace must be empty — the tenant's rows are about to occupy
    # it, and mixing would risk silent unique-constraint collisions.
    for model in OWNED_MODELS:
        existing = session.exec(
            select(model.id).where(
                model.user_id == user_id, model.tenant_id.is_(None)
            )
        ).first()
        if existing is not None:
            raise HTTPException(
                status_code=409,
                detail="Empty your personal workspace before converting",
            )

    # Reassign every tenant row to the caller's personal scope. The
    # IntegrityError this may raise (cross-member unique collisions) is
    # translated to 409 by the global handler; the transaction rolls back.
    for model in OWNED_MODELS:
        session.exec(
            sql_update(model)
            .where(model.tenant_id == tenant_id)
            .values(tenant_id=None, user_id=user_id, created_by_token_id=None)
        )

    # Tear down the tenant: tokens, memberships, then the tenant row itself.
    for token in session.exec(
        select(TenantToken).where(TenantToken.tenant_id == tenant_id)
    ).all():
        session.delete(token)
    for m in session.exec(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id
        )
    ).all():
        session.delete(m)
    session.delete(tenant)

    session.commit()
    log.info(
        "Tenant id=%s converted to personal workspace of user_id=%s",
        tenant_id,
        user_id,
    )
    return {"status": "ok", "converted_to": "personal"}
