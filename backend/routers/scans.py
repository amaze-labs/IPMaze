"""What a network scan found (#595). An integration reports what answered on
a network; nothing it says changes a record."""
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from sqlmodel import Session, delete as sql_delete, select

from api_errors import api_error
from db_lock import lock_row
from dependencies import RequestContext, get_context, get_session, require_write
from models import Network, NetworkScan, NetworkScanAnswer, NetworkScanIgnore, ScanReport, Site
from routers.sites import require_site_writable

router = APIRouter(dependencies=[Depends(get_context)])


@router.post("/api/sites/{site_id}/agent/scan", status_code=204, tags=["networks"])
def agent_scan(
    site_id: UUID,
    report: ScanReport,
    request: Request,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
) -> None:
    """What answered on one network of the site, found by its `subnet`. Takes
    the place of that network's last scan, whoever sent it, and changes no
    record. The answer is empty: how much of it is already recorded would tell
    what is."""
    require_write(ctx)
    site = session.get(Site, site_id)
    if not site:
        raise api_error("site_not_found")
    require_site_writable(session, site, ctx)

    here = (Network.site_id == site_id, Network.subnet == report.subnet)
    found = session.exec(select(Network.id).where(*here)).all()
    if len(found) > 1:
        raise api_error("scan_network_ambiguous", subnet=report.subnet)
    if found:
        # Two reports at once: one whole scan is left, never half of each.
        lock_row(session, Network, found[0])
    network = session.exec(select(Network).where(Network.id.in_(found), *here)).first()
    if network is None:  # or deleted, moved or given another subnet meanwhile
        raise api_error("scan_network_not_found", subnet=report.subnet)

    now = datetime.now(timezone.utc)
    session.exec(sql_delete(NetworkScanAnswer).where(NetworkScanAnswer.network_id == network.id))
    session.exec(sql_delete(NetworkScan).where(NetworkScan.network_id == network.id))
    session.add(NetworkScan(
        network_id=network.id, method=report.method, scanned_at=now, interval_seconds=report.interval_seconds,
        excluded=report.excluded, created_by_token_id=ctx.service_account_id,
    ))
    session.add_all(
        NetworkScanAnswer(network_id=network.id, **answer.model_dump()) for answer in report.answers
    )
    _seen_again(session, network.id, report, now)
    session.commit()
    # One line per network and hour would bury what people did in the
    # workspace's log. A refused report is still in it.
    request.state.audit_handled = True


def _seen_again(session: Session, network_id: UUID, report: ScanReport, now: datetime) -> None:
    """Where and when the ignored devices were last seen."""
    # (address, vendor) by address and by MAC; of a MAC on several, the first.
    at: dict[str, tuple[str, str | None]] = {}
    for answer in report.answers:
        at[answer.ip] = answer.ip, next((mac.vendor for mac in answer.macs if mac.vendor), None)
        for mac in answer.macs:
            at.setdefault(mac.mac, (answer.ip, mac.vendor))
    for ignored in session.exec(select(NetworkScanIgnore).where(NetworkScanIgnore.network_id == network_id)).all():
        if (seen := at.get(ignored.mac or ignored.ip)) is None:
            continue
        ignored.last_ip, vendor = seen
        ignored.last_seen_at = now
        ignored.vendor = vendor or ignored.vendor
        session.add(ignored)
