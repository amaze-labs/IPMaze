"""What a port's name needs beyond its own row (#519).

A port is named by its label, else "Port N" (its printed number; with a
prefix, #636, the two alone: "1/2/1"), else its media. Several unnumbered
ports of one media on one appliance would then share a name, so each gets its rank among them, left to right (by `number`,
the place): "SFP+ 1", "SFP+ 2". A lone one has no rank ("USB"). Labelled
ports count, so labelling one never renames the others; an access point's
intrinsic uplink is "Uplink" and is left out. Never stored: every read model
that names a port asks here. The SPA's twin (`unnumberedIndexes` in
`frontend/src/lib/panelDraft.ts`) is only for the layout editor's draft —
keep the two in step. So is the one in SQL that finds a port by this name
(`_ports` in `search_choices.py`).
"""

from __future__ import annotations

from collections import defaultdict
from typing import Iterable, Mapping
from uuid import UUID

from sqlmodel import Session, select

from db_types import ids_in
from models import AP_UPLINK_PORT_NUMBER, AppliancePort, NetworkAppliance


def unnumbered_indexes(
    ports: Iterable[AppliancePort], kind_of: Mapping[UUID, str]
) -> dict[UUID, int]:
    """Port id → its 1-based rank among the unnumbered ports of its media on
    its appliance; only for ports whose group holds two or more."""
    groups: dict[tuple[UUID, str | None], list[AppliancePort]] = defaultdict(list)
    for p in ports:
        if p.printed_number is not None:
            continue
        if kind_of.get(p.appliance_id) == "ap" and p.number == AP_UPLINK_PORT_NUMBER:
            continue
        groups[(p.appliance_id, p.media)].append(p)
    out: dict[UUID, int] = {}
    for members in groups.values():
        if len(members) < 2:
            continue
        for rank, p in enumerate(sorted(members, key=lambda q: q.number), start=1):
            out[p.id] = rank
    return out


def printed_name(prefix: str, number: int) -> str:
    """The number as the device says it: "1/2/1" with a prefix (#636), else "1"."""
    return f"{prefix}{number}"


def port_name(port: AppliancePort, appliance_kind: str, index: int | None) -> str:
    """The port's name in one flat field; `index` is its `unnumbered_indexes`
    rank, if it has one."""
    if port.label:
        return port.label
    if appliance_kind == "ap" and port.number == AP_UPLINK_PORT_NUMBER:
        return "Uplink"
    if port.printed_number is not None:
        return printed_name(port.number_prefix, port.printed_number) if port.number_prefix else f"Port {port.printed_number}"
    return " ".join(str(x) for x in (port.media or "Unnumbered port", index) if x is not None)


def load_unnumbered_indexes(session: Session, appliance_ids: Iterable[UUID]) -> dict[UUID, int]:
    """`unnumbered_indexes` over the given appliances, in one query: for read
    models that hold only the far port of a cable."""
    ids = set(appliance_ids)
    if not ids:
        return {}
    rows = session.exec(
        select(AppliancePort, NetworkAppliance.kind)
        .join(NetworkAppliance, NetworkAppliance.id == AppliancePort.appliance_id)
        .where(ids_in(session, AppliancePort.appliance_id, ids), AppliancePort.printed_number.is_(None))
    ).all()
    return unnumbered_indexes((p for p, _ in rows), {p.appliance_id: kind for p, kind in rows})
