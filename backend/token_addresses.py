"""Which addresses a token is used from (#688).

One `TokenAddress` row per token and address, written while the token is
resolved: before anything is refused, so a refused call counts too. The rows
are kept as long as the audit log. Whose an address is (a host, a virtual IP,
an appliance, a site) is worked out when somebody looks, never stored.
"""
import ipaddress
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Optional
from uuid import UUID, uuid4

from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, delete, select

import audit
from api_errors import api_error
from db_types import ids_in
from models import (
    ApplianceAddress, AppliancePort, Host, Interface, NetworkAppliance, Site, TenantToken, TokenAddress,
    TokenAddressMatch, TokenAddressRead, Vip,
)
from rate_limit import client_ip
from routers._public_addresses import Subnets, _in_scope, address_sort_key, load_recorded

MAX_ADDRESSES = 50


def caller_address(request) -> Optional[str]:
    """The caller's address in its one form; None when it isn't one."""
    try:
        ip = ipaddress.ip_address(client_ip(request).partition("%")[0])
    except ValueError:
        return None
    return str(getattr(ip, "ipv4_mapped", None) or ip)


def _column(tok):
    return TokenAddress.tenant_token_id if isinstance(tok, TenantToken) else TokenAddress.user_token_id


def _oldest_kept() -> datetime:
    return datetime.now(timezone.utc) - timedelta(days=audit.AUDIT_RETENTION_DAYS)


def write(session: Session, tok, ip: str, now: datetime) -> None:
    """Add the address or move its last call. One statement: two first calls
    at once both find no row."""
    column = _column(tok)
    insert = (postgresql if session.get_bind().dialect.name == "postgresql" else sqlite).insert
    session.exec(
        insert(TokenAddress)
        .values(id=uuid4(), **{column.key: tok.id}, ip=ip, first_seen_at=now, last_seen_at=now)
        .on_conflict_do_update(index_elements=[column.key, "ip"], set_={"last_seen_at": now})
    )


def _network(ip: str) -> str:
    """One IPv6 customer has up to a /48 of addresses to call from."""
    address = ipaddress.ip_address(ip)
    return str(ipaddress.ip_network((address, 48), strict=False)) if address.version == 6 else ip


def _surplus(session: Session, of_token) -> list[UUID]:
    """The rows over the cap: from the network that has the most, the address
    unused for longest first. Whoever calls from one new IPv6 address after
    another pushes out their own, never the others."""
    rows = session.exec(
        select(TokenAddress.id, TokenAddress.ip).where(of_token)
        .order_by(TokenAddress.last_seen_at, TokenAddress.id)
    ).all()
    networks: dict[str, list[UUID]] = {}  # each in the order of its last call
    for id, ip in rows:
        networks.setdefault(_network(ip), []).append(id)
    return [max(networks.values(), key=len).pop(0) for _ in range(len(rows) - MAX_ADDRESSES)]


def record_use(request, session: Session, tok, every: timedelta) -> None:
    """A valid token just made a call: its last use and where from, each
    written at most once per `every`, a new address at once."""
    now = datetime.now(timezone.utc)
    ip = caller_address(request)
    column = _column(tok)
    seen = session.exec(
        select(TokenAddress.last_seen_at).where(column == tok.id, TokenAddress.ip == ip)
    ).first() if ip else tok.last_used_at
    if seen is not None and now - seen < every:
        return
    try:
        if ip:
            write(session, tok, ip, now)
            if seen is None:
                session.exec(delete(TokenAddress).where(
                    column == tok.id,
                    TokenAddress.id.in_(_surplus(session, column == tok.id))
                    | (TokenAddress.last_seen_at < _oldest_kept()),
                ))
        tok.last_used_at = now
        session.add(tok)
        session.commit()
    except IntegrityError:
        # Revoked since it was read.
        session.rollback()
        raise api_error("invalid_token") from None


def last_used_from(session: Session, tokens: Iterable) -> dict[UUID, str]:
    """The address of each token's last call."""
    tokens = list(tokens)
    if not tokens:
        return {}
    column = _column(tokens[0])
    rows = session.exec(
        select(column, TokenAddress.ip)
        .where(ids_in(session, column, [t.id for t in tokens]), TokenAddress.last_seen_at >= _oldest_kept())
        .order_by(TokenAddress.last_seen_at)
    ).all()
    return dict(rows)


def addresses_of(session: Session, tok) -> list[TokenAddressRead]:
    """Where a token was used from, the last call first, each address with the
    records of the token's own scope that have it."""
    rows = session.exec(
        select(TokenAddress)
        .where(_column(tok) == tok.id, TokenAddress.last_seen_at >= _oldest_kept())
        .order_by(TokenAddress.last_seen_at.desc(), TokenAddress.ip)
    ).all()
    owner = SimpleNamespace(user_id=getattr(tok, "user_id", None), tenant_id=getattr(tok, "tenant_id", None))
    matches = _matches(session, owner, [r.ip for r in rows])
    return [
        TokenAddressRead(
            ip=r.ip, first_seen_at=r.first_seen_at, last_seen_at=r.last_seen_at,
            matches=[
                TokenAddressMatch(kind=kind, id=id, name=name)
                for kind, name, id in sorted(matches[r.ip], key=lambda m: (m[0], m[1], str(m[2])))
            ],
        )
        for r in rows
    ]


def _matches(session: Session, owner, ips: list[str]) -> dict[str, set[tuple[str, str, UUID]]]:
    """(kind, name, id) of what has each address."""
    found: dict[str, set[tuple[str, str, UUID]]] = {ip: set() for ip in ips}
    if not ips:
        return found

    def add(ip: str, kind: str, id: UUID, name: str) -> None:
        found[ip].add((kind, name, id))

    def own(model, *columns):
        return session.exec(_in_scope(select(*columns), model, owner).where(columns[0].in_(ips))).all()

    interfaces = _in_scope(
        select(Interface.ip, Host.id, Host.hostname).join(Host, Host.id == Interface.host_id), Host, owner
    )
    for row in session.exec(interfaces.where(Interface.ip.in_(ips))).all():
        add(row[0], "host", *row[1:])
    for row in own(Vip, Vip.ip, Vip.id, Vip.hostname):
        add(row[0], "vip", *row[1:])
    for row in own(NetworkAppliance, NetworkAppliance.management_ip, NetworkAppliance.id, NetworkAppliance.name):
        add(row[0], "appliance", *row[1:])
    further = _in_scope(
        select(ApplianceAddress.ip, NetworkAppliance.id, NetworkAppliance.name)
        .join(NetworkAppliance, NetworkAppliance.id == ApplianceAddress.appliance_id), NetworkAppliance, owner
    )
    for row in session.exec(further.where(ApplianceAddress.ip.in_(ips))).all():
        add(row[0], "appliance", *row[1:])

    # The public addresses: the record of the address itself, else the
    # narrowest subnet around it.
    recorded = load_recorded(session, owner)
    subnets = Subnets((address_sort_key(r.row.address), r) for r in recorded)
    for ip in ips:
        around = list(subnets.around(address_sort_key(ip)))
        for r in [r for r in recorded if r.row.address == ip] or [
            r for r in around if r.row.address == around[0].row.address
        ]:
            machine = _holder(session, r.row)
            site = session.get(Site, r.site_id) if machine is None and r.site_id else None
            if machine is not None:
                add(ip, *machine)
            elif site is not None:
                add(ip, "site", site.id, site.name)
    for row in own(Site, Site.current_public_ip, Site.id, Site.name):
        if not found[row[0]]:
            add(row[0], "site", *row[1:])
    return found


def _holder(session: Session, row) -> Optional[tuple[str, UUID, str]]:
    """The machine that has a recorded public address, if one does."""
    if row.interface_id is not None:
        host = session.get(Host, session.get(Interface, row.interface_id).host_id)
        return "host", host.id, host.hostname
    if row.vip_id is not None:
        vip = session.get(Vip, row.vip_id)
        return "vip", vip.id, vip.hostname
    if row.port_id is not None:
        appliance = session.get(NetworkAppliance, session.get(AppliancePort, row.port_id).appliance_id)
        return "appliance", appliance.id, appliance.name
    return None
