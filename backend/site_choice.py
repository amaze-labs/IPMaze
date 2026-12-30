"""Which sites a member, an invitation or a service token is kept to (#742):
the choice, read and written. What it does to a request is `site_access.py`.

"Only some sites" is a mark on the row, `sites_only`, and the sites are rows
beside it. A deleted site takes its row with it and never the mark, so a
choice that lost its last site is "nothing", not "everything". An admin sees
everything: a mark there is left from a version that didn't know it, and says
nothing."""

from __future__ import annotations

from typing import Any, Iterable, Optional
from uuid import UUID

from sqlmodel import Session, delete, select

from api_errors import api_error
from db_lock import lock_row, lock_rows
from models import (
    ROLE_ADMIN,
    Site,
    SiteLimit,
    Tenant,
    TenantInvitation,
    TenantInvitationSite,
    TenantMembership,
    TenantMembershipSite,
    TenantToken,
    TenantTokenSite,
)

_SITES_OF = {
    TenantMembership: (TenantMembershipSite, "membership_id"),
    TenantInvitation: (TenantInvitationSite, "invitation_id"),
    TenantToken: (TenantTokenSite, "token_id"),
}


def limits_of(session: Session, owners: Iterable[Any]) -> dict[UUID, SiteLimit]:
    """What each of these is kept to, all of one kind; who sees everything
    isn't in the answer, and with nobody else there is no query."""
    kept = {o.id: o for o in owners if o.sites_only and o.role != ROLE_ADMIN}
    if not kept:
        return {}
    model, owner_id = _SITES_OF[type(next(iter(kept.values())))]
    column = getattr(model, owner_id)
    sites: dict[UUID, list[UUID]] = {i: [] for i in kept}
    for key, site_id in session.exec(select(column, model.site_id).where(column.in_(kept)).order_by(model.site_id)):
        sites[key].append(site_id)
    # `model_construct`: not a request, no site left is a fair answer.
    return {i: SiteLimit.model_construct(site_ids=sites[i], wifi_passwords=o.wifi_passwords) for i, o in kept.items()}


def limit_of(session: Session, owner: Any) -> Optional[SiteLimit]:
    """`limits_of` for one, None = everything."""
    return limits_of(session, [owner]).get(owner.id)


def hold_choice(session: Session, tenant_id: UUID, role: str, chosen: Optional[SiteLimit]) -> Optional[SiteLimit]:
    """The choice, once each, with its sites held so that none can go before
    the commit: the tenant, then the sites, the order of everybody else.
    Before anything is written."""
    if chosen is None:
        return None
    if role == ROLE_ADMIN:
        raise api_error("site_access_not_for_admin")
    wanted = set(chosen.site_ids)
    lock_row(session, Tenant, tenant_id, key_share=True)
    theirs = (Site.tenant_id == tenant_id, Site.id.in_(wanted))
    lock_rows(session, Site, *theirs)
    if len(session.exec(select(Site.id).where(*theirs)).all()) != len(wanted):
        raise api_error("site_access_unknown")
    return SiteLimit(site_ids=sorted(wanted, key=str), wifi_passwords=chosen.wifi_passwords)


def held_limit_of(session: Session, owner: Any) -> Optional[SiteLimit]:
    """`limit_of` for one that is about to be copied, with its sites held: a
    site deleted meanwhile is in it no more. The caller holds the tenant."""
    limit = limit_of(session, owner)
    if limit is None or not limit.site_ids:
        return limit
    lock_rows(session, Site, Site.id.in_(limit.site_ids))
    return limit_of(session, owner)


def keep_to(session: Session, owner: Any, limit: Optional[SiteLimit]) -> None:
    """Write what `owner` is kept to, None = everything; the sites are
    `hold_choice`'s or `held_limit_of`'s."""
    owner.sites_only = limit is not None
    owner.wifi_passwords = limit is not None and limit.wifi_passwords
    session.add(owner)
    session.flush()
    model, owner_id = _SITES_OF[type(owner)]
    session.exec(delete(model).where(getattr(model, owner_id) == owner.id))
    if limit is not None:
        session.add_all(model(**{owner_id: owner.id}, site_id=site_id) for site_id in limit.site_ids)
        session.flush()


def names_of(session: Session, limit: Optional[SiteLimit]) -> Optional[list[str]]:
    """For whoever is invited: the ids say nothing to them yet."""
    if limit is None:
        return None
    return list(session.exec(select(Site.name).where(Site.id.in_(limit.site_ids)).order_by(Site.name)))


def named(session: Session, limit: Optional[SiteLimit]) -> Optional[dict]:
    """For the audit log, which outlives the sites: ids and names."""
    if limit is None:
        return None
    rows = session.exec(
        select(Site.id, Site.name).where(Site.id.in_(limit.site_ids)).order_by(Site.name, Site.id)
    ).all()
    return {"sites": [{"id": str(i), "name": name} for i, name in rows], "wifi_passwords": limit.wifi_passwords}


def site_fields(session: Session, limit: Optional[SiteLimit]) -> dict:
    """For the audit's metadata: said only when there is a choice."""
    return {} if limit is None else {"sites": named(session, limit)}


def site_change(session: Session, new: Optional[SiteLimit], old: Optional[SiteLimit]) -> dict:
    """The audit's metadata of a changed choice; null = everything."""
    if new == old:
        return {}
    return {"sites": named(session, new), "previous_sites": named(session, old)}
