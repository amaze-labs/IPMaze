"""GET /api/search/choices (#752): who is eligible for each purpose, in which
order, what the chosen ones say, and what a kept member is never told."""

from __future__ import annotations

import json
from uuid import uuid4

import pytest
from sqlalchemy import event
from sqlmodel import Session, select

import models as m
from dependencies import engine
from tests.test_search import filled, shared  # noqa: F401 (fixtures)
from tests.test_search_cases import uid
from tests.test_site_routes import acme, erin, keep  # noqa: F401 (fixtures)


def ask(client, purpose: str, **params) -> dict:
    r = client.get("/api/search/choices", params={"purpose": purpose, "limit": 50, **params})
    assert r.status_code == 200, r.text
    return r.json()


def label(row: dict) -> str:
    """`nas-01/eth0`, `rt-a/1`, `nas-01`."""
    name = str(row["port"]["number"]) if "port" in row else row["name"]
    return f"{row['owner']}/{name}" if "owner" in row else name


def offered(client, purpose: str, **params) -> list[str]:
    return [label(row) for row in ask(client, purpose, **params)["choices"]]


def add(*rows) -> None:
    """More of the same workspace: saved one by one, as the one `fill` made."""
    with Session(engine) as s:
        site = s.exec(select(m.Site).where(m.Site.id == uid("site-a"))).one()
        for row in rows:
            for field in {"user_id", "tenant_id"} & type(row).model_fields.keys():
                setattr(row, field, getattr(site, field))
            s.add(row)
            s.flush()
        s.commit()


def change(model, name: str, **values) -> None:
    with Session(engine) as s:
        row = s.get(model, uid(name))
        for field, value in values.items():
            setattr(row, field, value)
        s.add(row)
        s.commit()


def nic(host: str, name: str, network: str | None = None, **kw) -> m.Interface:
    return m.Interface(
        id=uid(f"{host}/{name}"), host_id=uid(host), name=name, network_id=network and uid(network),
        **{"addressing": "static" if kw.get("ip") else "none", **kw},
    )


def port(appliance: str, number: int, **kw) -> m.AppliancePort:
    return m.AppliancePort(
        id=uid(f"{appliance}/{number}"), appliance_id=uid(appliance), number=number,
        **{"printed_number": number or None, **kw},
    )


# --------------------------------------------------------------- cables


def test_an_interface_a_cable_may_end_in(filled):  # noqa: F811
    """A physical host's, free, no tunnel, at the same site or at none known."""
    here = ["nas-01/eth0", "nas-01/eth1", "node-1/eth0", "roaming/eth0", "web-01/eth0"]
    assert offered(filled, "interface", port_id=uid("rt-a/2")) == here
    add(
        nic("node-1", "cabled", "a-20"), nic("node-1", "linked", "a-20"), nic("node-2", "linked"),
        nic("node-1", "on-air", "a-20", wifi_id=uid("wifi-home")), nic("vm-on-node", "eth0", "a-20"),
        m.Bond(id=uid("bond0"), name="bond0", mode="802.3ad", host_id=uid("node-1")),
        nic("node-1", "bond0", "a-20", represents_bond_id=uid("bond0")),
        nic("node-1", "wg0", "mesh-1"), nic("node-1", "far", "b-20"), nic("node-2", "spare"),
        m.ApplianceLink(port_id=uid("rt-a/3"), peer_interface_id=uid("node-1/cabled")),
        m.HostLink(interface_a_id=uid("node-1/linked"), interface_b_id=uid("node-2/linked")),
    )
    # `node-2` has no network: it is where its cluster's other member is, and
    # that is two sites now, so nobody knows.
    assert offered(filled, "interface", port_id=uid("rt-a/2")) == [
        "nas-01/eth0", "nas-01/eth1", "node-1/eth0", "node-2/spare", "roaming/eth0", "web-01/eth0"]
    # From an interface: never another one of the same host.
    assert offered(filled, "interface", interface_id=uid("node-1/eth0")) == [
        "nas-01/eth0", "nas-01/eth1", "node-2/spare", "roaming/eth0", "web-01/eth0"]


def test_a_site_is_derived_before_it_is_compared(filled):  # noqa: F811
    """With no network of its own an interface is where its host is: by the
    others, by its cluster, or by where its public addresses come in."""
    add(nic("nas-a", "spare"), nic("nas-b", "spare"), nic("node-2", "spare"), nic("a-web", "spare"))
    spare = [n for n in offered(filled, "interface", port_id=uid("rt-a/2"), q="spare")]
    assert spare == ["a-web/spare", "nas-01/spare", "node-2/spare"]
    add(port("rt-b", 1))
    found = ask(filled, "interface", port_id=uid("rt-b/1"))["choices"]
    assert [label(r) for r in found] == ["a-web/spare", "nas-01/eth0", "nas-01/spare", "roaming/eth0"]
    assert [r.get("site") for r in found] == [None, "site-b", "site-b", None]


def test_the_rows_past_the_first_block_are_looked_at(filled, monkeypatch):  # noqa: F811
    from routers import search_choices

    add(*(nic("rented-1", f"spare-{i}") for i in range(6)), nic("web-10", "spare"))
    monkeypatch.setattr(search_choices, "_SITE_BLOCK", 3)
    assert offered(filled, "interface", port_id=uid("rt-a/2"), q="spare") == ["web-10/spare"]


def test_the_ends_that_take_the_same_plug_come_first(filled):  # noqa: F811
    """Before the cut; the others only when asked for, and said to be."""
    change(m.Interface, "nas-a/eth0", media="SFP+", speed="10G")
    change(m.Interface, "web-01/eth0", media="RJ45", speed="1G")
    change(m.Interface, "node-1/eth0", media="SFP+")
    here = {"port_id": uid("rt-a/2")}
    assert offered(filled, "interface", **here) == ["nas-01/eth1", "roaming/eth0", "web-01/eth0"]
    every = ask(filled, "interface", all=True, **here)["choices"]
    assert [label(r) for r in every if not r.get("other")] == ["nas-01/eth1", "roaming/eth0", "web-01/eth0"]
    assert [label(r) for r in every if r.get("other")] == ["nas-01/eth0", "node-1/eth0"]
    assert every[-1]["other"] and every[-1]["media"] == "SFP+"
    assert offered(filled, "interface", all=True, limit=3, **here) == ["nas-01/eth1", "roaming/eth0", "web-01/eth0"]
    # An end whose type nobody recorded goes with anything.
    change(m.AppliancePort, "rt-a/2", media=None)
    assert len(offered(filled, "interface", **here)) == 5


def test_an_appliance_a_cable_may_end_in(filled):  # noqa: F811
    assert offered(filled, "appliance", port_id=uid("rt-a/2")) == ["sw-core"]
    assert offered(filled, "appliance", interface_id=uid("nas-a/eth0")) == ["rt-a", "sw-core"]
    change(m.NetworkAppliance, "sw-core", virtual=True)
    assert offered(filled, "appliance", interface_id=uid("nas-a/eth0")) == ["rt-a"]
    # From an interface that may be anywhere, every box.
    assert offered(filled, "appliance", interface_id=uid("roaming/eth0")) == ["ap-hall", "rt-a", "rt-b"]


def test_what_a_row_says(filled):  # noqa: F811
    change(m.Interface, "nas-a/eth0", media="RJ45", speed="2.5G")
    row = ask(filled, "interface", port_id=uid("rt-a/2"), q="nas eth0")["choices"]
    assert row == [{
        "kind": "interface", "id": str(uid("nas-a/eth0")), "name": "eth0", "owner": "nas-01",
        "owner_id": str(uid("nas-a")), "owner_type": "physical", "address": "10.20.0.5", "addressing": "static",
        "subnet": "10.20.0.0/24", "place": {"site": "site-a"}, "site": "site-a",
        "site_id": str(uid("site-a")), "media": "RJ45", "speed": "2.5G",
    }]


# ---------------------------------------------------------------- words


@pytest.mark.parametrize(("q", "found"), [
    ("nas-01 · eth1", ["nas-01/eth1"]),
    ("eth1 nas", ["nas-01/eth1"]),
    ("vlan 20 node", ["node-1/eth0"]),
    ("10.20.0.5", ["nas-01/eth0", "nas-01/eth1"]),
    ("020000000001", ["nas-01/eth0"]),
    ("02-00-00-00-00-01", ["nas-01/eth0"]),
    ("site-a web", ["web-01/eth0"]),
    ("nas web", []),
    ("%", []),
])
def test_every_word_is_somewhere_in_the_row(filled, q, found):  # noqa: F811
    assert offered(filled, "interface", port_id=uid("rt-a/2"), q=q) == found


def test_what_it_takes(filled):  # noqa: F811
    def status(**params):
        return filled.get("/api/search/choices", params=params).status_code

    assert status() == status(purpose="toaster") == 422
    assert status(purpose="host", q="a" * 201) == status(purpose="host", limit=51) == 422
    assert status(purpose="host", chosen=[str(uuid4())] * 101) == 422
    assert ask(filled, "host", q="nas\x00") == {"choices": [], "chosen": []}
    for purpose in ("interface", "appliance", "uplink", "bridge", "bond", "mesh_peer"):
        r = filled.get("/api/search/choices", params={"purpose": purpose})
        assert (r.status_code, r.json()["code"]) == (422, "choice_context_missing"), purpose
    for purpose, field, code in (
        ("interface", "port_id", "port"), ("appliance", "interface_id", "interface"), ("node", "host_id", "host"),
        ("uplink", "appliance_id", "appliance"), ("bridge", "appliance_id", "appliance"), ("bond", "bond_id", "bond"),
        ("mesh_peer", "site_id", "site"), ("address_holder", "site_id", "site"),
    ):
        r = filled.get("/api/search/choices", params={"purpose": purpose, field: str(uuid4())})
        assert (r.status_code, r.json()["code"]) == (404, f"{code}_not_found"), purpose


# --------------------------------------------------------------- chosen


def test_the_chosen_ones_come_back_whatever_they_are(filled):  # noqa: F811
    """Not eligible, not matching, of another kind of row: apart, in the order
    they were named, and one that is gone is not there."""
    gone = uuid4()
    chosen = [uid("nas-b/eth0"), gone, uid("nas-a/eth0")]
    answer = ask(filled, "interface", port_id=uid("rt-a/2"), q="web", chosen=chosen)
    assert [label(r) for r in answer["choices"]] == ["web-01/eth0"]
    assert [(r["id"], r["site"]) for r in answer["chosen"]] == [
        (str(uid("nas-b/eth0")), "site-b"), (str(uid("nas-a/eth0")), "site-a")]
    answer = ask(filled, "address_holder", q="nothing", chosen=[uid("vip-web"), uid("rt-a/2"), uid("lb-one")])
    assert answer["choices"] == []
    assert [r["kind"] for r in answer["chosen"]] == ["vip", "port", "appliance"]


def test_the_chosen_ones_apart_take_no_place_among_the_first(filled):  # noqa: F811
    every = ask(filled, "host")["choices"]
    first = [r["id"] for r in every[:2]]
    answer = ask(filled, "host", limit=2, chosen=first)
    assert [r["id"] for r in answer["choices"]] == first
    answer = ask(filled, "host", limit=2, chosen=first, apart=True)
    assert [r["id"] for r in answer["choices"]] == [r["id"] for r in every[2:4]]
    assert [r["id"] for r in answer["chosen"]] == first


# ---------------------------------------------------------------- hosts


def test_a_node_is_physical_and_of_the_cluster_of_the_first(filled):  # noqa: F811
    assert offered(filled, "node", q="node") == ["node-1", "node-2"]
    assert offered(filled, "node", q="pve") == ["node-1", "node-2"]
    assert offered(filled, "node", host_id=uid("node-1")) == ["node-1", "node-2"]
    alone = offered(filled, "node", host_id=uid("a-web"))
    assert "a-web" in alone and not {"node-1", "node-2", "vm-on-node"} & set(alone)
    assert ask(filled, "node", q="node-2")["choices"] == [{
        "kind": "host", "id": str(uid("node-2")), "name": "node-2", "type": "physical",
        "role": "server", "description": "No address yet", "cluster": "pve", "cluster_id": str(uid("pve")), "site": "site-a",
        "site_id": str(uid("site-a")),
    }]


def test_hosts_of_one_name_are_told_apart(filled):  # noqa: F811
    rows = [r for r in ask(filled, "host", q="nas-01")["choices"] if r["name"] == "nas-01"]
    assert {(r["id"], r["site"], r["address"]) for r in rows} == {
        (str(uid("nas-a")), "site-a", "10.20.0.5"), (str(uid("nas-b")), "site-b", "10.20.0.5")}
    assert "vm-on-node" in offered(filled, "host", q="vm")


def test_a_record_for_a_page_is_a_host_or_an_appliance(filled):  # noqa: F811
    assert offered(filled, "record", q="site-b") == ["nas-01", "rt-b"]


def test_who_may_route_a_site_into_a_mesh(filled):  # noqa: F811
    add(nic("nas-a", "wg0", "mesh-1", ip="100.64.0.9"))
    rows = ask(filled, "mesh_peer", site_id=uid("site-a"), network_id=uid("mesh-1"))["choices"]
    assert [label(r) for r in rows] == ["nas-01", "node-1", "node-2", "vm-on-node", "web-01", "rt-a", "sw-core"]
    assert (rows[0]["interface"], rows[0]["interface_id"], rows[0]["address"]) == (
        "wg0", str(uid("nas-a/wg0")), "100.64.0.9")
    assert "interface_id" not in rows[1]
    assert offered(filled, "mesh_peer", site_id=uid("site-a"), q="zfs") == ["nas-01"]
    assert offered(filled, "mesh_peer", site_id=uid("cloud-a")) == []


# -------------------------------------------------------------- bridges


def test_a_bridge_is_on_the_host_or_on_the_nodes_of_the_vm(filled):  # noqa: F811
    add(
        nic("node-1", "vmbr0"), nic("node-1", "vmbr1"), nic("node-2", "vmbr0"),
        m.Bond(id=uid("bond0"), name="bond0", mode="802.3ad", host_id=uid("node-1")),
        nic("node-1", "member", bond_id=uid("bond0"), bond_order=0),
        nic("vm-on-node", "ens18"), nic("vm-on-node", "br0"),
    )
    assert offered(filled, "bridge", interface_id=uid("node-1/eth0")) == ["node-1/vmbr0", "node-1/vmbr1"]
    change(m.Interface, "node-1/eth0", bridged_to_interface_id=uid("node-1/vmbr0"))
    assert offered(filled, "bridge", interface_id=uid("node-1/eth0")) == ["node-1/vmbr1"]
    vm = {"interface_id": uid("vm-on-node/ens18")}
    assert offered(filled, "bridge", **vm) == [
        "vm-on-node/br0", "node-1/eth0", "node-1/member", "node-1/vmbr0", "node-1/vmbr1"]
    add(m.InterfaceBridge(vm_interface_id=uid("vm-on-node/ens18"), bridge_interface_id=uid("node-1/vmbr0")))
    assert offered(filled, "bridge", q="vmbr", **vm) == ["node-1/vmbr1"]
    # A virtual appliance's nodes.
    add(m.ApplianceParent(appliance_id=uid("rt-b"), host_id=uid("node-2")))
    assert offered(filled, "bridge", appliance_id=uid("rt-b")) == ["node-2/vmbr0"]


# -------------------------------------------------------------- uplinks


def test_what_an_access_point_may_go_through(filled):  # noqa: F811
    def ap(name, **kw):
        return m.NetworkAppliance(id=uid(name), name=name, kind="ap", site_id=uid("site-a"), **kw)

    add(
        ap("ap-1"), ap("ap-2", wireless_uplink_id=uid("ap-1")), ap("ap-3", wireless_uplink_id=uid("ap-2")), ap("ap-4"),
        port("ap-1", 0), port("sw-core", 5), m.ApplianceLink(port_id=uid("ap-1/0"), peer_port_id=uid("sw-core/5")),
    )
    assert offered(filled, "uplink", appliance_id=uid("ap-4")) == ["ap-1", "ap-2", "ap-3"]
    # Not itself, nor what reaches the network through it.
    assert offered(filled, "uplink", appliance_id=uid("ap-2")) == ["ap-1", "ap-4"]
    change(m.NetworkAppliance, "rt-a", integrated_ap=True)
    rows = ask(filled, "uplink", appliance_id=uid("ap-4"))["choices"]
    assert [r["name"] for r in rows] == ["ap-1", "ap-2", "ap-3", "rt-a"]
    cable = {"owner": "sw-core", "owner_type": "switch", "port": {"number": 5, "printed_number": 5}}
    assert [r.get("uplink") for r in rows] == [
        {"through": [], **cable}, {"through": ["ap-1"], **cable}, {"through": ["ap-2", "ap-1"], **cable}, None]


# ------------------------------------------- a host's name and its site


def test_a_host_is_found_by_its_name_and_its_site(filled):  # noqa: F811
    """The site it is shown at: its addresses', else its node's, else its
    cluster's (`derive_host_sites`)."""
    add(
        m.Cluster(id=uid("k8s"), name="k8s", type="kubernetes"),
        m.Host(id=uid("k8s-1"), hostname="k8s-1", kind="physical", role="server", cluster_id=uid("k8s")),
        nic("k8s-1", "eth0", "a-20", ip="10.20.0.201"),
        m.Host(id=uid("k8s-2"), hostname="k8s-2", kind="physical", role="server", cluster_id=uid("k8s"),
               description="Spare node"),
    )
    rows = ask(filled, "host")["choices"]
    sites = {r["site"] for r in rows if "site" in r}
    assert len(sites) > 1
    shown = {r["id"]: r.get("site") for r in rows}
    assert [shown[str(uid(n))] for n in ("nas-a", "vm-on-node", "k8s-2")] == ["site-a"] * 3
    for row in rows:
        for site in sites:
            for q in (f"{row['name']} {site}", f"{site.upper()} · {row['name']}"):
                found = [r["id"] for r in ask(filled, "host", q=q)["choices"]]
                assert (row["id"] in found) == (row.get("site") == site), q
    # Each word where it is: the site's, the description, the name.
    assert offered(filled, "host", q="a k8s spare site") == ["k8s-2"]
    assert offered(filled, "record", q="k8s-2 site-a") == ["k8s-2"]
    # All of them the host's own: no site has to say one.
    assert offered(filled, "host", q="node k8s") == ["k8s-2"]
    assert offered(filled, "host", q="k8s-2 site-a nowhere") == []
    # Half typed: what parts the two is not a word.
    assert offered(filled, "host", q="nas-01 ·") == ["nas-01", "nas-01", "nas-010"]


def test_the_site_of_a_host_is_searched_only_where_it_is_seen(shared, erin, keep):  # noqa: F811
    assert offered(shared, "host", q="nas-01 site-a") == ["nas-01"]
    keep(uid("site-b"))
    assert offered(erin, "host", q="nas-01 site-b") == ["nas-01"]
    assert offered(erin, "host", q="nas-01 site-a") == []


# ---------------------------------------------------------------- bonds


def test_the_other_end_of_a_bond(filled):  # noqa: F811
    def bond(name, **kw):
        return m.Bond(id=uid(name), name=name, mode="802.3ad", **kw)

    add(
        bond("host-bond", host_id=uid("node-1")), bond("other-host", host_id=uid("nas-a")),
        bond("copper", appliance_id=uid("rt-a")), bond("fiber", appliance_id=uid("sw-core")),
        nic("node-1", "p0", bond_id=uid("host-bond"), bond_order=0, media="SFP+"),
        nic("node-1", "p1", bond_id=uid("host-bond"), bond_order=1, media="RJ45"),
        # Ordered the other way round than they are numbered.
        port("sw-core", 7, bond_id=uid("fiber"), bond_order=1, media="RJ45"),
        port("sw-core", 8, bond_id=uid("fiber"), bond_order=0, media="SFP28", speed="25G"),
        port("rt-a", 7, bond_id=uid("copper"), bond_order=0, media="RJ45"),
    )
    rows = ask(filled, "bond", bond_id=uid("host-bond"))["choices"]
    assert [(label(r), r.get("other")) for r in rows] == [("sw-core/fiber", None), ("rt-a/copper", True)]
    assert rows[0]["members"] == [{"media": "SFP28", "speed": "25G"}, {"media": "RJ45"}]
    # Both of the others start with a fiber end, and this one is copper.
    assert offered(filled, "bond", bond_id=uid("copper")) == ["nas-01/other-host", "node-1/host-bond", "sw-core/fiber"]


def test_a_bond_of_any_number_of_members_has_another_end(filled):  # noqa: F811
    """One condition per member was more than SQLite takes."""
    n = 600

    def bond(name, **kw):
        return m.Bond(id=uid(name), name=name, mode="802.3ad", **kw)

    def ports(appliance, name, **last):
        return [port(appliance, 100 + i, bond_id=uid(name), bond_order=i, **({"media": "SFP+"} | (last if i == n - 1 else {})))
                for i in range(n)]

    add(
        bond("wide", host_id=uid("node-1")), bond("a-last", appliance_id=uid("rt-a")), bond("z-same", appliance_id=uid("sw-core")),
        *(nic("node-1", f"w{i:03}", bond_id=uid("wide"), bond_order=i, media="SFP28") for i in range(n)),
        *ports("rt-a", "a-last", media="RJ45"), *ports("sw-core", "z-same", media=None),
    )
    # Only the last pair of the first one is of two plugs.
    assert offered(filled, "bond", bond_id=uid("wide")) == ["sw-core/z-same", "rt-a/a-last"]
    assert offered(filled, "bond", bond_id=uid("a-last")) == ["sw-core/z-same", "node-1/wide"]


# ----------------------------------------------------- public addresses


def test_who_may_have_a_public_address(filled):  # noqa: F811
    site = {"site_id": uid("site-a")}
    add(port("sw-core", 1))
    # What usually does: a router's ports, the one on the Internet first, and
    # the hosts with a line of their own.
    assert offered(filled, "address_holder", **site) == ["rt-a/1", "rt-a/2", "rt-a/3", "roaming/eth0"]
    every = offered(filled, "address_holder", all=True, **site)
    assert every == [
        "rt-a/1", "rt-a/2", "rt-a/3", "sw-core/1", "nas-01/eth0", "nas-01/eth1", "node-1/eth0", "roaming/eth0",
        "web-01/eth0", "😀box/eth0", "ha", "www"]
    add(nic("a-web", "eth0", "one-1", ip="10.50.1.4"))
    cloud = offered(filled, "address_holder", site_id=uid("cloud-a"))
    assert cloud == ["lb-one", "a-web/eth0", "roaming/eth0", "😀box/eth0"]
    assert {"lb-one", "rt-a/1", "nas-01/eth0", "www"} <= set(offered(filled, "address_holder"))


def test_a_port_is_found_by_the_number_its_device_prints(filled):  # noqa: F811
    add(port("sw-core", 1, number_prefix="1/2/"), port("sw-core", 2, number_prefix="1/1/", printed_number=12),
        port("sw-core", 3))
    site = {"site_id": uid("site-a"), "all": True}
    (row,) = ask(filled, "address_holder", q="sw-core 1/2/1", **site)["choices"]
    assert row["port"]["number_prefix"] == "1/2/" and row["port"]["printed_number"] == 1
    assert offered(filled, "address_holder", q="1/1/12", **site) == ["sw-core/2"]
    # A device that counts once has no prefix to say.
    (row,) = ask(filled, "address_holder", q="sw-core port 3", **site)["choices"]
    assert "number_prefix" not in row["port"]


def test_an_unnumbered_port_is_found_by_the_name_it_is_shown_with(filled):  # noqa: F811
    """Its media and its rank (`_port_name.py`), however many there are."""
    add(*(port("sw-core", n, media="SFP+", printed_number=None) for n in range(10, 38)))
    change(m.AppliancePort, "sw-core/12", label="to the roof")
    change(m.AppliancePort, "sw-core/13", printed_number=1)
    add(
        port("sw-core", 40, media="USB", printed_number=None),
        port("sw-core", 41, printed_number=None), port("sw-core", 42, printed_number=None),
        m.NetworkAppliance(id=uid("ap-z"), name="ap-z", kind="ap", site_id=uid("site-a")),
        port("ap-z", 0, media="RJ45"), *(port("ap-z", n, media="RJ45", printed_number=None) for n in (1, 2)),
    )
    site = {"site_id": uid("site-a"), "all": True}
    ports = [r for r in ask(filled, "address_holder", q="sw-core SFP+ 21", **site)["choices"] if "port" in r]
    assert [(r["owner"], r["port"]["number"], r["port"]["unnumbered_index"]) for r in ports] == [("sw-core", 31, 21)]
    # Every one that has a rank, by the name the API's own answer gives it.
    with Session(engine) as s:
        ids = list(s.exec(select(m.AppliancePort.id).where(
            m.AppliancePort.appliance_id.in_([uid("sw-core"), uid("ap-z")]))))
    rows = ask(filled, "address_holder", chosen=ids, **site)["chosen"]
    ranked = [r for r in rows if "unnumbered_index" in r["port"] and "label" not in r["port"]]
    assert len(ranked) == 26 + 2 + 2
    for r in ranked:
        name = f"{r['owner']} {r['port'].get('media', 'Unnumbered port')} {r['port']['unnumbered_index']}"
        assert ask(filled, "address_holder", q=name, **site)["choices"][0]["id"] == r["id"], name
    assert offered(filled, "address_holder", q="SFP+ 2", **site)[0] == "sw-core/11"
    # Not by a rank nobody is shown: the labelled one's, the access point's uplink's.
    assert offered(filled, "address_holder", q="SFP+ 3", **site) == ["sw-core/23", "sw-core/33"]
    assert offered(filled, "address_holder", q="ap-z RJ45 3", **site) == []
    # A lone one has no rank, and an empty label is none.
    add(port("ap-z", 3, printed_number=None))
    assert offered(filled, "address_holder", q="ap-z unnumbered port", **site) == ["ap-z/3"]
    change(m.AppliancePort, "sw-core/31", label="")
    assert offered(filled, "address_holder", q="sw-core SFP+ 21", **site) == ["sw-core/31"]


def test_a_port_named_in_full_comes_first(filled):  # noqa: F811
    """Each word is in all of them: "21" is in the appliance's own name."""
    add(
        m.NetworkAppliance(id=uid("sw-21"), name="sw-21", kind="switch", site_id=uid("site-a")),
        *(port("sw-21", n, media="SFP+", printed_number=None) for n in range(1, 29)),
        *(port("sw-21", 30 + n, printed_number=21, number_prefix=f"{n}/") for n in range(1, 29)),
        *(port("sw-21", 60 + n, printed_number=n) for n in range(1, 29)),
    )
    for q, number in (("sw-21 SFP+ 21", 21), ("SW-21 · SFP+ 28", 28), ("sw-21 Port 21", 81), ("sw-21 28/21", 58)):
        rows = ask(filled, "address_holder", q=q, all=True)["choices"]
        assert rows[0]["port"]["number"] == number, q


# ---------------------------------------------------------- who may see


def test_another_scope_is_not_there(shared):  # noqa: F811
    del shared.headers["X-Tenant-ID"]
    assert ask(shared, "host", chosen=[uid("nas-a")]) == {"choices": [], "chosen": []}
    r = shared.get("/api/search/choices", params={"purpose": "interface", "port_id": str(uid("rt-a/2"))})
    assert (r.status_code, r.json()["code"]) == (404, "port_not_found")


def test_kept_to_a_site_nothing_hidden_is_offered_or_told(shared, erin, keep):  # noqa: F811
    add(
        port("rt-b", 1), nic("nas-b", "far", "nord", ip="10.30.0.77"),
        m.Host(id=uid("gw"), hostname="gw", kind="physical", role="server"),
        nic("gw", "eth0", "b-20"), nic("gw", "tun", "mesh-1", ip="100.64.0.77"),
        m.NetworkAppliance(id=uid("ap-b"), name="ap-b", kind="ap", site_id=uid("site-b")), port("ap-b", 0),
        m.ApplianceLink(port_id=uid("ap-b/0"), peer_port_id=uid("rt-a/2")),
        m.NetworkAppliance(id=uid("ap-c"), name="ap-c", kind="ap", site_id=uid("site-b")),
    )
    keep(uid("site-b"))
    port_b = {"port_id": uid("rt-b/1")}
    answer = ask(erin, "interface", chosen=[uid("nas-b/far"), uid("gw/tun"), uid("nas-a/eth0"), uid("rt-a")], **port_b)
    # A tunnel takes no cable, whether or not they see its mesh.
    assert [label(r) for r in answer["choices"]] == ["gw/eth0", "nas-01/eth0"]
    # One the form already has is still named; of its mesh and its address, nothing.
    (tunnel,) = answer["chosen"]
    assert label(tunnel) == "gw/tun"
    assert tunnel["hidden"] and not {"address", "addressing", "subnet"} & tunnel.keys()
    for q in ("10.30.0.77", "10.30", "100.64", "nord", "site-a", "node-1"):
        assert offered(erin, "interface", q=q, **port_b) == [], q
    # The cable of the access point ends at a switch of a site they don't see.
    assert ask(erin, "uplink", appliance_id=uid("ap-c"))["choices"][0]["uplink"] == {"through": [], "hidden": True}
    r = erin.get("/api/search/choices", params={"purpose": "interface", "port_id": str(uid("rt-a/2"))})
    assert (r.status_code, r.json()["code"]) == (404, "port_not_found")
    told = json.dumps([
        ask(erin, "host"), ask(erin, "node"), ask(erin, "record"), ask(erin, "address_holder", all=True),
        ask(erin, "mesh_peer", site_id=uid("site-b")), ask(erin, "appliance", **port_b),
    ], ensure_ascii=False)
    for hidden in ("site-a", "tage nord", "10.30.", "100.64.", "rt-a", "node-1", "www", "web-01"):
        assert hidden not in told, hidden


def test_a_hidden_record_takes_no_place(shared, erin, keep):  # noqa: F811
    add(port("rt-b", 1))
    keep(uid("site-b"))
    assert offered(erin, "interface", port_id=uid("rt-b/1"), limit=1) == ["nas-01/eth0"]
    assert offered(erin, "host", limit=1) == ["nas-01"]


def test_a_hidden_network_is_not_asked_about(shared, erin, keep):  # noqa: F811
    add(nic("nas-b", "far", "nord", ip="10.30.0.77"))
    params = {"purpose": "host", "network_id": str(uid("nord"))}
    assert "10.30.0.77" in shared.get("/api/search/choices", params=params).text
    keep(uid("site-b"))
    r = erin.get("/api/search/choices", params=params)
    assert (r.status_code, r.json()["code"]) == (404, "network_not_found")


# ------------------------------------------------------- narrowed lists


def test_a_hidden_network_finds_no_appliance(shared, erin, keep):  # noqa: F811
    add(m.NetworkAppliance(
        id=uid("sw-b"), name="sw-b", kind="switch", site_id=uid("site-b"), management_ip="10.30.0.3",
        management_network_id=uid("nord"),
    ), m.NetworkAppliance(id=uid("sw-c"), name="sw-c", kind="switch", site_id=uid("site-b")),
        m.ApplianceAddress(appliance_id=uid("sw-c"), network_id=uid("nord"), ip="10.30.0.4"))
    path = f"/api/appliances?network_id={uid('nord')}"
    assert {a["name"] for a in shared.get(path).json()} == {"ap-hall", "sw-b", "sw-c"}
    keep(uid("site-b"))
    assert "sw-b" in {a["name"] for a in erin.get("/api/appliances").json()}
    assert erin.get(path).json() == []
    path = f"/api/hosts/overview?network_id={uid('nord')}"
    assert shared.get(path).json() != [] == erin.get(path).json()


def test_a_hidden_wifi_finds_no_appliance(shared, erin, keep):  # noqa: F811
    add(m.NetworkAppliance(id=uid("ap-b"), name="ap-b", kind="ap", site_id=uid("site-b")),
        m.ApplianceWifi(appliance_id=uid("ap-b"), wifi_id=uid("wifi-open")))
    path = f"/api/appliances?wifi_id={uid('wifi-open')}"
    assert [a["name"] for a in shared.get(path).json()] == ["ap-b"]
    keep(uid("site-b"))
    assert "ap-b" in {a["name"] for a in erin.get("/api/appliances").json()}
    assert erin.get(path).json() == []


def test_an_end_cabled_to_a_hidden_one_is_not_free(shared, erin, keep):  # noqa: F811
    add(
        nic("nas-b", "eth5"), nic("nas-b", "eth6"), nic("nas-b", "eth7"), nic("nas-a", "eth8"),
        port("rt-b", 42), port("rt-a", 43),
        m.HostLink(interface_a_id=uid("nas-b/eth5"), interface_b_id=uid("nas-a/eth8")),
        m.ApplianceLink(port_id=uid("rt-a/43"), peer_interface_id=uid("nas-b/eth6")),
    )
    keep(uid("site-b"))
    names = offered(erin, "interface", port_id=uid("rt-b/42"))
    assert "nas-01/eth7" in names
    assert not {"nas-01/eth5", "nas-01/eth6"} & set(names)


def test_the_lists_of_one_host(filled):  # noqa: F811
    add(
        nic("node-1", "vmbr0"), nic("vm-on-node", "ens18"), nic("node-2", "eth0"),
        m.InterfaceBridge(vm_interface_id=uid("vm-on-node/ens18"), bridge_interface_id=uid("node-1/vmbr0")),
        m.ApplianceLink(port_id=uid("rt-a/2"), peer_interface_id=uid("nas-a/eth0")),
        m.HostLink(interface_a_id=uid("node-2/eth0"), interface_b_id=uid("node-1/eth0")),
    )

    def count(path, **params):
        r = filled.get(f"/api/{path}", params=params)
        assert r.status_code == 200, r.text
        return len(r.json())

    assert count("interfaces", host_id=uid("nas-a")) == 2 < count("interfaces")
    assert [count("interface-bridges", host_id=uid(h)) for h in ("node-1", "vm-on-node", "nas-a")] == [1, 1, 0]
    assert [count("appliance-links", host_id=uid(h)) for h in ("nas-a", "node-1")] == [1, 0]
    assert [count("host-links", host_id=uid(h)) for h in ("node-1", "node-2", "nas-a")] == [1, 1, 0]
    assert count("hosts", cluster_id=uid("pve")) == 2 < count("hosts")


def test_the_appliances_of_one_kind_or_place(filled):  # noqa: F811
    add(m.ApplianceWifi(appliance_id=uid("ap-hall"), wifi_id=uid("wifi-home")))

    def names(**params):
        r = filled.get("/api/appliances", params=params)
        assert r.status_code == 200, r.text
        return sorted(a["name"] for a in r.json())

    assert names(kind=["vnet", "igw"]) == ["igw-one", "vnet-one", "vnet-two"]
    assert names(kind="router", site_id=uid("site-a")) == ["rt-a"]
    assert names(network_id=uid("a-20")) == names(network_id=uid("a-wide")) == ["rt-a"]
    assert names(wifi_id=uid("wifi-home")) == ["ap-hall"]
    assert filled.get("/api/appliances", params={"kind": "toaster"}).status_code == 422


# ----------------------------------------------------------------- cost


def test_the_statements_grow_neither_with_the_workspace_nor_with_the_rows(filled):  # noqa: F811
    """Neither their number nor the parameters they send."""
    asked = (
        ("host", {}), ("node", {}), ("record", {}), ("interface", {"port_id": uid("rt-a/2"), "all": True}),
        ("appliance", {"port_id": uid("rt-a/2")}), ("uplink", {"appliance_id": uid("ap-hall")}),
        ("bridge", {"interface_id": uid("node-1/eth0")}), ("address_holder", {"site_id": uid("site-a"), "all": True}),
        ("mesh_peer", {"site_id": uid("site-a"), "network_id": uid("mesh-1")}),
        # Each site says other words of these, and each host the rest.
        ("host", {"q": "site 0 1 2 3 4 5"}), ("record", {"q": "site 0 1 2 3 4 5"}),
    )

    def statements() -> dict:
        ran = []

        def statement(_conn, _cursor, sql, parameters, *_):
            ran.append(len(parameters))

        event.listen(engine, "before_cursor_execute", statement)
        try:
            out = {}
            for purpose, context in asked:
                ran.clear()
                ask(filled, purpose, **context)
                out[purpose, context.get("q")] = (len(ran), max(ran))
            return out
        finally:
            event.remove(engine, "before_cursor_execute", statement)

    # One of each first: a kind with no row at all asks less.
    add(
        nic("node-1", "vmbr0"), m.NetworkAppliance(name="ap-x", kind="ap", site_id=uid("Étage nord")),
        m.Host(id=uid("more-012345"), hostname="more-012345", kind="physical", role="server"),
        nic("more-012345", "eth0", "a-20", ip="10.20.0.119"),
        m.Site(name="site 012345"),
    )
    before = statements()
    more = []
    for i in range(40):
        more += [
            m.Host(id=uid(f"more-{i}"), hostname=f"more-{i:02}", kind="physical", role="server"),
            nic(f"more-{i}", "eth0", "a-20", ip=f"10.20.0.{i + 120}"), nic("node-1", f"vmbr{i + 1}"),
            m.NetworkAppliance(id=uid(f"ap-{i}"), name=f"ap-{i:02}", kind="ap", site_id=uid("Étage nord")),
            m.NetworkAppliance(name=f"sw-{i:02}", kind="switch", site_id=uid("site-a")),
            m.Site(name=f"site {i:02} {i * 37 % 1000:03}"),
        ]
    add(*more)
    after = statements()
    # Fewer when the first rows all say where they are: nothing to derive.
    assert {p: a for p, a in after.items() if a[0] > before[p][0] or a[1] > before[p][1]} == {}, before
    assert max(before.values()) < (60,), before
