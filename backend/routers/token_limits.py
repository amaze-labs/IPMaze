"""What a token can be limited to, and what it would then see (#688).
The limits themselves are written with the token: `routers/users.py` and
`routers/tenants.py`."""
from dataclasses import replace
from typing import Any, Callable, Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlmodel import Session, select

import models
import token_limits as limits_table
from dependencies import (
    RequestContext, get_context, get_session, require_admin, require_browser_session, verify_jwt,
)
from models import SiteLimit, StoredTokenLimits, TokenLimitsIn, Uplink, LimitArea
from routers._public_addresses import uplink_reads
from routers._scope import scope_list
from routers.appliances import read_appliances
from routers.hosts import read_hosts
from routers.in_line_devices import read_in_line_devices
from routers.interfaces import read_interfaces
from routers.labels import read_labels
from routers.networks import read_networks
from routers.overlays import read_overlays
from routers.pages import read_pages
from routers.reservations import read_reservations
from routers.sites import read_sites
from routers.vips import read_vips
from routers.wifis import read_wifis
from site_access import SiteAccess
from site_answers import limit_to_sites

router = APIRouter()


class TokenLimitProperty(BaseModel):
    key: str
    kind: str
    # It can be sent as an alias instead of its value.
    alias: bool
    # False = worked out by IPMaze, no token writes it.
    writable: bool
    # False = only sent to IPMaze, no token reads it.
    readable: bool


class TokenLimitArea(BaseModel):
    key: str
    # False = there is nothing here that a token creates or deletes.
    records: bool
    # The properties a token must write to create one of these.
    create_needs: list[str]
    properties: list[TokenLimitProperty]


class TokenPurpose(BaseModel):
    """A starting point: what to choose for a common use. Null = no limits."""
    key: str
    limits: Optional[StoredTokenLimits] = None


class TokenLimitCatalogue(BaseModel):
    version: int
    kinds: list[str]
    areas: list[TokenLimitArea]
    purposes: list[TokenPurpose]


@router.get("/api/token-limits", response_model=TokenLimitCatalogue, tags=["users"])
def read_token_limits(user_data: dict = Depends(verify_jwt)):
    """Everything a token can be limited to: the kinds of record, their
    properties, and ready-made choices for common uses."""
    return TokenLimitCatalogue(
        version=limits_table.VERSION,
        kinds=list(limits_table.KINDS),
        areas=[
            TokenLimitArea(
                key=area,
                records=area not in limits_table.NO_RECORDS,
                create_needs=[p.partition(".")[2] for p in limits_table.CREATE_NEEDS.get(area, ())],
                properties=[
                    TokenLimitProperty(
                        key=prop, kind=kind, alias=f"{area}.{prop}" in limits_table.ALIASES,
                        writable=f"{area}.{prop}" not in limits_table.READ_ONLY,
                        readable=f"{area}.{prop}" not in limits_table.WRITE_ONLY,
                    )
                    for prop, kind in props.items()
                ],
            )
            for area, props in limits_table.AREAS.items()
        ],
        purposes=[
            TokenPurpose(key=key, limits=limits.stored() if limits else None)
            for key, limits in limits_table.PURPOSES.items()
        ],
    )


class TokenLimitPreviewIn(BaseModel):
    limits: Optional[TokenLimitsIn] = None
    # What a workspace's token is kept to; null = every site.
    sites: Optional[SiteLimit] = None
    area: LimitArea


class TokenLimitPreview(BaseModel):
    # The first record of that kind as the API would answer it; null when the
    # workspace has none, the token doesn't read that kind or it has no records.
    record: Optional[dict[str, Any]] = None


def _ports(session: Session, ctx: RequestContext) -> list:
    return [p for a in read_appliances(session=session, ctx=ctx, external_source=None) for p in a["ports"]]


def _lines(session: Session, ctx: RequestContext) -> list:
    return uplink_reads(session, session.exec(scope_list(select(Uplink), Uplink, ctx).limit(1)).all())


# area -> the records to take one from, and their shape. A scan is no record.
_RECORDS: dict[str, tuple[Callable[[Session, RequestContext], list], str]] = {
    "sites": (lambda s, c: read_sites(session=s, ctx=c), "SiteRead"),
    "networks": (lambda s, c: read_networks(session=s, ctx=c, external_source=None), "NetworkRead"),
    "hosts": (lambda s, c: read_hosts(session=s, ctx=c, external_source=None), "HostRead"),
    "interfaces": (lambda s, c: read_interfaces(session=s, ctx=c), "InterfaceRead"),
    "appliances": (lambda s, c: read_appliances(session=s, ctx=c, external_source=None), "ApplianceRead"),
    "ports": (_ports, "AppliancePortRead"),
    "lines": (_lines, "UplinkRead"),
    "in_line": (lambda s, c: read_in_line_devices(session=s, ctx=c), "InLineDeviceRead"),
    "wifis": (lambda s, c: read_wifis(session=s, ctx=c), "WifiRead"),
    "vips": (lambda s, c: read_vips(session=s, ctx=c, external_source=None), "VipRead"),
    "reservations": (lambda s, c: read_reservations(network_id=None, session=s, ctx=c), "IpReservationRead"),
    "groups": (lambda s, c: read_labels(session=s, ctx=c), "LabelRead"),
    "overlays": (lambda s, c: read_overlays(provider=None, session=s, ctx=c), "OverlayRead"),
    "pages": (lambda s, c: read_pages(session=s, ctx=c), "PageRead"),
}


@router.post("/api/token-limits/preview", response_model=TokenLimitPreview, tags=["users"])
def preview_token_limits(
    body: TokenLimitPreviewIn,
    request: Request,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """One of the caller's own records as a token with these limits would get
    it, through the same code. It writes nothing."""
    require_browser_session(request, "token_limits_browser_only")
    request.state.audit_handled = True  # a POST only for its body
    if body.sites is not None:
        # Theirs to give, and an admin has none of their own to be replaced.
        require_admin(ctx)
        chosen = SiteAccess(frozenset(body.sites.site_ids), body.sites.wifi_passwords)
        limit_to_sites(request, session, replace(ctx, sites=chosen))
    limits = body.limits.limits() if body.limits else None
    if body.area not in _RECORDS or limits is not None and body.area not in limits.areas:
        return TokenLimitPreview()
    load, shape = _RECORDS[body.area]
    rows = load(session, ctx)
    if not rows:
        return TokenLimitPreview()
    record = getattr(models, shape).model_validate(rows[0], from_attributes=True).model_dump(mode="json")
    return TokenLimitPreview(record=limits_table.apply_shape(shape, record, limits) if limits else record)
