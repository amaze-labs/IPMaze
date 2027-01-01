"""What an access kept to some sites costs doesn't grow with the rest of the
workspace (#742): the same trips to the database and the same rows, counted and
not timed."""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import event
from sqlmodel import Session

import models as m
import site_rows
from dependencies import engine
from tests.test_site_routes import acme, erin, keep  # noqa: F401 (fixtures)
from tests.test_site_writes import milan_only, world  # noqa: F401 (fixtures)

READS = ("site-access", "sites", "networks", "hosts", "hosts/overview", "interfaces", "appliances", "wifis", "topology")


@pytest.fixture
def cost(monkeypatch):
    """The statements a call runs, and the rows its sites are worked out from."""
    done = {"statements": 0, "read": 0}
    read = site_rows.Rows._read

    def counted(rows):
        before = rows.read
        read(rows)
        done["read"] += rows.read - before

    def statement(*_):
        done["statements"] += 1

    monkeypatch.setattr(site_rows.Rows, "_read", counted)
    # Old audit rows go at one write in fifty, by chance.
    monkeypatch.setattr("audit.prune_audit", lambda *_: None)
    event.listen(engine, "before_cursor_execute", statement)

    def of(call, *args, **kw) -> tuple[int, int]:
        done.update(statements=0, read=0)
        r = call(*args, **kw)
        assert r.status_code == 200, (args, r.text)
        return done["statements"], done["read"]

    yield of
    event.remove(engine, "before_cursor_execute", statement)


def _grow(tenant: UUID, rome: dict, many: int) -> None:
    """More of everything elsewhere: hosts on a network, in a cluster, on a
    node, and with nothing at all that says where they are."""
    lan, cluster, node = (UUID(rome[name]) for name in ("lan", "cluster", "node"))
    with Session(engine) as s:
        for n in range(many):
            here = m.Host(hostname=f"far-{n}", kind="physical", tenant_id=tenant)
            member = m.Host(hostname=f"member-{n}", kind="physical", tenant_id=tenant, cluster_id=cluster)
            guest = m.Host(hostname=f"guest-{n}", kind="virtual", tenant_id=tenant)
            lost = m.Host(hostname=f"lost-{n}", kind="physical", tenant_id=tenant)
            site = m.Site(name=f"far-{n}", tenant_id=tenant, color="#112233")
            s.add_all([here, member, guest, lost, site])
            s.flush()
            s.add_all([
                m.Interface(host_id=here.id, name="eth0", network_id=lan, ip=f"10.2.0.{50 + n}", tenant_id=tenant),
                m.Interface(host_id=lost.id, name="eth0", tenant_id=tenant),
                m.HostParent(vm_host_id=guest.id, parent_host_id=node),
                m.Network(subnet=f"10.99.{n}.0/24", site_id=site.id, tenant_id=tenant),
            ])
        s.commit()


def test_the_cost_does_not_grow_with_the_workspace(world, milan_only, acme, user_client, cost):  # noqa: F811
    milan, rome, _ = world
    tenant = UUID(str(acme))

    def costs() -> dict[str, tuple[int, int]]:
        with Session(engine) as s:  # one to delete, the same every time
            twin = m.Host(hostname="twin", kind="physical", tenant_id=tenant)
            s.add(twin)
            s.flush()
            s.add(m.Interface(
                host_id=twin.id, name="eth0", network_id=UUID(milan["lan"]), ip="10.1.0.200", tenant_id=tenant,
            ))
            gone = str(twin.id)
            s.commit()
        host = f"/api/hosts/{milan['node']}"
        found = {"delete": cost(milan_only.delete, f"/api/hosts/{gone}")}
        found.update((path, cost(milan_only.get, f"/api/{path}")) for path in READS)
        found["one"] = cost(milan_only.get, host)
        found["save"] = cost(milan_only.put, host, json={"description": gone})
        return found

    for path in READS:  # what is prepared once
        milan_only.get(f"/api/{path}")
    before = costs()
    _grow(tenant, rome, 60)
    assert costs() == before
