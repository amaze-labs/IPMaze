"""
Personal-workspace lifecycle operations.

These endpoints are gated on `verify_jwt` (NOT `get_context`) on purpose: they
must ALWAYS target the caller's PERSONAL scope (rows with `tenant_id IS NULL`),
regardless of any `X-Tenant-ID` header the SPA may be sending because a tenant
is currently active. Tenant data is never touched here.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, Request
from sqlmodel import Session, select, update as sql_update

from models import (
    NETWORK_KIND_MESH,
    NETWORK_KIND_SITE,
    OWNED_MODELS,
    ROLE_ADMIN,
    Cluster,
    Host,
    Label,
    Network,
    Overlay,
    Page,
    Site,
    Tenant,
    TenantCreate,
    TenantMembership,
    TenantRead,
    TenantToken,
    User,
    Wifi,
)
from dependencies import get_session, require_workspace_mfa, verify_jwt, workspace_admin_session
from account_deletion import refuse_if_scheduled
from account_schedule import tenant_read
from api_errors import api_error
from audit import record_audit, request_fields
from logging_config import get_logger
from routers._iface_wifi import hold_wifi_links
from routers._personal import personal_workspace_is_empty

log = get_logger("workspace")

# OWNED_MODELS (defined next to the models themselves) is the full list of
# per-user-owned tables. Conversion moves a row between personal and tenant
# scope by flipping `tenant_id` on every one of them.

router = APIRouter(dependencies=[Depends(verify_jwt)], tags=["workspace"])


@router.delete(
    "/api/personal",
    dependencies=[Depends(workspace_admin_session)],
)
def delete_personal_workspace(
    request: Request,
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
      Wifi → clears network_wifi, appliance_wifi
      Cluster → sets Host/Vip.cluster_id NULL (moot — already deleted)
      Overlay → OverlayMember, OverlayRoute; its mesh Network (#343) has no
                Site to cascade from, so mesh networks are deleted after
      Page → nothing

    Everything runs in one transaction, so a failure leaves the DB untouched.
    """
    user_id: UUID = user_data["user_id"]

    # Each query is pinned to (user_id == caller AND tenant_id IS NULL) so a
    # stray X-Tenant-ID header can never widen the blast radius to tenant rows.
    hold_wifi_links(session, user_id=user_id, tenant_id=None)
    for model in (Host, Site, Label, Wifi, Cluster, Overlay, Page):
        rows = session.exec(
            select(model).where(
                model.user_id == user_id,
                model.tenant_id.is_(None),
            )
        ).all()
        for row in rows:
            session.delete(row)
    session.flush()
    for row in session.exec(
        select(Network).where(
            Network.user_id == user_id,
            Network.tenant_id.is_(None),
            Network.kind == NETWORK_KIND_MESH,
        )
    ).all():
        session.delete(row)
    # The Wi-Fi vault goes with the passwords it guarded (#351).
    owner = session.get(User, user_id)
    if owner is not None and owner.wifi_vault is not None:
        owner.wifi_vault = None
        session.add(owner)

    # Account-level security event (tenant_id NULL).
    record_audit(
        session,
        category="security",
        action="personal.delete",
        tenant_id=None,
        actor_user_id=user_id,
        actor_label=user_data["username"],
        **request_fields(request),
    )
    request.state.audit_handled = True

    session.commit()
    log.info("Personal workspace wiped for user_id=%s", user_id)
    return {"status": "ok", "deleted_scope": "personal"}


@router.post(
    "/api/personal/convert-to-tenant",
    status_code=201,
    response_model=TenantRead,
    dependencies=[Depends(workspace_admin_session)],
)
def convert_personal_to_tenant(
    payload: TenantCreate,
    request: Request,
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
    refuse_if_scheduled(session, user_id)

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
    hold_wifi_links(session, user_id=user_id, tenant_id=None)
    for model in OWNED_MODELS:
        session.exec(
            sql_update(model)
            .where(model.user_id == user_id, model.tenant_id.is_(None))
            .values(tenant_id=tenant.id)
        )
    # The Wi-Fi vault follows the passwords it encrypts (#351).
    owner = session.get(User, user_id)
    if owner is not None and owner.wifi_vault is not None:
        tenant.wifi_vault = owner.wifi_vault
        owner.wifi_vault = None
        session.add_all([tenant, owner])

    # Security event scoped to the NEW tenant.
    record_audit(
        session,
        category="security",
        action="workspace.convert_to_tenant",
        tenant_id=tenant.id,
        actor_user_id=user_id,
        actor_label=user_data["username"],
        target_type="tenant",
        target_id=str(tenant.id),
        target_label=tenant.name,
        **request_fields(request),
    )
    request.state.audit_handled = True

    session.commit()
    session.refresh(tenant)
    log.info(
        "Personal workspace converted to tenant id=%s by user_id=%s",
        tenant.id,
        user_id,
    )
    return tenant_read(session, tenant)


@router.post(
    "/api/tenants/{tenant_id}/convert-to-personal",
    dependencies=[Depends(workspace_admin_session)],
)
def convert_tenant_to_personal(
    tenant_id: UUID,
    request: Request,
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

    Name/label collisions can no longer occur: per-scope uniqueness
    guarantees the tenant has no internal duplicates, and the empty-personal
    guard means nothing is there to clash with. The one case the DB can't
    rename is subnets (a CIDR isn't auto-renamable and has no tenant index),
    so we pre-scan for in-tenant duplicate subnets (legacy data) and refuse
    with a clear 409 rather than failing mid-transaction.
    """
    user_id: UUID = user_data["user_id"]

    # The membership first: a workspace the caller isn't in and one that
    # doesn't exist get the same answer.
    membership = session.exec(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
        )
    ).first()
    if membership is None:
        raise api_error("not_a_member")
    if membership.role != ROLE_ADMIN:
        raise api_error("admin_required")
    tenant = session.get(Tenant, tenant_id)
    if tenant is None:  # deleted since
        raise api_error("tenant_not_found")
    require_workspace_mfa(  # #414
        session, tenant_id, user_id, signed_in_with=request.state.signed_in_with
    )

    # Personal workspace must be empty — the tenant's rows are about to occupy
    # it, and mixing would risk silent unique-constraint collisions.
    if not personal_workspace_is_empty(session, user_id):
        raise api_error("personal_workspace_not_empty_convert")

    # Subnet pre-scan: tenant subnet uniqueness is NOT DB-enforced (a CIDR
    # can't be auto-renamed), so legacy data may hold in-tenant duplicate
    # subnets. Collapsed into personal scope they'd hit
    # uq_network_personal_subnet. Detect up front and refuse with a clear
    # message instead of a generic mid-transaction 409.
    subnets = session.exec(
        select(Network.subnet).where(
            Network.tenant_id == tenant_id, Network.kind == NETWORK_KIND_SITE
        )
    ).all()
    dup_subnets = sorted({s for s in subnets if subnets.count(s) > 1})
    if dup_subnets:
        raise api_error("tenant_duplicate_subnets", subnets=", ".join(dup_subnets))

    # Reassign every tenant row to the caller's personal scope. With the
    # guards above, no per-scope unique index can be violated here.
    hold_wifi_links(session, tenant_id=tenant_id)
    for model in OWNED_MODELS:
        session.exec(
            sql_update(model)
            .where(model.tenant_id == tenant_id)
            .values(tenant_id=None, user_id=user_id, created_by_token_id=None)
        )

    # The data now lives in Personal, so it shows again (#294); hiding it
    # later is the user's own choice, once it is empty.
    owner = session.get(User, user_id)
    if owner is not None and owner.hide_personal_workspace:
        owner.hide_personal_workspace = False
        session.add(owner)
    # The Wi-Fi vault follows the passwords it encrypts (#351). Personal is
    # empty, so a vault left there guards nothing and is replaced.
    if owner is not None:
        owner.wifi_vault = tenant.wifi_vault
        session.add(owner)

    # Security event scoped to the tenant being dissolved. (The tenant row is
    # deleted in this same transaction; the CASCADE on audit_event.tenant_id
    # means this row is best-effort — recorded for symmetry with the other
    # lifecycle events.)
    record_audit(
        session,
        category="security",
        action="tenant.convert_to_personal",
        tenant_id=tenant_id,
        actor_user_id=user_id,
        actor_label=user_data["username"],
        target_type="tenant",
        target_id=str(tenant_id),
        target_label=tenant.name,
        **request_fields(request),
    )
    request.state.audit_handled = True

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
