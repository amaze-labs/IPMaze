from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, HTTPException, Depends, Query
from sqlmodel import Session, select, delete as sql_delete

from models import (
    AgentReport,
    Site,
    SiteCreate,
    SiteRead,
    SiteSpeedtest,
    SiteSpeedtestRead,
    SiteUpdate,
)
from dependencies import get_session, verify_jwt

SPEEDTEST_RETENTION_DAYS = 30

router = APIRouter(dependencies=[Depends(verify_jwt)])


@router.post("/api/sites", response_model=SiteRead, tags=["sites"])
def create_site(
    site: SiteCreate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    db_site = Site(**site.model_dump(), user_id=user_data["user_id"])
    session.add(db_site)
    session.commit()
    session.refresh(db_site)
    return db_site


@router.put("/api/sites/{site_id}", response_model=SiteRead, tags=["sites"])
def update_site(
    site_id: UUID,
    site: SiteUpdate,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

    for key, value in site.model_dump(exclude_unset=True).items():
        setattr(site_db, key, value)

    session.add(site_db)
    session.commit()
    session.refresh(site_db)
    return site_db


@router.get("/api/sites", response_model=list[SiteRead], tags=["sites"])
def read_sites(
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    statement = select(Site).where(Site.user_id == user_data["user_id"])
    return session.exec(statement).all()


@router.get("/api/sites/{site_id}", response_model=SiteRead, tags=["sites"])
def read_site(
    site_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return site_db


@router.delete("/api/sites/{site_id}", tags=["sites"])
def delete_site(
    site_id: UUID,
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """DB-level cascade removes all child Networks and (transitively) Interfaces."""
    site_db = session.get(Site, site_id)
    if not site_db:
        raise HTTPException(status_code=404, detail="Site not found")
    if site_db.user_id != user_data["user_id"]:
        raise HTTPException(status_code=403, detail="Forbidden")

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
    user_data: dict = Depends(verify_jwt),
):
    """Single atomic call from the speedtest agent:
    - appends a new SiteSpeedtest row,
    - updates Site.current_public_ip + public_ip_updated_at (if provided),
    - prunes history older than SPEEDTEST_RETENTION_DAYS days."""
    site = session.get(Site, site_id)
    if not site or site.user_id != user_data["user_id"]:
        raise HTTPException(status_code=404, detail="Site not found")

    now = datetime.now(timezone.utc)

    # Append history
    row = SiteSpeedtest(
        site_id=site.id,
        user_id=site.user_id,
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
    # 1-hour interval — enough for a month of trend graphs, small
    # enough that the SQLite file doesn't grow unbounded.
    cutoff = now - timedelta(days=SPEEDTEST_RETENTION_DAYS)
    session.exec(
        sql_delete(SiteSpeedtest).where(
            SiteSpeedtest.site_id == site.id,
            SiteSpeedtest.measured_at < cutoff,
        )
    )

    session.commit()
    session.refresh(row)
    return row


@router.get(
    "/api/sites/{site_id}/speedtests",
    response_model=list[SiteSpeedtestRead],
    tags=["sites"],
)
def list_speedtests(
    site_id: UUID,
    limit: int = Query(default=500, ge=1, le=5000),
    since: Optional[datetime] = Query(default=None),
    session: Session = Depends(get_session),
    user_data: dict = Depends(verify_jwt),
):
    """Returns the speedtest history for a site, newest first."""
    site = session.get(Site, site_id)
    if not site or site.user_id != user_data["user_id"]:
        raise HTTPException(status_code=404, detail="Site not found")

    stmt = select(SiteSpeedtest).where(SiteSpeedtest.site_id == site_id)
    if since is not None:
        stmt = stmt.where(SiteSpeedtest.measured_at >= since)
    stmt = stmt.order_by(SiteSpeedtest.measured_at.desc()).limit(limit)
    return session.exec(stmt).all()
