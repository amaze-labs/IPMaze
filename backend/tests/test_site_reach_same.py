"""An access kept to some sites is worked out from what is around them (#742).
Here it gives the same answers as the plain way (`site_reach_reference.py`), on
workspaces made at random, with every odd case that can be stored, and it reads
no more when the rest of the workspace grows."""

from __future__ import annotations

from random import Random
from typing import Any, Optional
from uuid import UUID

import pytest
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

import models as m
import site_access
import site_rows
from api_errors import ApiError
from dependencies import RequestSession, engine
from site_access import SiteAccess, limit_session, read_only_ids
from site_answers import _ENDS_BY_NAME, _Scrubber
from site_reach import KINDS, SHAPES, Reach, has_id, key_columns, references, rows_of
from tests import site_reach_reference as plain

# Each after what it needs; what comes later is pointed at once it is there.
_MANY = (
    (m.Site, 4), (m.Cluster, 4), (m.Label, 3), (m.Wifi, 4), (m.Page, 1), (m.NetworkAppliance, 8), (m.Network, 10),
    (m.Host, 16), (m.Bond, 6), (m.Interface, 26), (m.AppliancePort, 12), (m.ApplianceAddress, 4), (m.ApplianceWifi, 5),
    (m.ApplianceParent, 4), (m.AppliancePortBridge, 3), (m.HostLabel, 8), (m.HostParent, 9), (m.InterfaceBridge, 4),
    (m.InterfaceWifiAp, 4), (m.ApplianceLink, 6), (m.HostLink, 3), (m.Uplink, 8), (m.InLineDevice, 6), (m.InLineStep, 12), (m.Vip, 6), (m.VipAppliance, 4),
    (m.PublicAddress, 12), (m.IpReservation, 3), (m.SiteSpeedtest, 2), (m.SiteVpn, 3), (m.NetworkWifi, 8),
    (m.Overlay, 3), (m.OverlayMember, 7), (m.OverlayRoute, 3),
)
# A column that is mostly set, or mostly not: the rest are, half of the time.
_SET = {
    (m.Interface, "network_id"): 0.6, (m.Interface, "represents_bond_id"): 0.12, (m.Interface, "bond_id"): 0.25,
    (m.Host, "cluster_id"): 0.5, (m.Network, "site_id"): 0.9, (m.PublicAddress, "interface_id"): 0.6,
    (m.OverlayMember, "host_id"): 0.6, (m.OverlayMember, "appliance_id"): 0.3,
}
# One of the two, never both.
_EITHER = {m.PublicAddress: ("site_id", "uplink_id"), m.Uplink: ("interface_id", "port_id"), m.Bond: ("host_id", "appliance_id")}
# One of the three.
_CABLE = ("appliance_link_id", "host_link_id", "uplink_id")
_ONE_OWNER = ("interface_id", "vip_id", "port_id", "appliance_id")


class Odd:
    """A workspace made at random. Most records keep to one site, or to none;
    some point at another site's, and a few at another workspace's. A `wild`
    one has also what no route and no import stores: an interface of another
    workspace's host, a host in another's cluster, a bond of two hosts, a
    VIP on a mesh range, a subnet of no site."""

    def __init__(self, connection, seed: int, wild: bool = False):
        self.wild = wild
        self.random, self.connection = Random(seed), connection
        self.home: dict[UUID, Optional[int]] = {}
        self.number = 0
        self.tenants = [self.id(), self.id()]
        with Session(connection, join_transaction_mode="create_savepoint") as s:
            for t in self.tenants:
                s.add(m.Tenant(id=t, name=f"t-{t}", slug=f"t-{t}"))
            s.commit()
        self.ids: dict[tuple[type, UUID], list[UUID]] = {(model, t): [] for model, _ in _MANY for t in self.tenants}
        for model, many in _MANY:
            for tenant, count in ((self.tenants[1], 2), (self.tenants[0], many)):
                for _ in range(count):
                    self.save(self.row(model, tenant))
        self.tenant = self.tenants[0]
        for _ in range(12):  # what was made before the records it points at
            model = self.random.choice([m.NetworkAppliance, m.Network, m.Host, m.Interface, m.AppliancePort])
            self.save(None, lambda s: self.point(s, model))
        self.sites = self.ids[m.Site, self.tenant]

    def id(self) -> UUID:
        return UUID(int=self.random.getrandbits(128), version=4)

    def next(self) -> int:
        self.number += 1
        return self.number

    def save(self, row: Any, change=None) -> None:
        with Session(self.connection, join_transaction_mode="create_savepoint") as s:
            try:
                s.add(row) if row is not None else change(s)
                s.flush()
                if not self.wild and not self.storable(s):
                    return
                s.commit()
            except IntegrityError:  # a pair already there: one less
                return
            if row is not None and has_id(type(row)):
                self.ids[type(row), row.tenant_id if "tenant_id" in type(row).model_fields else self.tenants[0]].append(row.id)

    def storable(self, s: Session) -> bool:
        host, nic, bond, cluster = (x.__table__ for x in (m.Host, m.Interface, m.Bond, m.Cluster))
        mesh = select(m.Network.id).where(m.Network.kind == m.NETWORK_KIND_MESH)
        return not any(s.connection().execute(q.limit(1)).first() for q in (
            *(select(x.network_id).where(x.network_id.in_(mesh)) for x in (m.Vip, m.NetworkWifi, m.IpReservation, m.ApplianceAddress)),
            select(m.NetworkAppliance.id).where(m.NetworkAppliance.management_network_id.in_(mesh)),
            select(m.Network.id).where((m.Network.kind == m.NETWORK_KIND_MESH) == m.Network.site_id.is_not(None)),
            select(nic.c.id).join(host, host.c.id == nic.c.host_id).where(host.c.tenant_id != nic.c.tenant_id),
            select(host.c.id).join(cluster, cluster.c.id == host.c.cluster_id).where(cluster.c.tenant_id != host.c.tenant_id),
            *(
                select(nic.c.id).join(bond, bond.c.id == column).where(bond.c.host_id.is_distinct_from(nic.c.host_id))
                for column in (nic.c.bond_id, nic.c.represents_bond_id)
            ),
        ))

    def pick(self, target: type, tenant: UUID, home: Optional[int]) -> Optional[UUID]:
        if self.random.random() < 0.02:
            tenant = self.tenants[1]
        there = self.ids[target, tenant]
        near = [i for i in there if self.home.get(i) == home]
        return self.random.choice(near if near and self.random.random() < 0.8 else there) if there else None

    def bond_of(self, host_id: Optional[UUID]) -> Optional[UUID]:
        bond = m.Bond.__table__
        ids = sorted(self.connection.execute(select(bond.c.id).where(bond.c.host_id == host_id)).scalars())
        return self.random.choice(ids) if ids else None

    def row(self, model: type, tenant: UUID) -> Any:
        r, n = self.random, self.next()
        home = r.choice([0, 1, 2, 3, None])
        row = model()
        if has_id(model):
            row.id = self.id()
            self.home[row.id] = len(self.ids[m.Site, tenant]) if model is m.Site else home
        if "tenant_id" in model.model_fields:
            row.tenant_id = tenant
        for name, value in {
            "name": f"n{n}", "title": f"n{n}", "body": "", "hostname": f"n{r.randrange(9)}" if model is m.Host else f"n{n}",
            "ssid": f"n{n}", "color": "#112233", "subnet": f"10.{n // 256}.{n % 256}.0/24", "note": "x", "number": n,
            "address": f"198.51.{n // 256}.{n % 256}", "ip_a": "10.0.0.1", "ip_b": "10.0.0.2", "provider": "x",
            "download_mbps": 1.0, "upload_mbps": 1.0, "kind": "switch", "step": 0,
        }.items():
            if name in model.model_fields and getattr(row, name, None) is None:
                setattr(row, name, value)
        if "ip" in model.model_fields and (model is not m.Interface or r.random() < 0.5):
            row.ip = f"10.{n // 256}.{n % 256}.9"
        if model is m.Uplink:
            row.kind = "fiber"
        if model is m.NetworkAppliance:
            row.kind = r.choice(["switch", "router", "ap"])
        skip = set()
        if model in _EITHER:
            skip.add(r.choice(_EITHER[model]))
        if model is m.InLineStep:
            row.position = n
            skip |= set(_CABLE) - {r.choice(_CABLE)}
        if model is m.PublicAddress:
            skip |= set(_ONE_OWNER) - {r.choice(_ONE_OWNER[:1] * 4 + _ONE_OWNER)}
        for fk, target in sorted(references(model), key=lambda f: f[0].parent.name != "host_id"):
            column = fk.parent.name
            likely = 1 if column in (*_EITHER.get(model, ()), *_CABLE) or not fk.parent.nullable else _SET.get((model, column), 0.5)
            if column not in skip and r.random() < likely:
                if target is m.Bond and model is m.Interface and not self.wild:
                    setattr(row, column, self.bond_of(row.host_id))
                    continue
                near = self.home[row.host_id] if model is m.Interface and column == "network_id" and row.host_id else home
                setattr(row, column, self.pick(target, tenant, near))
        if model is m.Network and r.random() < 0.15:
            row.kind, row.site_id = m.NETWORK_KIND_MESH, None
        elif model is m.Network:
            row.kind = m.Network.model_fields["kind"].default
        return row

    def point(self, s: Session, model: type) -> None:
        """One record points at another one, or at none."""
        r = self.random
        ids = self.ids[model, self.tenants[0]]
        row = s.get(model, r.choice(ids)) if ids else None
        if row is None:
            return
        fk, target = r.choice(references(model))
        empty = fk.parent.nullable and r.random() < 0.3
        setattr(row, fk.parent.name, None if empty else self.pick(target, self.tenants[0], self.home.get(row.id)))

    def change(self, s: Session, home: int) -> None:
        """Something a save may do, mostly to what is at one site."""
        r = self.random
        what = r.random()
        if what < 0.3:
            s.add(self.row(r.choice([
                m.Host, m.Interface, m.Interface, m.HostLabel, m.HostParent, m.NetworkWifi, m.Network, m.Vip,
                m.PublicAddress, m.HostLink, m.OverlayMember, m.Uplink, m.InterfaceWifiAp, m.Cluster, m.InLineDevice, m.InLineStep,
            ]), self.tenant))
            return
        if what < 0.55:  # what may be all that holds a host, a Wi-Fi or a cluster at a site
            model = r.choice([m.Interface, m.Interface, m.NetworkWifi, m.HostParent, m.PublicAddress, m.Uplink, m.Vip, m.InLineStep])
            rows = s.exec(select(model).order_by(*key_columns(model))).all()
            if rows and (what < 0.45 or not has_id(model)):
                s.delete(r.choice(rows))
            elif rows:
                fk, target = r.choice(references(model))
                setattr(r.choice(rows), fk.parent.name, self.pick(target, self.tenant, home))
            return
        model = r.choice([model for model, _ in _MANY if has_id(model) and references(model)] + [m.Cluster, m.Wifi, m.Site])
        near = [i for i in self.ids[model, self.tenant] if self.home.get(i) == home] or self.ids[model, self.tenant]
        row = s.get(model, r.choice(near)) if near else None
        if row is None:
            return
        if what < 0.72:
            s.delete(row)
        elif references(model) and what < 0.9:
            fk, target = r.choice(references(model))
            empty = fk.parent.nullable and r.random() < 0.3
            setattr(row, fk.parent.name, None if empty else self.pick(target, self.tenant, home))
        else:
            for name in ("name", "hostname", "note", "ssid", "description"):
                if name in type(row).model_fields:
                    setattr(row, name, f"m{self.next()}")
                    break

    def some_sites(self) -> list[frozenset]:
        a, b = self.random.sample(self.sites, 2)
        return [frozenset(), frozenset({a}), frozenset({b}), frozenset({a, b}), frozenset(self.sites)]


@pytest.fixture
def connection(_server):
    with engine.connect() as c:
        yield c
        c.rollback()


@pytest.fixture(autouse=True)
def long_lists(request, monkeypatch):
    """Half of the workspaces are read the way a long list is."""
    if request.node.funcargs.get("seed", 0) % 2:
        monkeypatch.setattr(site_rows, "LONG", 1)


@pytest.mark.parametrize("seed", range(40))
def test_the_same_is_seen_and_can_be_changed(connection, seed):
    odd = Odd(connection, seed, wild=seed % 5 == 0)
    want = plain.Reach(connection, odd.tenant)
    everything = [(model, key) for model in KINDS for key in want.rows[model]]
    asked = everything + [(model, odd.id()) for model in KINDS if has_id(model)]
    asked += [(model, key) for (model, t), ids in odd.ids.items() if t != odd.tenant and has_id(model) for key in ids]
    for sites in odd.some_sites():
        for model, keys in Reach(rows_of(lambda: connection, odd.tenant)).visible(sites).items():
            assert keys <= seen_in(want, model, sites) if odd.wild else keys == seen_in(want, model, sites), model
        together, alone = Reach(rows_of(lambda: connection, odd.tenant)), odd.random.sample(asked, 25)
        seen = together.rows.answers(lambda at: together.sees(*at, sites), asked)
        for model, key in asked:
            there = key in want.rows[model]
            can = together.changes(model, key, sites), there and want.changes(model, key, sites)
            if odd.wild:  # less where it isn't the same, never more
                assert seen[model, key] <= want.sees(model, key, sites) and can[0] <= can[1], (model, key)
                continue
            assert seen[model, key] == want.sees(model, key, sites), (model, key)
            assert can[0] == can[1], (model, key)
            assert together.at(model, key) == want.at(model, key), (model, key)
        for model, key in alone:  # whatever was read before doesn't count
            one = Reach(rows_of(lambda: connection, odd.tenant))
            assert one.sees(model, key, sites) == seen[model, key] or odd.wild, (model, key)


@pytest.mark.parametrize("seed", range(100, 115))
def test_a_query_finds_the_same(connection, seed):
    """Whatever it asks by: only the rows it names are judged."""
    odd = Odd(connection, seed)
    want = plain.Reach(connection, odd.tenant)
    for sites in odd.some_sites():
        with RequestSession(connection, join_transaction_mode="create_savepoint") as s:
            limit_session(s, odd.tenant, SiteAccess(sites))
            for model in KINDS:
                shape, rows = SHAPES[model], want.rows[model]
                for column in shape.ids:
                    values = {getattr(row, column) for row in rows.values()} - {None}
                    values = odd.random.sample(sorted(values), min(3, len(values))) + [odd.id()]
                    for value in (values, values[:1]):
                        found = s.exec(select(model).where(getattr(model, column).in_(value))).all()
                        assert {shape.key(tuple_of(shape, r)) for r in found} == {
                            key for key, row in rows.items() if getattr(row, column) in value and want.sees(model, key, sites)
                        }, (model, column)


@pytest.mark.parametrize("seed", range(300, 320))
def test_what_goes_out_is_the_same(connection, seed):
    """Every record in one answer, the hidden ones too, then only what they
    see: an answer with nothing to take out is left as it is."""
    odd = Odd(connection, seed)
    want = plain.Reach(connection, odd.tenant)
    records = [
        {**{c: getattr(row, c) and str(getattr(row, c)) for c in SHAPES[model].ids}, **dict.fromkeys(_ENDS_BY_NAME)}
        for model in KINDS if has_id(model) for row in want.rows[model].values()
    ]
    for sites in odd.some_sites():
        seen = {str(key) for model in KINDS if has_id(model) for key in seen_in(want, model, sites)}
        empty = {
            (str(getattr(row, here)), name) for name, ends in _ENDS_BY_NAME.items() for model, here, there in ends
            for row in want.rows[model].values()
            if getattr(row, there) is not None and str(getattr(row, there)) not in seen
        }
        with RequestSession(connection, join_transaction_mode="create_savepoint") as s:
            limited = limit_session(s, odd.tenant, SiteAccess(sites))
            read_only = {
                key for model, kind in KINDS.items() if kind.of is None and has_id(model)
                for key in seen_in(want, model, sites) if not want.changes(model, key, sites)
            }
            assert set(read_only_ids(s)) == read_only
            for answer in (records, [r for r in records if set(r.values()) - {None} <= seen], records[:2]):
                scrubber, expected = _Scrubber(limited, answer), []
                for record in (r for r in answer if r["id"] in seen):
                    hidden = {name for name, i in record.items() if name.endswith("_id") and i and i not in seen}
                    gone = hidden | {name for name in _ENDS_BY_NAME if (record["id"], name) in empty}
                    left = scrubber.clean([record])[0]
                    assert gone <= set(left.get("_withheld", ())), record
                    assert all(left[name] is None for name in gone)
                    assert {n: v for n, v in left.items() if v is not None} == {
                        **{n: v for n, v in record.items() if v is not None and n not in hidden
                           and not (n == "management_network_id" and n in gone)},
                        **({"_withheld": left["_withheld"]} if gone else {}),
                    }
                    expected.append(left)
                assert scrubber.clean(answer) == expected
                assert scrubber.hides == (expected != answer)


def seen_in(want, model, sites):
    return frozenset(key for key in want.rows[model] if want.sees(model, key, sites))


def tuple_of(shape, record):
    return shape.row(*(getattr(record, name) for name in shape.row._fields))


@pytest.mark.parametrize("seed", range(200, 240))
def test_a_save_is_refused_for_the_same_reason(connection, monkeypatch, seed):
    odd, seen = Odd(connection, seed), []
    before = plain.Reach(connection, odd.tenant)
    check = site_access._check

    def both(session, limited, *reaches):
        after = plain.Reach(session.connection(), odd.tenant)
        code, gone = plain.refusal(before, after, limited.touched, limited.access.site_ids)
        try:
            check(session, limited, *reaches)
            got = None
        except ApiError as exc:
            got = exc
        deleted = [at for at, how in limited.touched.items() if how == "deleted"]
        there = {at for at in limited.dependents if at[1] in before.rows[at[0]]}
        if there <= plain.dependents(before, deleted).keys():
            assert (got and got.code) == code, limited.touched
        else:  # pointed at by this save and deleted by it: never less strict
            assert got or not code, limited.touched
        if gone and got.code == code:
            names = {getattr(session.get(*at), site_access._VANISH[at[0]][0]) for at in gone}
            assert got.params["name"] in names
        seen.append((code, after))
        if got:
            raise got

    monkeypatch.setattr(site_access, "_check", both)
    for _ in range(40):
        savepoint = connection.begin_nested()
        home = odd.random.randrange(len(odd.sites))
        sites = odd.random.choice([frozenset({odd.sites[home]})] * 3 + [frozenset({*odd.sites[:2], odd.sites[home]}), frozenset(odd.sites)])
        with RequestSession(connection, join_transaction_mode="create_savepoint") as s:
            limited = limit_session(s, odd.tenant, SiteAccess(sites, True), writing=True, drops=frozenset({m.SiteSpeedtest}) if odd.random.random() < 0.1 else frozenset())
            seen.clear()
            try:
                for _ in range(odd.random.choice([1, 1, 2, 3])):
                    odd.change(s, home)
                    if odd.random.random() < 0.5:
                        s.flush()
                s.flush()
                if odd.storable(s):
                    s.commit()
            except (IntegrityError, ApiError):
                pass
            else:
                if seen:  # and what they see afterwards is what is there now
                    after = seen[-1][1]
                    for model in (k for k, kind in KINDS.items() if kind.of is None):
                        assert limited.visible(model) == seen_in(after, model, sites), model
        savepoint.rollback()
