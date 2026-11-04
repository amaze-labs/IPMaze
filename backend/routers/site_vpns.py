"""
CRUD on SiteVpn — a symmetric site-to-site VPN tunnel.

One record represents ONE tunnel and stores both endpoints (site_a/ip_a
and site_b/ip_b). It is intentionally symmetric: there's no "owner" side
and the same record appears in both sites' detail views, which avoids
the need to keep two half-records in sync.

Endpoints (`ip_a`, `ip_b`) accept any IP — public OR private — and FQDNs,
because real-world setups span IPSec on public IPs, WireGuard on
private transit IPs, and DDNS hostnames. Validation lives in the model.
"""

from uuid import UUID

from fastapi import APIRouter, Depends
from sqlmodel import Session, select
from sqlalchemy import or_

from api_errors import api_error
from dependencies import get_session, get_context, require_write, RequestContext
from models import Site, SiteVpn, SiteVpnCreate, SiteVpnRead, SiteVpnUpdate
from routers._scope import ctx_owns, owner_fields, scope_list, scoped_get


def _site_ref(session: Session, site_id: UUID, ctx: RequestContext) -> None:
    """404 naming the id when a VPN end is not a site in the caller's scope."""
    site = session.get(Site, site_id)
    if site is None or not ctx_owns(site, ctx):
        raise api_error("site_ref_not_found", site_id=site_id)


router = APIRouter(dependencies=[Depends(get_context)])


# ---------------------------------------------------------------------------
#  CRUD
# ---------------------------------------------------------------------------

@router.post(
    "/api/site-vpns", status_code=201, response_model=SiteVpnRead, tags=["site-vpns"]
)
def create_site_vpn(
    vpn: SiteVpnCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    _site_ref(session, vpn.site_a_id, ctx)
    _site_ref(session, vpn.site_b_id, ctx)

    row = SiteVpn(
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
        site_a_id=vpn.site_a_id,
        site_b_id=vpn.site_b_id,
        ip_a=vpn.ip_a,
        ip_b=vpn.ip_b,
    )
    session.add(row)
    session.commit()
    session.refresh(row)
    return row


@router.put(
    "/api/site-vpns/{vpn_id}",
    response_model=SiteVpnRead,
    tags=["site-vpns"],
)
def update_site_vpn(
    vpn_id: UUID,
    vpn: SiteVpnUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = scoped_get(session, SiteVpn, vpn_id, ctx, "site_vpn_not_found")

    update_data = vpn.model_dump(exclude_unset=True)

    # If either side is being changed, re-validate scope and the
    # "two distinct sites" invariant on the resulting pair.
    new_a = update_data.get("site_a_id", row.site_a_id)
    new_b = update_data.get("site_b_id", row.site_b_id)
    if new_a == new_b:
        raise api_error("vpn_same_site")
    if "site_a_id" in update_data:
        _site_ref(session, new_a, ctx)
    if "site_b_id" in update_data:
        _site_ref(session, new_b, ctx)

    for key, value in update_data.items():
        setattr(row, key, value)

    session.add(row)
    session.commit()
    session.refresh(row)
    return row


@router.get(
    "/api/site-vpns", response_model=list[SiteVpnRead], tags=["site-vpns"]
)
def read_site_vpns(
    site_id: UUID | None = None,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """List VPNs. When `site_id` is provided, return only tunnels where
    that site is either end (A or B)."""
    stmt = scope_list(select(SiteVpn), SiteVpn, ctx)
    if site_id is not None:
        stmt = stmt.where(
            or_(SiteVpn.site_a_id == site_id, SiteVpn.site_b_id == site_id)
        )
    return session.exec(stmt).all()


@router.get(
    "/api/site-vpns/{vpn_id}",
    response_model=SiteVpnRead,
    tags=["site-vpns"],
)
def read_site_vpn(
    vpn_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return scoped_get(session, SiteVpn, vpn_id, ctx, "site_vpn_not_found")


@router.delete("/api/site-vpns/{vpn_id}", tags=["site-vpns"])
def delete_site_vpn(
    vpn_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = scoped_get(session, SiteVpn, vpn_id, ctx, "site_vpn_not_found")

    session.delete(row)
    session.commit()
    return {"message": "VPN deleted"}
