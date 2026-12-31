"""Which sites each record touches (#742): `site_reach.py`, on rows written
straight to the database, so every odd case can be there."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from sqlmodel import Session, SQLModel, select

import models as m
from dependencies import engine
from routers._host_site import load_host_sites
from site_reach import KINDS, NOT_DATA, Reach, rows_of

COLOR = "#112233"


class Net:
    """A workspace with a site in Milan and one in Rome."""

    def __init__(self, session: Session):
        self.s = session
        self.tenant = self.add(m.Tenant(name="Acme Labs", slug=f"acme-{uuid4().hex[:6]}"))
        self.milan, self.rome = self.site("milan"), self.site("rome")
        self.lan_milan, self.lan_rome = self.lan(self.milan, 1), self.lan(self.rome, 2)

    def add(self, row):
        if "tenant_id" in type(row).model_fields and not isinstance(row, m.Tenant):
            row.tenant_id = self.tenant
        self.s.add(row)
        self.s.flush()
        return getattr(row, "id", None)

    def site(self, name): return self.add(m.Site(name=name, color=COLOR))
    def lan(self, site, n): return self.add(m.Network(subnet=f"10.{n}.0.0/24", site_id=site))
    def host(self, name="nas", **kw): return self.add(m.Host(hostname=name, **kw))
    def nic(self, host, network=None, **kw): return self.add(m.Interface(host_id=host, network_id=network, **kw))
    def appliance(self, site, kind="switch"): return self.add(m.NetworkAppliance(name=f"sw-{uuid4().hex[:5]}", kind=kind, site_id=site))
    def port(self, appliance, n=1): return self.add(m.AppliancePort(appliance_id=appliance, number=n))

    def reach(self) -> Reach:
        self.s.flush()
        return Reach(rows_of(self.s.connection, self.tenant))


@pytest.fixture
def net(_server):
    with Session(engine) as s:
        yield Net(s)
        s.rollback()


def _sees(net: Net, model, key, *sites) -> bool:
    return net.reach().sees(model, key, frozenset(sites))


def _changes(net: Net, model, key, *sites) -> bool:
    return net.reach().changes(model, key, frozenset(sites))


def test_every_table_of_a_workspace_is_decided():
    """A table with a `tenant_id`, or hanging from one that has it, is in
    `KINDS` or in `NOT_DATA`."""
    decided = {model.__tablename__ for model in KINDS}
    ours = {t.name for t in SQLModel.metadata.tables.values() if "tenant_id" in t.c}
    ours |= {
        t.name for t in SQLModel.metadata.tables.values()
        for fk in t.foreign_keys if fk.column.table.name in decided
    }
    assert ours - decided == set(NOT_DATA) & ours
    assert not decided & set(NOT_DATA)


def test_a_host_is_at_every_site_of_its_interfaces(net):
    host = net.host()
    a, b, loose = net.nic(host, net.lan_milan), net.nic(host, net.lan_rome), net.nic(host)
    assert net.reach().at(m.Host, host) == {net.milan, net.rome}
    assert _sees(net, m.Host, host, net.milan) and not _changes(net, m.Host, host, net.milan)
    assert _changes(net, m.Host, host, net.milan, net.rome)
    assert _sees(net, m.Interface, a, net.milan) and not _sees(net, m.Interface, b, net.milan)
    # Nobody can say at which of the two sites this one is.
    assert not _sees(net, m.Interface, loose, net.milan)
    assert _sees(net, m.Interface, loose, net.milan, net.rome)


def test_a_host_at_no_site_is_hidden(net):
    host = net.host()
    nic = net.nic(host)
    assert net.reach().at(m.Host, host) == frozenset()
    assert not _sees(net, m.Host, host, net.milan, net.rome)
    assert not _sees(net, m.Interface, nic, net.milan, net.rome)


def test_no_sites_left_sees_nothing(net):
    host = net.host()
    net.nic(host, net.lan_milan)
    assert not any(net.reach().visible(frozenset()).values())


def test_a_host_without_a_vote_is_where_its_nodes_then_its_cluster_are(net):
    cluster = net.add(m.Cluster(name="pve", kind="proxmox"))
    node = net.host("node", cluster_id=cluster)
    net.nic(node, net.lan_milan)
    vm = net.host("vm", kind="virtual")
    net.add(m.HostParent(vm_host_id=vm, parent_host_id=node))
    mate = net.host("mate", cluster_id=cluster)
    reach = net.reach()
    assert reach.at(m.Host, vm) == reach.at(m.Host, mate) == {net.milan}
    other = net.host("node-2", cluster_id=cluster)
    net.nic(other, net.lan_rome)
    net.add(m.HostParent(vm_host_id=vm, parent_host_id=other))
    assert net.reach().at(m.Host, vm) == frozenset()  # they disagree


def test_the_single_site_of_a_host_is_the_one_the_app_derives(net):
    """`host_sites` and `_host_site.py` never disagree."""
    cluster = net.add(m.Cluster(name="k8s", kind="k8s"))
    hosts = [net.host(f"h{i}", cluster_id=cluster if i % 2 else None) for i in range(6)]
    net.nic(hosts[0], net.lan_milan)
    net.nic(hosts[1], net.lan_rome)
    net.nic(hosts[2], net.lan_rome), net.nic(hosts[2], net.lan_milan)
    rented = net.nic(hosts[4])
    net.add(m.PublicAddress(address="203.0.113.9", site_id=net.rome, interface_id=rented))
    reach = net.reach()
    app = load_host_sites(net.s, hosts)
    for host in hosts:
        found = reach.at(m.Host, host)
        assert (next(iter(found)) if len(found) == 1 else None) == app.get(host)


def test_a_bond_member_follows_its_bond(net):
    host = net.host()
    net.nic(host, net.lan_milan)
    bond = net.add(m.Bond(name="bond0", mode="lacp", host_id=host))
    device = net.nic(host, net.lan_rome, represents_bond_id=bond)
    member = net.nic(host, bond_id=bond)
    reach = net.reach()
    assert reach.at(m.Interface, member) == reach.at(m.Interface, device) == reach.at(m.Bond, bond) == {net.rome}


def test_a_cable_is_seen_from_either_end_and_changed_with_both(net):
    here, there = net.port(net.appliance(net.milan)), net.port(net.appliance(net.rome))
    cable = net.add(m.ApplianceLink(port_id=here, peer_port_id=there))
    assert _sees(net, m.ApplianceLink, cable, net.milan) and _sees(net, m.ApplianceLink, cable, net.rome)
    assert not _changes(net, m.ApplianceLink, cable, net.milan)
    assert _changes(net, m.ApplianceLink, cable, net.milan, net.rome)


def test_a_vpn_is_at_both_its_sites(net):
    vpn = net.add(m.SiteVpn(site_a_id=net.milan, site_b_id=net.rome, ip_a="10.9.0.1", ip_b="10.9.0.2"))
    assert _sees(net, m.SiteVpn, vpn, net.milan) and not _changes(net, m.SiteVpn, vpn, net.milan)
    assert not _sees(net, m.SiteVpn, vpn, net.site("turin"))


def test_what_is_shared_is_seen_and_not_changed(net):
    wifi, own = net.add(m.Wifi(ssid="corp")), net.add(m.Wifi(ssid="guests"))
    for network in (net.lan_milan, net.lan_rome):
        net.add(m.NetworkWifi(network_id=network, wifi_id=wifi))
    net.add(m.NetworkWifi(network_id=net.lan_milan, wifi_id=own))
    lost = net.add(m.Wifi(ssid="nowhere"))
    assert _sees(net, m.Wifi, wifi, net.milan) and not _changes(net, m.Wifi, wifi, net.milan)
    assert _changes(net, m.Wifi, own, net.milan)
    assert not _sees(net, m.Wifi, lost, net.milan, net.rome)


def test_a_mesh_shows_the_part_at_their_sites(net):
    mesh_range = net.add(m.Network(subnet="100.64.0.0/24", kind="mesh"))
    mesh = net.add(m.Overlay(name="mesh", provider="wireguard", topology="mesh", network_id=mesh_range))
    host = net.host()
    net.nic(host, net.lan_milan)
    on_mesh = net.nic(host, mesh_range)
    here = net.add(m.OverlayMember(overlay_id=mesh, name="a", host_id=host, kind="server"))
    there = net.add(m.OverlayMember(overlay_id=mesh, name="b", appliance_id=net.appliance(net.rome), kind="server"))
    laptop = net.add(m.OverlayMember(overlay_id=mesh, name="laptop", kind="user_device"))
    milan = {net.milan}
    assert _sees(net, m.Overlay, mesh, *milan) and _sees(net, m.Network, mesh_range, *milan)
    assert _sees(net, m.OverlayMember, here, *milan) and _sees(net, m.Interface, on_mesh, *milan)
    assert not _sees(net, m.OverlayMember, there, *milan)
    assert not _sees(net, m.OverlayMember, laptop, net.milan, net.rome)
    # The mesh itself and its range are never theirs to change.
    both = (net.milan, net.rome)
    assert not _changes(net, m.Overlay, mesh, *both) and not _changes(net, m.Network, mesh_range, *both)


def test_a_page_is_never_theirs_and_a_site_is(net):
    page = net.add(m.Page(title="Notes", body="", revision=1))
    assert not _sees(net, m.Page, page, net.milan, net.rome)
    assert not _changes(net, m.Page, page, net.milan, net.rome)
    assert _sees(net, m.Site, net.milan, net.milan) and _changes(net, m.Site, net.milan, net.milan)
    assert not _sees(net, m.Site, net.rome, net.milan) and not _changes(net, m.Site, net.rome, net.milan)


def test_another_workspace_is_not_in_it(net):
    both = frozenset({net.milan, net.rome})
    first = net.reach().visible(both)
    other = Net(net.s)
    assert net.reach().at(m.Network, other.lan_milan) == frozenset()
    assert net.reach().visible(both | {other.milan, other.rome}) == first
