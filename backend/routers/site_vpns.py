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

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select
from sqlalchemy import or_

from dependencies import get_session, verify_jwt
from models import Site, SiteVpn, SiteVpnCreate, SiteVpnRead, SiteVpnUpdate

router = APIRouter(dependencies=[Depends(verify_jwt)])


# ---------------------------------------------------------------------------
#  Helpers
# ---------------------------------------------------------------------------

def _check_site_ownership(
    session: Session, site_id: UUID, user_id: UUID
) -> None:
    """Confirm the site exists and belongs to the calling user."""
    site = session.get(Site, site_id)
    if not site:
        raise HTTPException(status_code=404, detail=f"Site {site_id} not found")
    if site.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")


# ---------------------------------------------------------------------------
#  CRUD
# ---------------------------------------------------------------------------

@router.post(
    "/api/site-vpns", response_model=SiteVpnRead, tags=["site-vpns"]
)
def create_site_vpn(
    vpn: SiteVpnCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    _check_site_ownership(session, vpn.site_a_id, user_id)
    _check_site_ownership(session, vpn.site_b_id, user_id)

    row = SiteVpn(
        user_id=user_id,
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
    user_data: dict = Depends(verify_jwt),
):
    user_id = user_data["user_id"]
    row = session.get(SiteVpn, vpn_id)
    if not row:
        raise HTTPException(status_code=404, detail="VPN not found")
    if row.user_id != user_id:
        raise HTTPException(status_code=403, detail="Forbidden")

    update_data = vpn.model_dump(exclude_unset=True)

    # If either side is being changed, re-validate ownership and the
    # "two distinct sites" invariant on the resulting pair.
    new_a = update_data.get("site_a_id", row.site_a_id)
    new_b = update_data.get("site_b_id", row.site_b_id)
    if new_a == new_b:
        raise HTTPException(
            status_code=422,
            detail="A VPN must connect two different sites",
        )
    if "site_a_id" in update_data:
        _check_site_ownership(session, new_a, user_id)
    if "site_b_id" in update_data:
        _check_site_ownership(session, new_b, user_id)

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
    user_data: dict = Depends(verify_jwt),
):
    """List VPNs. When `site_id` is provided, return only tunnels where
    that site is either end (A or B)."""
    user_id = user_data["user_id"]
    stmt = select(SiteVpn).where(SiteVpn.user_id == user_id)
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
    user_data: dict = Depends(verify_jwt),
):
    row = session.get(SiteVpn, vpn_id)
    if not row:
        raise HTTPException(status_code=404, detail="VPN not found")
    if row.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return row


@router.delete("/api/site-vpns/{vpn_id}", tags=["site-vpns"])
def delete_site_vpn(
    vpn_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    row = session.get(SiteVpn, vpn_id)
    if not row:
        raise HTTPException(status_code=404, detail="VPN not found")
    if row.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    session.delete(row)
    session.commit()
    return {"message": "VPN deleted"}
