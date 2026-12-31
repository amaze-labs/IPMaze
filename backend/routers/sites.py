from datetime import datetime, timedelta, timezone
from ipaddress import AddressValueError, IPv4Address
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy import and_
from sqlmodel import Session, delete as sql_delete, func, select

import site_access
from account_schedule import refuse_if_read_only
from api_errors import api_error, from_value_error
from db_lock import lock_row, lock_rows
from db_types import ids_in
from models import (
    next_site_color,
    ROLE_VIEWER,
    AgentReport,
    Network,
    NetworkAppliance,
    Site,
    SiteCreate,
    SitePublicIpUpdate,
    SiteRead,
    SiteSpeedtest,
    SiteSpeedtestRead,
    SiteUpdate,
    TenantMembership,
    current,
    split_public_address,
    validate_site_position,
)
from dependencies import (
    RequestContext,
    get_context,
    get_session,
    require_workspace_mfa,
    require_write,
)
from routers._bond_device import keep_bond_devices
from routers._cloud import refuse_cloud_in_use
from routers._public_addresses import addresses_by_site, hold_places, write_old_field
from routers._scope import owner_fields, scope_list, scoped_get
from openapi_contract import datetime_query

SPEEDTEST_RETENTION_DAYS = 30

router = APIRouter(dependencies=[Depends(get_context)])


# ---------------------------------------------------------------------
# Agent-path access control
# ---------------------------------------------------------------------
# The three agent endpoints below resolve the site from the URL and check
# accessibility against the caller's RequestContext directly, rather than
# via the header-driven `scoped_get`. The agent has no concept of tenants
# and never sends `X-Tenant-ID`, so a user-token caller is matched by
# ownership/membership; a service-account (ipmzt_) caller is matched by its
# bound tenant. This keeps the agent working after a site is moved into a
# tenant, and lets a tenant token report for that tenant's sites.
def _refuse_other_workspace(site: Site, ctx: RequestContext) -> None:
    """403 when the caller's token is kept to workspaces that aren't the
    site's (#741): with no `X-Tenant-ID`, nothing before this knew which one
    the call is about."""
    if ctx.kept is not None and not ctx.kept.allows(site.tenant_id):
        raise api_error("token_workspace_not_allowed")


def _in_reach(session: Session, site: Site, ctx: RequestContext, who=None) -> bool:
    """Whether a caller kept to some sites (#742) is kept to this one too:
    `who` is the membership found here, when the request named no workspace."""
    access = ctx.sites if who is None else site_access.access_of(session, who)
    return access is None or site.id in access.site_ids


def site_accessible(session: Session, site: Site, ctx: RequestContext) -> bool:
    # Service-account token: scoped to exactly its tenant's sites.
    if ctx.service_account_id is not None:
        return site.tenant_id is not None and site.tenant_id == ctx.tenant_id and _in_reach(session, site, ctx)
    # User caller: a personal site they own, OR a site in a tenant they
    # belong to (independent of any active X-Tenant-ID header).
    if site.tenant_id is None:
        if site.user_id != ctx.user_id:
            return False
        _refuse_other_workspace(site, ctx)
        return True
    membership = session.exec(
        select(TenantMembership).where(
            TenantMembership.tenant_id == site.tenant_id,
            TenantMembership.user_id == ctx.user_id,
            current(),
        )
    ).first()
    if membership is None or not _in_reach(session, site, ctx, membership):
        return False
    _refuse_other_workspace(site, ctx)
    # Found by membership, not through get_context's X-Tenant-ID branch:
    # the workspace's MFA policy has to be held here too (#451).
    require_workspace_mfa(
        session, site.tenant_id, ctx.user_id, signed_in_with=ctx.signed_in_with
    )
    return True


def require_site_writable(
    session: Session, site: Site, ctx: RequestContext
) -> None:
    """Write-path companion to `site_accessible` for the agent endpoints.

    `require_write(ctx)` alone is not enough here: the agent never sends
    `X-Tenant-ID`, so a tenant *viewer* calling with their personal-scope
    user token has ctx.role None and passes it. This helper resolves the
    caller's role against the SITE's own tenant instead. Raises 404 when
    the site isn't visible to the caller at all (same shape as the read
    path, no existence oracle), 403 when it is visible but the role on
    that tenant is read-only."""
    not_found = api_error("site_not_found")
    read_only = api_error("read_only_role")
    # Service-account token: bound to one tenant; its role rides on ctx.
    if ctx.service_account_id is not None:
        if site.tenant_id is None or site.tenant_id != ctx.tenant_id or not _in_reach(session, site, ctx):
            raise not_found
        if ctx.role == ROLE_VIEWER:
            raise read_only
        return
    # User caller, personal site: only the owner.
    if site.tenant_id is None:
        if site.user_id != ctx.user_id:
            raise not_found
        _refuse_other_workspace(site, ctx)
        return
    # User caller, tenant site: membership on THAT tenant, viewer rejected.
    membership = session.exec(
        select(TenantMembership).where(
            TenantMembership.tenant_id == site.tenant_id,
            TenantMembership.user_id == ctx.user_id,
            current(),
        )
    ).first()
    if membership is None or not _in_reach(session, site, ctx, membership):
        raise not_found
    _refuse_other_workspace(site, ctx)
    require_workspace_mfa(  # (#451)
        session, site.tenant_id, ctx.user_id, signed_in_with=ctx.signed_in_with
    )
    if membership.role == ROLE_VIEWER:
        raise read_only
    # Not checked in get_context either, which saw no workspace (#681).
    refuse_if_read_only(session, site.tenant_id)


def _scope_speedtests_to_site(stmt, site: Site):
    """Constrain a SiteSpeedtest query/delete to one site AND that site's
    tenant scope. Speedtest rows always share the parent site's tenant_id,
    so we filter on (site_id, the site's tenant_id) rather than the
    caller's user_id — the agent token's user may not be the site's
    original owner once the site lives in a tenant."""
    stmt = stmt.where(SiteSpeedtest.site_id == site.id)
    if site.tenant_id is None:
        return stmt.where(SiteSpeedtest.tenant_id.is_(None))
    return stmt.where(SiteSpeedtest.tenant_id == site.tenant_id)




def _read(session: Session, ctx: RequestContext, site: Site) -> SiteRead:
    """The row as the API reads it, with all the public addresses that come
    in there (#610)."""
    return SiteRead.model_validate(
        site, update={"public_addresses": addresses_by_site(session, ctx).get(site.id, [])}
    )


@router.post("/api/sites", status_code=201, response_model=SiteRead, tags=["sites"])
def create_site(
    site: SiteCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    if site.icon_emoji is not None and site.image_base64 is not None:
        raise api_error("site_look_conflict")
    data = site.model_dump(exclude={"public_subnet"})
    if data["color"] is None:
        data["color"] = next_site_color(session.exec(scope_list(select(Site.color), Site, ctx)).all())
    db_site = Site(**data, tenant_id=ctx.tenant_id, **owner_fields(ctx))
    session.add(db_site)
    session.flush()
    write_old_field(session, ctx, owner_fields(ctx), "public_subnet", site.public_subnet, site_id=db_site.id)
    session.commit()
    session.refresh(db_site)
    return _read(session, ctx, db_site)


@router.put("/api/sites/{site_id:uuid}", response_model=SiteRead, tags=["sites"])
def update_site(
    site_id: UUID,
    site: SiteUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    site_db = scoped_get(session, Site, site_id, ctx, "site_not_found")

    changes = site.model_dump(exclude_unset=True)
    public_subnet = changes.pop("public_subnet", None)
    if public_subnet:
        hold_places(session, [site_db.id], split_public_address(public_subnet) or ())
    # A site always has a colour: null means "leave it", like an omitted field.
    if changes.get("color", "") is None:
        changes.pop("color")
    # A site's look is the emoji OR the photo: setting one clears the
    # other, asking for both at once is a contradiction.
    new_emoji = changes.get("icon_emoji")
    new_image = changes.get("image_base64")
    if new_emoji is not None and new_image is not None:
        raise api_error("site_look_conflict")
    if new_emoji is not None:
        changes["image_base64"] = None
    elif new_image is not None:
        changes["icon_emoji"] = None
    # Both coordinates or neither, on the row as it would be stored (#572).
    if changes.keys() & {"latitude", "longitude"}:
        lock_row(session, Site, site_db.id)
        session.refresh(site_db)
        try:
            validate_site_position(
                changes.get("latitude", site_db.latitude), changes.get("longitude", site_db.longitude)
            )
        except ValueError as exc:
            raise from_value_error(exc) from exc

    if changes.get("cloud") is False:
        lock_row(session, Site, site_db.id, key_share=True)
        session.refresh(site_db)
        if site_db.cloud:
            refuse_cloud_in_use(session, site_db)

    for key, value in changes.items():
        setattr(site_db, key, value)

    session.add(site_db)
    session.flush()
    write_old_field(session, ctx, owner_fields(ctx), "public_subnet", public_subnet, site_id=site_db.id)
    session.commit()
    session.refresh(site_db)
    return _read(session, ctx, site_db)


def _latest_speedtests_by_site(
    session: Session, ctx: RequestContext, site_ids: list[UUID]
) -> dict[UUID, SiteSpeedtest]:
    """The most recent SiteSpeedtest of each site, picked by the database:
    the newest `measured_at` per site, joined back to its row (#467). It
    used to load every report of the listed sites and keep the first per
    site in Python — 30 days of history on every list and metrics scrape.
    Scoped the same way as the parent sites."""
    if not site_ids:
        return {}
    newest = (
        select(
            SiteSpeedtest.site_id.label("site_id"),
            func.max(SiteSpeedtest.measured_at).label("measured_at"),
        )
        .where(ids_in(session, SiteSpeedtest.site_id, site_ids))
        .group_by(SiteSpeedtest.site_id)
        .subquery()
    )
    stmt = scope_list(select(SiteSpeedtest), SiteSpeedtest, ctx).join(
        newest,
        and_(
            SiteSpeedtest.site_id == newest.c.site_id,
            SiteSpeedtest.measured_at == newest.c.measured_at,
        ),
    )
    latest: dict[UUID, SiteSpeedtest] = {}
    for st in session.exec(stmt).all():
        # Two reports at the very same instant: either is the latest.
        latest.setdefault(st.site_id, st)
    return latest


@router.get("/api/sites", response_model=list[SiteRead], tags=["sites"])
def read_sites(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    sites = session.exec(scope_list(select(Site), Site, ctx)).all()
    latest_by_site = _latest_speedtests_by_site(
        session, ctx, [s.id for s in sites]
    )
    addresses = addresses_by_site(session, ctx)
    return [
        {
            **site.model_dump(),
            "latest_speedtest": latest_by_site.get(site.id),
            "public_addresses": addresses.get(site.id, []),
        }
        for site in sites
    ]


@router.get("/api/sites/{site_id:uuid}", response_model=SiteRead, tags=["sites"])
def read_site(
    site_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    site_db = scoped_get(session, Site, site_id, ctx, "site_not_found")
    latest = _latest_speedtests_by_site(session, ctx, [site_db.id]).get(site_db.id)
    return {
        **site_db.model_dump(),
        "latest_speedtest": latest,
        "public_addresses": addresses_by_site(session, ctx).get(site_db.id, []),
    }


@router.delete("/api/sites/{site_id:uuid}", tags=["sites"])
def delete_site(
    site_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """DB-level cascade removes all child Networks and (transitively) Interfaces;
    a bond's device stays with the bond, without an address."""
    require_write(ctx)
    site_db = scoped_get(session, Site, site_id, ctx, "site_not_found")

    lock_row(session, Site, site_id)  # first, like whoever records a public address here (#610)
    lock_rows(session, Network, site_id=site_id)  # in order: a Wi-Fi's edit holds several too (#576)
    lock_rows(session, NetworkAppliance, site_id=site_id)  # then the appliances: an edit holds one before its addresses (#624)
    keep_bond_devices(session, session.exec(select(Network.id).where(Network.site_id == site_id)).all())
    session.delete(site_db)
    session.commit()
    return {"message": "Site deleted"}


@router.post(
    "/api/sites/{site_id}/agent/report",
    response_model=SiteSpeedtestRead,
    tags=["sites"],
)
def agent_report(
    site_id: UUID,
    report: AgentReport,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Single atomic call from the speedtest agent:
    - appends a new SiteSpeedtest row,
    - updates Site.current_public_ip + public_ip_updated_at (if provided),
    - prunes history older than SPEEDTEST_RETENTION_DAYS days.

    Writes a SiteSpeedtest row, so it requires write access on the site's
    own tenant: `require_site_writable` resolves the caller's membership
    there (a viewer is rejected even without an X-Tenant-ID header) on
    top of the scope-level `require_write`."""
    require_write(ctx)
    site = session.get(Site, site_id)
    if not site:
        raise api_error("site_not_found")
    require_site_writable(session, site, ctx)

    now = datetime.now(timezone.utc)

    # Append history. The row inherits the site's tenant_id so it stays in
    # the same scope as its parent site, and records the service-account
    # token that wrote it (NULL when a user reported).
    row = SiteSpeedtest(
        site_id=site.id,
        user_id=site.user_id,
        tenant_id=site.tenant_id,
        created_by_token_id=ctx.service_account_id,
        measured_at=now,
        download_mbps=report.download_mbps,
        upload_mbps=report.upload_mbps,
        ping_ms=report.ping_ms,
        server=report.server,
        isp=report.isp,
    )
    session.add(row)

    # Update site connectivity if the agent reported a public IP.
    if report.public_ip is not None:
        site.current_public_ip = report.public_ip
        site.public_ip_updated_at = now
        session.add(site)

    # Prune > retention. Bounds the table at ~720 rows per site on a
    # 1-hour interval. Scoped by site_id + the site's tenant_id (NOT the
    # caller's user_id) so it works regardless of who minted the token.
    cutoff = now - timedelta(days=SPEEDTEST_RETENTION_DAYS)
    prune = _scope_speedtests_to_site(sql_delete(SiteSpeedtest), site).where(
        SiteSpeedtest.measured_at < cutoff
    )
    session.exec(prune)

    session.commit()
    session.refresh(row)
    return row


@router.put(
    "/api/sites/{site_id}/public-ip",
    status_code=204,
    tags=["sites"],
)
def update_site_public_ip(
    site_id: UUID,
    payload: SitePublicIpUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Update only the site's current egress public IP. Lighter than
    /agent/report — doesn't touch the speedtest history. Designed for
    scheduled probes (cron / k8s CronJob) that only need to track IP
    changes. Mutates the site, so it requires write access on the site's
    own tenant; same `require_site_writable` check as /agent/report."""
    require_write(ctx)
    site = session.get(Site, site_id)
    if not site:
        raise api_error("site_not_found")
    require_site_writable(session, site, ctx)

    try:
        ip = str(IPv4Address(payload.public_ip.strip()))
    except (ValueError, AddressValueError):
        raise api_error("public_ip_invalid")

    site.current_public_ip = ip
    site.public_ip_updated_at = datetime.now(timezone.utc)
    session.add(site)
    session.commit()
    return Response(status_code=204)


@router.get(
    "/api/sites/{site_id}/speedtests",
    response_model=list[SiteSpeedtestRead],
    tags=["sites"],
)
def list_speedtests(
    site_id: UUID,
    limit: int = Query(default=500, ge=1, le=5000),
    since: Optional[datetime] = datetime_query("Only the speedtests at or after this time."),
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Returns the speedtest history for a site, newest first. Read-only,
    so any role (including a viewer tenant token) may call it; access to
    the site is resolved via `site_accessible`."""
    site = session.get(Site, site_id)
    if not site or not site_accessible(session, site, ctx):
        raise api_error("site_not_found")

    # Scoped by site_id + the site's tenant_id (see _scope_speedtests_to_site).
    stmt = _scope_speedtests_to_site(select(SiteSpeedtest), site)
    if since is not None:
        stmt = stmt.where(SiteSpeedtest.measured_at >= since)
    stmt = stmt.order_by(SiteSpeedtest.measured_at.desc()).limit(limit)
    return session.exec(stmt).all()
