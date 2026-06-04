"""
Personal-workspace lifecycle operations.

These endpoints are gated on `verify_jwt` (NOT `get_context`) on purpose: they
must ALWAYS target the caller's PERSONAL scope (rows with `tenant_id IS NULL`),
regardless of any `X-Tenant-ID` header the SPA may be sending because a tenant
is currently active. Tenant data is never touched here.
"""

from uuid import UUID

from fastapi import APIRouter, Depends
from sqlmodel import Session, select

from models import Cluster, Host, Label, Site, Wifi
from dependencies import get_session, verify_jwt
from logging_config import get_logger

log = get_logger("workspace")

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
