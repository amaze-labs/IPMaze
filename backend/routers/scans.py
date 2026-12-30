"""What a network scan found (#595). An integration reports what answered on
a network, and a person reads how that differs from what is recorded; nothing
it says changes a record."""
from datetime import datetime, timezone
from ipaddress import IPv4Address, IPv4Network
from typing import Iterable
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from sqlalchemy import Row
from sqlmodel import Session, delete as sql_delete, select

from api_errors import api_error
from audit import actor_from_ctx, record_audit, request_fields
from db_lock import hold_and_refresh, lock_row, read_snapshot
from dependencies import RequestContext, get_context, get_session, require_write
from models import (
    Network,
    NetworkScan,
    NetworkScanAnswer,
    NetworkScanIgnore,
    ScanIgnoreCreate,
    ScanIgnoreRead,
    ScanRead,
    ScanReport,
    Site,
)
from routers._mesh import refuse_mesh_network
from routers._public_addresses import address_sort_key
from routers._scan import load_scans, scan_reads
from routers._scope import scope_list, scoped_get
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
    _forget(session, network.id)
    session.add(NetworkScan(
        network_id=network.id, method=report.method, scanned_at=now, interval_seconds=report.interval_seconds,
        excluded=report.excluded, created_by_token_id=ctx.service_account_id,
    ))
    answers = [NetworkScanAnswer(network_id=network.id, **answer.model_dump()) for answer in report.answers]
    session.add_all(answers)
    ignored = session.exec(select(NetworkScanIgnore).where(NetworkScanIgnore.network_id == network.id)).all()
    _note_where_seen(ignored, answers, now)
    session.commit()
    # One line per network and hour would bury what people did in the
    # workspace's log. A refused report is still in it.
    request.state.audit_handled = True


def _forget(session: Session, network_id: UUID) -> None:
    """The network's scan, not what somebody chose about it."""
    session.exec(sql_delete(NetworkScanAnswer).where(NetworkScanAnswer.network_id == network_id))
    session.exec(sql_delete(NetworkScan).where(NetworkScan.network_id == network_id))


def _note_where_seen(ignored: Iterable[NetworkScanIgnore], answers: Iterable[NetworkScanAnswer | Row], when: datetime) -> None:
    """On the ignored devices that a scan of `when` saw, where."""
    # (address, vendor) by address and by MAC: of a MAC on several, the lowest.
    at: dict[str, tuple[str, str | None]] = {}
    for answer in sorted(answers, key=lambda a: address_sort_key(a.ip)):
        at[answer.ip] = answer.ip, next((mac["vendor"] for mac in answer.macs if mac["vendor"]), None)
        for mac in answer.macs:
            at.setdefault(mac["mac"], (answer.ip, mac["vendor"]))
    for device in ignored:
        if (seen := at.get(device.mac or device.ip)) is None:
            continue
        device.last_ip, vendor = seen
        device.last_seen_at = when
        device.vendor = vendor or device.vendor


def _audit(
    request: Request, session: Session, ctx: RequestContext, action: str, status: int, target_id: UUID, label: str,
) -> None:
    """In a workspace's log, under a name of its own: by its path the middleware
    would say that the network was deleted, or created. The caller commits."""
    if ctx.tenant_id is None:
        return
    actor_user_id, actor_token_id, actor_label = actor_from_ctx(ctx)
    record_audit(
        session,
        category="application",
        action=action,
        tenant_id=ctx.tenant_id,
        actor_user_id=actor_user_id,
        actor_token_id=actor_token_id,
        actor_label=actor_label,
        target_type=action.partition(".")[0],
        target_id=str(target_id),
        target_label=label,
        status=status,
        **request_fields(request),
    )
    request.state.audit_handled = True


@router.get("/api/scans", response_model=list[ScanRead], tags=["networks"])
def read_scans(
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """The last scan of every network that has one, by site and subnet, and how
    each differs from what is recorded now: a difference is gone as soon as the
    record is corrected, without a new scan."""
    read_snapshot(session)  # a record made meanwhile is in all of it or in none
    rows = session.exec(scope_list(
        select(Network, Site.name)
        .join(Site, Site.id == Network.site_id)
        .join(NetworkScan, NetworkScan.network_id == Network.id),
        Network, ctx,
    )).all()
    rows = sorted(rows, key=lambda row: (row[1], address_sort_key(row[0].subnet), str(row[0].id)))
    return scan_reads(session, ctx, [network for network, _ in rows])


@router.get("/api/networks/{network_id}/scan", response_model=ScanRead, tags=["networks"])
def read_network_scan(
    network_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """One network of `GET /api/scans`. 404 `scan_not_found` when it was never
    scanned, or not for so long (30 days, or three intervals of the scanner if
    that is more) that the scanner must be gone, or not since it was given
    another subnet."""
    read_snapshot(session)
    network = scoped_get(session, Network, network_id, ctx, "network_not_found")
    found = scan_reads(session, ctx, [network])
    if not found:
        raise api_error("scan_not_found")
    return found[0]


@router.delete("/api/networks/{network_id}/scan", tags=["networks"])
def delete_network_scan(
    network_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Forgets what the last scan saw. The ignored devices and
    `scan_ignores_pool` stay, and the next report brings the scan back."""
    require_write(ctx)
    network = scoped_get(session, Network, network_id, ctx, "network_not_found")
    hold_and_refresh(session, network)  # like a report
    if network_id not in load_scans(session, [network]):
        raise api_error("scan_not_found")
    _forget(session, network_id)
    _audit(request, session, ctx, "scan.delete", 200, network_id, network.subnet)
    session.commit()
    return {"message": "Scan deleted"}


@router.post(
    "/api/networks/{network_id}/scan-ignores", status_code=201, response_model=ScanIgnoreRead, tags=["networks"],
)
def ignore_scanned_device(
    network_id: UUID,
    body: ScanIgnoreCreate,
    request: Request,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Leaves a device out of what the scans of this network find, now and from
    the next ones: by `mac` at any address, or by `ip` where no MAC is seen. A
    finding with several MACs is left out when all of them are ignored, an
    `ip_conflict` and a `different_device` never are. On another network it is
    still found."""
    require_write(ctx)
    network = scoped_get(session, Network, network_id, ctx, "network_not_found")
    refuse_mesh_network(network)
    hold_and_refresh(session, network)
    if body.ip and IPv4Address(body.ip) not in IPv4Network(network.subnet):
        raise api_error("scan_address_outside", ip=body.ip, subnet=network.subnet)
    if session.exec(select(NetworkScanIgnore).where(
        NetworkScanIgnore.network_id == network_id,
        NetworkScanIgnore.mac == body.mac, NetworkScanIgnore.ip == body.ip,
    )).first():
        raise api_error("scan_already_ignored", device=body.mac or body.ip)
    device = NetworkScanIgnore(network_id=network_id, **body.model_dump())
    if found := load_scans(session, [network]).get(network_id):
        scan, answers = found
        _note_where_seen([device], answers, scan.scanned_at)
    session.add(device)
    _audit(request, session, ctx, "scan_ignore.create", 201, device.id, device.mac or device.ip)
    session.commit()
    session.refresh(device)
    return device


@router.delete("/api/networks/{network_id}/scan-ignores/{ignore_id}", tags=["networks"])
def list_scanned_device_again(
    network_id: UUID,
    ignore_id: UUID,
    request: Request,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Stops ignoring a device: what the last scan found of it is listed at once."""
    require_write(ctx)
    network = scoped_get(session, Network, network_id, ctx, "network_not_found")
    hold_and_refresh(session, network)  # a report updates these rows too
    device = session.get(NetworkScanIgnore, ignore_id)
    if device is None or device.network_id != network_id:
        raise api_error("scan_ignore_not_found")
    session.delete(device)
    _audit(request, session, ctx, "scan_ignore.delete", 200, device.id, device.mac or device.ip)
    session.commit()
    return {"message": "Device listed again"}
