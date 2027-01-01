"""What the app needs to know about an access kept to some sites (#742)."""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends
from sqlmodel import Session, SQLModel

from dependencies import RequestContext, get_context, get_session
from site_access import read_only_ids

router = APIRouter(dependencies=[Depends(get_context)])


class SiteAccessRead(SQLModel):
    # The sites the caller is kept to; null = they see the whole workspace.
    site_ids: Optional[list[UUID]] = None
    # What they see and can't change, of every kind: it is at a site they
    # don't see too, or it is the whole workspace's.
    read_only_ids: list[UUID] = []


@router.get("/api/site-access", response_model=SiteAccessRead, tags=["sites"])
def read_site_access(
    session: Session = Depends(get_session), ctx: RequestContext = Depends(get_context),
):
    """Which sites the caller is kept to in this workspace, and which of the
    records they see they can't change. `site_ids` is null for whoever sees
    everything; an empty list is an access with no site left."""
    if ctx.sites is None:
        return SiteAccessRead()
    return SiteAccessRead(site_ids=sorted(ctx.sites.site_ids, key=str), read_only_ids=read_only_ids(session))
