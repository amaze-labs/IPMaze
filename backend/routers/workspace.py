"""
Personal-workspace lifecycle operations. What an account has is one column and
one rule (#735, `routers/_personal.py`): each change of it below is made with
the user's row held, in the transaction of the event that causes it.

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
    current,
    TenantRead,
    TenantToken,
    User,
    UserRead,
    Wifi,
)
from dependencies import get_session, require_workspace_mfa, verify_jwt, workspace_admin_session
from account_deletion import owned_by, refuse_if_scheduled
from account_schedule import tenant_read
from api_errors import api_error
from audit import record_audit, request_fields
from db_lock import hold_and_refresh, lock_row
from logging_config import get_logger
from routers._iface_wifi import hold_wifi_links
from routers._personal import (
    default_tenant_id, oldest_tenant_id, personal_workspace_exists, personal_workspace_is_empty,
)
from routers.users import _to_user_read
from token_workspaces import forget_personal

log = get_logger("workspace")

# OWNED_MODELS (defined next to the models themselves) is the full list of
# per-user-owned tables. Conversion moves a row between personal and tenant
# scope by flipping `tenant_id` on every one of them.

router = APIRouter(dependencies=[Depends(verify_jwt)], tags=["workspace"])


def _held_user(session: Session, user_data: dict) -> User:
    user = session.get(User, user_data["user_id"])
    if user is None:
        raise api_error("user_not_found")
    hold_and_refresh(session, user)
    return user


def _audit_personal(request: Request, session: Session, user: User, action: str) -> None:
    """Account-level security event (tenant_id NULL)."""
    record_audit(
        session,
        category="security",
        action=action,
        tenant_id=None,
        actor_user_id=user.id,
        actor_label=user.username,
        **request_fields(request),
    )
    request.state.audit_handled = True


@router.post(
    "/api/personal",
    response_model=UserRead,
    dependencies=[Depends(workspace_admin_session)],
)
def open_personal_workspace(
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Give the account a personal workspace, empty. One that has it already
    answers the same, unchanged. The default workspace stays what it is."""
    user = _held_user(session, user_data)
    if user.personal_workspace is not True:
        user.personal_workspace = True
        session.add(user)
        _audit_personal(request, session, user, "personal.open")
        session.commit()
        session.refresh(user)
    return _to_user_read(session, user)


@router.post(
    "/api/personal/close",
    response_model=UserRead,
    dependencies=[Depends(workspace_admin_session)],
)
def close_personal_workspace(
    request: Request,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Remove the personal workspace: only an empty one (409 otherwise), so
    nothing is deleted. From then on a request that names no tenant is a 409.
    Who is in no tenant may do it too, and waits for an invitation. A tenant
    becomes the default workspace when Personal was."""
    user = _held_user(session, user_data)
    if not personal_workspace_is_empty(session, user.id):
        raise api_error("personal_workspace_not_empty")
    if user.personal_workspace is not False:
        user.personal_workspace = False
        forget_personal(session, user.id)
        # A vault goes with its workspace: this one guards nothing (#351).
        user.wifi_vault = None
        if default_tenant_id(session, user) is None:
            user.default_tenant_id = oldest_tenant_id(session, user.id)
        session.add(user)
        _audit_personal(request, session, user, "personal.close")
        session.commit()
        session.refresh(user)
    return _to_user_read(session, user)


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
      Site → Network → Interface, Vip, SiteSpeedtest; SiteVpn (via site FKs);
             InLineDevice → InLineStep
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

    In one transaction: create the Tenant, make the caller its owner, and
    reassign every personal row (user_id == caller AND tenant_id IS NULL)
    into the tenant by stamping `tenant_id` (user_id is kept). The personal
    workspace goes away with it, and the tenant becomes the default one. 409
    when there is no personal workspace to convert.
    """
    user_id: UUID = user_data["user_id"]
    refuse_if_scheduled(session, user_id)  # holds the user until the commit
    owner = session.get(User, user_id)
    # Converted twice at once, the second waits above and stops here: it would
    # make a second tenant, and an empty one (#735).
    if not personal_workspace_exists(session, owner):
        raise api_error("personal_workspace_missing")

    tenant = Tenant(**payload.model_dump())
    session.add(tenant)
    session.flush()  # populate tenant.id before we reference it

    session.add(
        TenantMembership(
            tenant_id=tenant.id, user_id=user_id, role=ROLE_ADMIN, is_owner=True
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
    owner.personal_workspace = False
    # A token kept to Personal doesn't follow the data into the tenant (#741).
    forget_personal(session, user_id)
    owner.default_tenant_id = tenant.id
    # The Wi-Fi vault follows the passwords it encrypts (#351).
    if owner.wifi_vault is not None:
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


def _tenant_to_convert(request: Request, session: Session, tenant_id: UUID, user_id: UUID) -> Tenant:
    """The tenant, as the database has it now, if this user may convert it."""
    # The membership first: a workspace the caller isn't in and one that
    # doesn't exist get the same answer.
    membership = session.exec(
        select(TenantMembership)
        .where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
            current(),
        )
        .execution_options(populate_existing=True)
    ).first()
    if membership is None:
        raise api_error("not_a_member")
    if tenant_id not in owned_by(session, user_id):
        raise api_error("owner_required")
    tenant = session.get(Tenant, tenant_id, populate_existing=True)
    if tenant is None:  # deleted since
        raise api_error("tenant_not_found")
    require_workspace_mfa(  # #414
        session, tenant_id, user_id, signed_in_with=request.state.signed_in_with
    )
    return tenant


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

    Owners only (#738; checked explicitly against the path tenant_id — this route is
    verify_jwt-gated and never consults X-Tenant-ID). Requires the caller's
    personal workspace to be EMPTY first (409 otherwise), because every tenant
    row is about to become a personal row owned by the caller.

    In one transaction: reassign every row with `tenant_id == this tenant` to
    personal scope (tenant_id NULL, user_id = caller, created_by_token_id
    NULL), then delete all the tenant's tokens, all its memberships, and the
    tenant itself.

    Name/label collisions can no longer occur: per-scope uniqueness
    guarantees the tenant has no internal duplicates, and the empty-personal
    guard means nothing is there to clash with.
    """
    user_id: UUID = user_data["user_id"]

    # Before any lock: who may not do this gets the same answer whether the
    # workspace exists or not, without waiting for whoever is changing it.
    _tenant_to_convert(request, session, tenant_id, user_id)
    # The tenant, then the user: accepting an invitation and deleting an
    # account take the two in this order. What is decided from here on stays
    # true until the commit, so all of it is read again.
    lock_row(session, Tenant, tenant_id, key_share=True)
    refuse_if_scheduled(session, user_id)
    tenant = _tenant_to_convert(request, session, tenant_id, user_id)

    # Personal workspace must be empty — the tenant's rows are about to occupy
    # it, and mixing would risk silent unique-constraint collisions.
    if not personal_workspace_is_empty(session, user_id):
        raise api_error("personal_workspace_not_empty_convert")

    # Reassign every tenant row to the caller's personal scope. With the
    # guards above, no per-scope unique index can be violated here.
    hold_wifi_links(session, tenant_id=tenant_id)
    for model in OWNED_MODELS:
        session.exec(
            sql_update(model)
            .where(model.tenant_id == tenant_id)
            .values(tenant_id=None, user_id=user_id, created_by_token_id=None)
        )

    # The data now lives in Personal: the account has one, and lands there
    # (#735). The Wi-Fi vault follows the passwords it encrypts (#351):
    # Personal is empty, so a vault left there guards nothing and is replaced.
    owner = session.get(User, user_id)
    owner.personal_workspace = True
    owner.default_tenant_id = None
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
