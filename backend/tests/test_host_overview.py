"""Host overview: the site rule shared with the topology, the aggregated
/api/hosts/overview row, and external_source on host reads."""

from types import SimpleNamespace
from uuid import uuid4

from routers._host_site import derive_host_sites


def _iface(host_id, network_id):
    return SimpleNamespace(host_id=host_id, network_id=network_id)


def _net(site_id):
    return SimpleNamespace(id=uuid4(), site_id=site_id)


def test_derive_host_sites_single_many_overlay_and_none():
    a, b = uuid4(), uuid4()
    na, nb, nov = _net(a), _net(b), _net(b)
    nets = {n.id: n for n in (na, nb, nov)}
    h1, h2, h3, h4 = uuid4(), uuid4(), uuid4(), uuid4()
    ifaces = [
        _iface(h1, na.id), _iface(h1, na.id),          # one site
        _iface(h2, na.id), _iface(h2, nb.id),          # two sites → ambiguous
        _iface(h3, na.id), _iface(h3, nov.id),         # overlay does not vote
        _iface(h4, None),                              # no network → no vote
    ]
    got = derive_host_sites(ifaces, nets, {nov.id})
    assert got[h1] == a
    assert got[h2] is None
    assert got[h3] == a
    assert got.get(h4) is None


def test_host_reads_carry_external_source(api):
    h = api.host("mirrored", external_source="omada", external_id="abc")
    assert h["external_source"] == "omada"
    one = api.c.get(f"/api/hosts/{h['id']}").json()
    assert one["external_source"] == "omada" and one["external_id"] == "abc"
    listed = {r["id"]: r for r in api.c.get("/api/hosts").json()}
    assert listed[h["id"]]["external_source"] == "omada"
