"""What a cable or an Internet line passes through (#749): the one place that
writes a path and that reads one.

A path is stored in the order of its cable, from the end its row starts at, and
always given as seen from the end that is read: `turned` is the other one. The
cable itself never changes, so who doesn't ask about the path is still right.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import Iterable, Optional, Union
from uuid import UUID

from pydantic import BaseModel
from sqlmodel import Session, or_, select

from api_errors import api_error
from db_lock import lock_rows
from db_types import ids_in
from dependencies import RequestContext
from models import (
    CABLE_ONLY_KINDS, LINE_ONLY_KINDS, ApplianceLink, HostLink, InLineDevice, InLineStep, PathStep, PathStepIn, Uplink,
)
from routers._poe import PoeState, poe_state
from routers._scope import scope_list, scoped_get
from site_access import everywhere

Cable = Union[ApplianceLink, HostLink, Uplink]
COLUMN = {ApplianceLink: "appliance_link_id", HostLink: "host_link_id", Uplink: "uplink_id"}


@dataclass(frozen=True)
class Step:
    device_id: UUID
    position: int
    # None = at a site this access doesn't see (#742): only that it is there.
    device: Optional[InLineDevice]

    def read(self) -> PathStep:
        d = self.device
        if d is None:  # `site_answers.py` takes the id away, and says so
            return PathStep(device_id=self.device_id, name=None, kind=None, position=None)
        return PathStep(
            device_id=d.id, name=d.name, kind=d.kind, position=self.position if d.positions > 1 else None,
        )


Path = list[Step]


def read_path(path: Path) -> list[PathStep]:
    return [step.read() for step in path]


def load_paths(session: Session, model: type, ids: Iterable[UUID]) -> dict[UUID, Path]:
    """The path of each of these cables, in stored order; one with none isn't
    in. `ids` are cables the caller sees."""
    ids, column = set(ids), getattr(InLineStep, COLUMN[model])
    if not ids:
        return {}
    rows = session.exec(everywhere(
        select(column, InLineStep.device_id, InLineStep.position)
        .where(ids_in(session, column, ids)).order_by(InLineStep.step, InLineStep.device_id)
    )).all()
    if not rows:
        return {}
    devices = {d.id: d for d in session.exec(
        select(InLineDevice).where(ids_in(session, InLineDevice.id, {device_id for _, device_id, _ in rows}))
    ).all()}
    paths: dict[UUID, Path] = defaultdict(list)
    for cable_id, device_id, position in rows:
        paths[cable_id].append(Step(device_id, position, devices.get(device_id)))
    return dict(paths)


def load_path(session: Session, cable: Cable, *, turned: bool = False) -> Path:
    path = load_paths(session, type(cable), [cable.id]).get(cable.id, [])
    return path[::-1] if turned else path


def load_used(session: Session, ids: Iterable[UUID]) -> dict[UUID, list[int]]:
    """The positions in use of these devices, one a hidden cable takes too:
    taken doesn't depend on who asks."""
    used: dict[UUID, list[int]] = defaultdict(list)
    for device_id, position in session.exec(everywhere(
        select(InLineStep.device_id, InLineStep.position)
        .where(ids_in(session, InLineStep.device_id, set(ids))).order_by(InLineStep.position)
    )).all():
        used[device_id].append(position)
    return used


# ---- PoE: the supply nearest to a device is the one that powers it ----


@dataclass(frozen=True)
class Supply:
    """What a device meets first along its cable. `known` is false when a step
    nobody may name comes before."""
    known: bool = True
    injector: Optional[InLineDevice] = None


def supply(path: Path) -> Supply:
    """`path` from the device that takes PoE outwards."""
    for step in path:
        if step.device is None:
            return Supply(known=False)
        if step.device.kind == "poe_injector":
            return Supply(injector=step.device)
    return Supply()


class PoeInjector(BaseModel):
    """The injector that powers a device: on its cable, nearer than any other
    supply."""
    id: UUID
    name: str
    poe_standard: Optional[str]


def poe_in(
    needed: Optional[str], path: Path, poe: Optional[bool], standard: Optional[str]
) -> tuple[Optional[PoeState], Optional[PoeInjector]]:
    """How what needs `needed` is powered over its cable, `path` from it
    outwards, and the injector that does it. `poe` / `standard` are the far
    port's, None when the far end isn't one."""
    if needed is None:
        return None, None
    nearest = supply(path)
    if nearest.injector is not None:
        x = nearest.injector
        return poe_state(needed, True, x.poe_standard), PoeInjector(id=x.id, name=x.name, poe_standard=x.poe_standard)
    return (poe_state(needed, poe, standard) if nearest.known and poe is not None else None), None


def poe_out(needed: Optional[str], path: Path, poe: bool, standard: Optional[str]) -> Optional[PoeState]:
    """How a port powers the device at the far end, `path` from that device:
    not at all when an injector comes first."""
    nearest = supply(path)
    return poe_state(needed, poe, standard) if nearest.known and nearest.injector is None else None


# ---- writing ----


def check_kind(kind: str, name: str, on_line: bool) -> None:
    """What goes on a cable and what on a line."""
    if kind in LINE_ONLY_KINDS and not on_line:
        raise api_error("path_line_only", name=name)
    if kind in CABLE_ONLY_KINDS and on_line:
        raise api_error("path_cable_only", name=name)


def check_position(positions: int, name: str, position: Optional[int]) -> int:
    """The position a step takes. With more than one the caller says which:
    picking a free one would record something nobody said."""
    if position is None:
        if positions > 1:
            raise api_error("path_position_required", name=name, positions=positions)
        return 1
    if not 1 <= position <= positions:
        raise api_error("path_position_missing", name=name, positions=positions, position=position)
    return position


def set_path(
    session: Session, ctx: RequestContext, cable: Cable, path: list[PathStepIn], *, turned: bool = False
) -> None:
    """The whole path of a cable that is held, or new: its devices are held,
    then everything is checked, then only what differs is written."""
    session.flush()
    path = path[::-1] if turned else path
    asked = {step.device_id for step in path}
    for device_id in asked:
        scoped_get(session, InLineDevice, device_id, ctx, "in_line_device_not_found")
    if asked:
        lock_rows(session, InLineDevice, ids_in(session, InLineDevice.id, asked))
    want: dict[tuple[UUID, int], int] = {}
    seen: set[UUID] = set()
    for i, step in enumerate(path):
        device = session.get(InLineDevice, step.device_id, populate_existing=True)
        if device is None:  # deleted meanwhile
            raise api_error("in_line_device_not_found")
        if device.id in seen:
            raise api_error("path_device_twice", name=device.name)
        seen.add(device.id)
        check_kind(device.kind, device.name, isinstance(cable, Uplink))
        want[device.id, check_position(device.positions, device.name, step.position)] = i

    column = COLUMN[type(cable)]
    here = getattr(InLineStep, column) == cable.id
    rows = session.exec(
        select(InLineStep).where(or_(here, ids_in(session, InLineStep.device_id, asked)) if asked else here)
    ).all()
    mine: dict[tuple[UUID, int], InLineStep] = {}
    for row in rows:
        key = row.device_id, row.position
        if getattr(row, column) == cable.id:
            mine[key] = row
        elif key in want:
            device = session.get(InLineDevice, row.device_id)
            if device.positions == 1:
                raise api_error("path_device_taken", name=device.name)
            raise api_error("path_position_taken", name=device.name, position=row.position)
    for key, row in mine.items():
        if key not in want:
            session.delete(row)
        elif row.step != want[key]:
            row.step = want[key]
            session.add(row)
    for (device_id, position), i in want.items():
        if (device_id, position) not in mine:
            session.add(InLineStep(device_id=device_id, position=position, step=i, **{column: cable.id}))
    session.flush()


def cable_of_interface(session: Session, ctx: RequestContext, interface_id: UUID) -> Optional[tuple[Cable, bool]]:
    """The cable in this interface, and whether it is stored from the other
    end."""
    link = session.exec(
        scope_list(select(ApplianceLink), ApplianceLink, ctx).where(ApplianceLink.peer_interface_id == interface_id)
    ).first()
    if link is not None:
        return link, True
    link = session.exec(scope_list(select(HostLink), HostLink, ctx).where(
        or_(HostLink.interface_a_id == interface_id, HostLink.interface_b_id == interface_id)
    )).first()
    return None if link is None else (link, link.interface_b_id == interface_id)
