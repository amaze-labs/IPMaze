"""Reconciliation — idempotence, ownership, and the two rules that matter:
never duplicate a Host, never create a summary supernet.
"""
from __future__ import annotations

import unittest

from netbird_sync.config import load_config
from netbird_sync.mapping import build_desired_state
from netbird_sync.netbird_client import (
    NetBirdNetwork,
    NetBirdPeer,
    NetBirdResource,
    NetBirdRouter,
)
from netbird_sync.reconcile import Reconciler
from tests.fake_ipmaze import FakeIPMaze

BASE_ENV = {
    "IPMAZE_URL": "https://ipmaze.example.com",
    "IPMAZE_TOKEN": "ipmz_abc",
    "NETBIRD_TOKEN": "nbtok",
}


def peer(pid, name, hostname=None, ip="100.64.0.1", user_id=None, groups=("alpha",)):
    return NetBirdPeer(
        id=pid,
        name=name,
        hostname=hostname if hostname is not None else name,
        ip=ip,
        connected=True,
        last_seen="2026-09-08T10:00:00Z",
        version="0.30.1",
        os="Linux",
        user_id=user_id,
        group_names=tuple(groups),
        group_ids=(),
    )


def network(cidr="10.10.0.0/16", routers=(("r1", "p1"),), name="alpha-net", enabled=True):
    return NetBirdNetwork(
        id="net1",
        name=name,
        description=None,
        resources=[NetBirdResource("res1", "lan", "subnet", cidr, enabled)],
        routers=[
            NetBirdRouter(rid, pid, (), 100, True, True) for rid, pid in routers
        ],
    )


class ReconcileCase(unittest.TestCase):
    def setUp(self):
        self.fake = FakeIPMaze()
        self.site_id = self.fake.seed_site("alpha")

    def sync(self, peers, networks, env=None, groups=None):
        cfg = load_config({**BASE_ENV, **(env or {})})
        state = build_desired_state(
            cfg, peers, networks, groups or {}, list(self.fake.sites)
        )
        return Reconciler(self.fake, cfg).run(state), cfg


class TestFirstCycleAndIdempotence(ReconcileCase):
    def test_first_cycle_creates_the_graph(self):
        summary, _ = self.sync([peer("p1", "gw1")], [network()])

        self.assertEqual(len(self.fake.overlays), 1)
        overlay = next(iter(self.fake.overlays.values()))
        self.assertEqual(overlay["provider"], "netbird")
        self.assertEqual(overlay["topology"], "mesh")
        self.assertEqual(overlay["external_source"], "netbird")

        self.assertEqual(len(self.fake.hosts), 1)
        self.assertEqual(len(self.fake.members), 1)
        member = next(iter(self.fake.members.values()))
        self.assertEqual(member["kind"], "server")
        self.assertTrue(member["is_router"])
        self.assertEqual(member["overlay_ip"], "100.64.0.1")
        self.assertEqual(member["external_id"], "p1")

        self.assertEqual(len(self.fake.routes), 1)
        route = next(iter(self.fake.routes.values()))
        self.assertEqual(route["subnet"], "10.10.0.0/16")
        self.assertEqual(route["site_id"], self.site_id)
        self.assertEqual(summary.routes.created, 1)

    def test_second_cycle_is_a_no_op(self):
        self.sync([peer("p1", "gw1")], [network()])
        self.fake.writes.clear()

        summary, _ = self.sync([peer("p1", "gw1")], [network()])
        self.assertEqual(self.fake.writes, [])
        self.assertEqual(summary.members.created, 0)
        self.assertEqual(summary.members.updated, 0)
        self.assertEqual(summary.routes.created, 0)
        self.assertEqual(summary.routes.updated, 0)

    def test_a_changed_peer_updates_in_place(self):
        self.sync([peer("p1", "gw1")], [network()])
        self.fake.writes.clear()

        summary, _ = self.sync(
            [peer("p1", "gw1", ip="100.64.0.9")], [network()]
        )
        self.assertEqual(summary.members.updated, 1)
        self.assertIn("update_member", self.fake.writes)
        member = next(iter(self.fake.members.values()))
        self.assertEqual(member["overlay_ip"], "100.64.0.9")


class TestHostReuse(ReconcileCase):
    def test_an_existing_host_is_reused_not_duplicated(self):
        """The operator's NAS, entered by hand long ago."""
        manual = self.fake.create_host(
            {"hostname": "nas", "description": "my NAS", "external_source": None}
        )
        self.fake.writes.clear()

        self.sync([peer("p1", "nas")], [network(routers=(("r1", "p1"),))])

        self.assertEqual(len(self.fake.hosts), 1, "a second Host was created")
        self.assertNotIn("create_host", self.fake.writes)
        # Untouched: still the operator's row, with their description.
        self.assertEqual(self.fake.hosts[manual["id"]]["description"], "my NAS")
        self.assertIsNone(self.fake.hosts[manual["id"]]["external_source"])
        # ...and the member points at it.
        member = next(iter(self.fake.members.values()))
        self.assertEqual(member["host_id"], manual["id"])

    def test_hostname_match_is_case_insensitive(self):
        manual = self.fake.create_host(
            {"hostname": "NAS", "external_source": None}
        )
        self.sync([peer("p1", "nas")], [])
        self.assertEqual(len(self.fake.hosts), 1)
        self.assertEqual(
            next(iter(self.fake.members.values()))["host_id"], manual["id"]
        )

    def test_a_manual_host_is_never_deleted(self):
        self.fake.create_host({"hostname": "nas", "external_source": None})
        # Peer disappears from NetBird entirely.
        self.sync([], [])
        self.assertEqual(len(self.fake.hosts), 1)
        self.assertNotIn("delete_host", self.fake.writes)

    def test_a_host_this_sync_created_is_deleted_when_its_peer_goes(self):
        self.sync([peer("p1", "gw1"), peer("p2", "gw2", ip="100.64.0.2")], [network()])
        self.assertEqual(len(self.fake.hosts), 2)

        self.sync([peer("p2", "gw2", ip="100.64.0.2")], [])
        self.assertEqual([h["hostname"] for h in self.fake.hosts.values()], ["gw2"])
        self.assertEqual(len(self.fake.members), 1)

    def test_an_account_answering_no_peers_deletes_nothing(self):
        """#449: no peers at all while the sync owns some is an outage, a
        token that lost its access or an emptied account — never a reason
        to delete the whole mesh."""
        self.sync([peer("p1", "gw1")], [network()])
        self.fake.writes.clear()
        self.sync([], [])
        self.assertEqual(len(self.fake.hosts), 1)
        self.assertEqual(len(self.fake.members), 1)
        self.assertEqual(len(self.fake.routes), 1)
        self.assertEqual([w for w in self.fake.writes if w.startswith("delete")], [])

    def test_user_devices_get_no_host(self):
        self.sync(
            [peer("p1", "gw1"), peer("p2", "laptop", user_id="u1")], [network()]
        )
        self.assertEqual([h["hostname"] for h in self.fake.hosts.values()], ["gw1"])
        kinds = {m["kind"]: m for m in self.fake.members.values()}
        self.assertIsNone(kinds["user_device"]["host_id"])


class TestGatewayAppliance(ReconcileCase):
    """#401: a gateway running NetBird is the operator's appliance."""

    ENV = {"NETBIRD_OVERLAY_SUBNET": "100.64.0.0/10"}

    def test_a_peer_named_like_an_appliance_is_its_member(self):
        gw = self.fake.seed_appliance("gw-home", self.site_id)
        self.sync([peer("p1", "gw-home", hostname="GL-MT6000")], [network()], env=self.ENV)

        self.assertEqual(self.fake.hosts, {}, "a Host was created for the gateway")
        self.assertEqual(self.fake.interfaces, {}, "the gateway got an interface")
        [member] = self.fake.members.values()
        self.assertEqual(member["appliance_id"], gw["id"])
        self.assertIsNone(member["host_id"])
        # Its address has nowhere else to live.
        self.assertEqual(member["overlay_ip"], "100.64.0.1")
        # It routes like any router: the route points at its member.
        [route] = self.fake.routes.values()
        self.assertEqual(route["router_member_id"], member["id"])
        # The appliance is the operator's: never written.
        self.assertEqual(self.fake.appliances[gw["id"]]["name"], "gw-home")

    def test_the_hostname_matches_too_and_a_second_cycle_is_a_no_op(self):
        self.fake.seed_appliance("gw-home", self.site_id)
        self.sync([peer("p1", "router-1", hostname="gw-home")], [network()], env=self.ENV)
        self.fake.writes.clear()
        self.sync([peer("p1", "router-1", hostname="gw-home")], [network()], env=self.ENV)
        self.assertEqual(
            [w for w in self.fake.writes if w.startswith(("create", "update", "delete"))], []
        )

    def test_the_operators_host_wins_over_an_appliance(self):
        manual = self.fake.create_host({"hostname": "gw-home", "external_source": None})
        self.fake.seed_appliance("gw-home", self.site_id)
        self.sync([peer("p1", "gw-home")], [network()], env=self.ENV)
        [member] = self.fake.members.values()
        self.assertEqual(member["host_id"], manual["id"])
        self.assertIsNone(member["appliance_id"])

    def test_a_host_this_sync_made_gives_way_to_a_new_appliance(self):
        self.sync([peer("p1", "gw-home")], [network()], env=self.ENV)
        self.assertEqual(len(self.fake.hosts), 1)
        gw = self.fake.seed_appliance("gw-home", self.site_id)

        self.sync([peer("p1", "gw-home")], [network()], env=self.ENV)

        self.assertEqual(self.fake.hosts, {})
        [member] = self.fake.members.values()
        self.assertEqual(member["appliance_id"], gw["id"])
        self.assertEqual(member["overlay_ip"], "100.64.0.1")

    def test_a_user_device_is_never_matched_to_an_appliance(self):
        self.fake.seed_appliance("laptop", self.site_id)
        self.sync([peer("p2", "laptop", user_id="u1")], [], env=self.ENV)
        [member] = self.fake.members.values()
        self.assertIsNone(member["appliance_id"])


class TestSubnetPolicy(ReconcileCase):
    def test_a_supernet_creates_no_network(self):
        """alpha advertises /16; IPMaze holds the /24s inside it."""
        self.fake.create_network(
            {"site_id": self.site_id, "subnet": "10.10.100.0/24", "external_source": None}
        )
        self.fake.create_network(
            {"site_id": self.site_id, "subnet": "10.10.200.0/24", "external_source": None}
        )
        before = len(self.fake.networks)

        self.sync([peer("p1", "gw1")], [network(cidr="10.10.0.0/16")])

        self.assertEqual(len(self.fake.networks), before, "a supernet was created")
        route = next(iter(self.fake.routes.values()))
        self.assertIsNone(route["network_id"])
        self.assertEqual(route["subnet"], "10.10.0.0/16")

    def test_an_exact_match_is_linked(self):
        net = self.fake.create_network(
            {"site_id": self.site_id, "subnet": "10.10.100.0/24", "external_source": None}
        )
        self.sync([peer("p1", "gw1")], [network(cidr="10.10.100.0/24")])
        route = next(iter(self.fake.routes.values()))
        self.assertEqual(route["network_id"], net["id"])

    def test_an_unknown_subnet_is_created(self):
        self.sync([peer("p1", "gw1")], [network(cidr="192.168.77.0/24")])
        created = [
            n for n in self.fake.networks.values()
            if n.get("external_source") == "netbird"
        ]
        self.assertEqual([n["subnet"] for n in created], ["192.168.77.0/24"])
        route = next(iter(self.fake.routes.values()))
        self.assertEqual(route["network_id"], created[0]["id"])


class TestRedundancy(ReconcileCase):
    def test_a_router_group_becomes_two_routes(self):
        peers = [peer("p1", "gw1"), peer("p2", "gw2")]
        groups = {"g1": {"id": "g1", "name": "gateways", "peers": [{"id": "p1"}, {"id": "p2"}]}}
        nets = [
            NetBirdNetwork(
                id="net1",
                name="alpha-net",
                description=None,
                resources=[
                    NetBirdResource("res1", "lan", "subnet", "10.10.0.0/16", True)
                ],
                routers=[NetBirdRouter("r1", None, ("g1",), 100, True, True)],
            )
        ]
        self.sync(peers, nets, groups=groups)

        self.assertEqual(len(self.fake.routes), 2)
        member_ids = {r["router_member_id"] for r in self.fake.routes.values()}
        self.assertEqual(len(member_ids), 2, "both gateways must advertise")


class TestMeshNetworkAndInterfaces(ReconcileCase):
    ENV = {"NETBIRD_OVERLAY_SUBNET": "100.64.0.0/10"}

    def test_the_mesh_network_and_interface_are_created(self):
        self.sync([peer("p1", "nas")], [], env=self.ENV)

        mesh = [
            n for n in self.fake.networks.values() if n["subnet"] == "100.64.0.0/10"
        ]
        self.assertEqual(len(mesh), 1)
        overlay = next(iter(self.fake.overlays.values()))
        # Linking it is what keeps core from blanking the host's site.
        self.assertEqual(overlay["network_id"], mesh[0]["id"])

        iface = next(iter(self.fake.interfaces.values()))
        self.assertEqual(iface["name"], "wt0")
        self.assertEqual(iface["ip"], "100.64.0.1")
        self.assertEqual(iface["network_id"], mesh[0]["id"])

        # The address is on the interface, so NOT on the member row.
        member = next(iter(self.fake.members.values()))
        self.assertIsNone(member["overlay_ip"])

    def test_the_interface_lands_on_the_operators_existing_host(self):
        manual = self.fake.create_host({"hostname": "nas", "external_source": None})
        self.sync([peer("p1", "nas")], [], env=self.ENV)

        self.assertEqual(len(self.fake.hosts), 1)
        iface = next(iter(self.fake.interfaces.values()))
        self.assertEqual(iface["host_id"], manual["id"])

    def test_the_interface_is_removed_when_the_peer_goes(self):
        manual = self.fake.create_host({"hostname": "nas", "external_source": None})
        other = peer("p2", "gw2", ip="100.64.0.2")
        self.sync([peer("p1", "nas"), other], [], env=self.ENV)
        self.assertEqual(len(self.fake.interfaces), 2)

        self.sync([other], [], env=self.ENV)
        self.assertEqual(
            [i["host_id"] for i in self.fake.interfaces.values()],
            [h["id"] for h in self.fake.hosts.values() if h["hostname"] == "gw2"],
        )
        # The operator's host survives.
        self.assertIn(manual["id"], self.fake.hosts)

    def test_the_interface_ip_is_updated_in_place(self):
        self.sync([peer("p1", "nas")], [], env=self.ENV)
        self.fake.writes.clear()

        summary, _ = self.sync(
            [peer("p1", "nas", ip="100.64.0.42")], [], env=self.ENV
        )
        self.assertEqual(summary.interfaces.updated, 1)
        self.assertEqual(len(self.fake.interfaces), 1)
        self.assertEqual(
            next(iter(self.fake.interfaces.values()))["ip"], "100.64.0.42"
        )

    def test_ensure_mesh_network_sends_subnet_on_the_overlay(self):
        self.sync([peer("p1", "nas")], [], env=self.ENV)

        self.assertNotIn("create_network", self.fake.writes)
        self.assertEqual(len(self.fake.networks), 1)
        mesh = next(iter(self.fake.networks.values()))
        self.assertEqual(mesh["kind"], "mesh")
        self.assertIsNone(mesh["site_id"])
        overlay = next(iter(self.fake.overlays.values()))
        self.assertEqual(overlay["network_id"], mesh["id"])
        self.assertEqual(overlay["subnet"], "100.64.0.0/10")

    def test_the_mesh_range_moves_through_the_overlay(self):
        self.sync([peer("p1", "nas")], [], env=self.ENV)
        env = {"NETBIRD_OVERLAY_SUBNET": "100.96.0.0/11"}
        self.sync([peer("p1", "nas", ip="100.96.0.1")], [], env=env)

        self.assertNotIn("create_network", self.fake.writes)
        self.assertEqual(len(self.fake.networks), 1)
        self.assertEqual(
            next(iter(self.fake.networks.values()))["subnet"], "100.96.0.0/11"
        )

    def test_routes_skip_mesh_networks(self):
        site_id = self.site_id
        # Even a mesh row that (impossibly) names the site and the range must
        # never be a route's network_id.
        mesh = self.fake.create_network(
            {"subnet": "10.10.0.0/16", "site_id": site_id}
        )
        self.fake.networks[mesh["id"]]["kind"] = "mesh"
        self.sync([peer("p1", "gw1")], [network()])

        route = next(iter(self.fake.routes.values()))
        self.assertNotEqual(route["network_id"], mesh["id"])
        self.assertIsNotNone(route["network_id"])


class TestTheRangeArrivesOrMoves(ReconcileCase):
    """A range given to, or moved on, a running install must not loop on
    core's 409s (#343)."""

    ENV = {"NETBIRD_OVERLAY_SUBNET": "100.64.0.0/10"}

    def overlay(self):
        return next(iter(self.fake.overlays.values()))

    def test_a_range_turned_on_clears_member_addresses_first(self):
        # A: the install ran without a range, so members carry overlay_ip.
        self.sync([peer("p1", "nas")], [])
        self.assertEqual(
            next(iter(self.fake.members.values()))["overlay_ip"], "100.64.0.1"
        )

        self.sync([peer("p1", "nas")], [], env=self.ENV)

        self.assertIsNotNone(self.overlay()["network_id"])
        member = next(iter(self.fake.members.values()))
        self.assertIsNone(member["overlay_ip"])
        iface = next(iter(self.fake.interfaces.values()))
        self.assertEqual(iface["ip"], "100.64.0.1")
        self.assertEqual(iface["network_id"], self.overlay()["network_id"])

    def test_a_range_already_recorded_without_its_network_is_created(self):
        # C: an old install whose overlay row says the range but links nothing.
        self.sync([peer("p1", "nas")], [])
        self.overlay()["subnet"] = "100.64.0.0/10"
        self.assertIsNone(self.overlay()["network_id"])

        self.sync([peer("p1", "nas")], [], env=self.ENV)

        self.assertIsNotNone(self.overlay()["network_id"])
        self.assertEqual(len(self.fake.interfaces), 1)

    def test_a_range_move_replaces_the_old_addresses(self):
        # B: wt0 addresses of the old range would block the move.
        self.sync([peer("p1", "nas")], [], env=self.ENV)
        network_id = self.overlay()["network_id"]

        env = {"NETBIRD_OVERLAY_SUBNET": "100.96.0.0/11"}
        self.sync([peer("p1", "nas", ip="100.96.0.1")], [], env=env)

        self.assertEqual(self.overlay()["network_id"], network_id)
        self.assertEqual(self.fake.networks[network_id]["subnet"], "100.96.0.0/11")
        ifaces = list(self.fake.interfaces.values())
        self.assertEqual([i["ip"] for i in ifaces], ["100.96.0.1"])

        # And the next cycle is quiet.
        self.fake.writes.clear()
        self.sync([peer("p1", "nas", ip="100.96.0.1")], [], env=env)
        self.assertEqual(self.fake.writes, [])

    def test_a_refused_move_is_logged_and_the_cycle_goes_on(self):
        # An address we may not drop (SYNC_DELETE off, its peer gone) keeps
        # core refusing the move: the rest of the cycle still runs.
        self.sync(
            [peer("p1", "gw1"), peer("p2", "nas", ip="100.64.0.2")],
            [network()], env=self.ENV,
        )
        env = {"NETBIRD_OVERLAY_SUBNET": "10.99.0.0/16", "SYNC_DELETE": "false"}
        self.fake.writes.clear()
        with self.assertLogs("netbird_sync", level="WARNING") as logs:
            self.sync(
                [peer("p1", "gw1", ip="10.99.0.1"), peer("p3", "web", ip="10.99.0.3")],
                [network(cidr="10.20.0.0/16")], env=env,
            )
        self.assertTrue(any("mesh_address_outside" in line for line in logs.output))
        network_id = self.overlay()["network_id"]
        self.assertEqual(self.fake.networks[network_id]["subnet"], "100.64.0.0/10")
        # Nothing was dropped for a move that can't happen.
        self.assertNotIn("delete_interface", self.fake.writes)
        self.assertEqual(
            sorted(i["ip"] for i in self.fake.interfaces.values()),
            ["100.64.0.1", "100.64.0.2"],
        )
        # Members and routes were still reconciled (the route in place).
        self.assertEqual(len(self.fake.members), 3)
        self.assertEqual(
            [r["subnet"] for r in self.fake.routes.values()], ["10.20.0.0/16"]
        )

    def test_a_move_core_still_refuses_is_caught(self):
        # An interface the sync can't see coming (core's check is the last
        # word): the 409 is caught, not raised out of the cycle.
        self.sync([peer("p1", "nas")], [], env=self.ENV)
        real = self.fake.update_overlay

        def refuse(oid, payload):
            from netbird_sync.ipmaze_client import IPMazeError
            raise IPMazeError("HTTP 409", status=409, code="mesh_address_outside")

        self.fake.update_overlay = refuse
        env = {"NETBIRD_OVERLAY_SUBNET": "10.99.0.0/16"}
        before = {i["id"]: i["ip"] for i in self.fake.interfaces.values()}
        with self.assertLogs("netbird_sync", level="WARNING"):
            self.sync([peer("p1", "nas", ip="10.99.0.1")], [], env=env)
        self.fake.update_overlay = real
        self.assertEqual(len(self.fake.members), 1)
        # The wt0 row is still there, with the address of the range it is on.
        self.assertEqual(
            {i["id"]: i["ip"] for i in self.fake.interfaces.values()}, before
        )
        self.assertEqual(before, {next(iter(before)): "100.64.0.1"})

    def test_a_range_the_peers_dont_fit_drops_nothing(self):
        # The env moved before NetBird renumbered: every peer still reports
        # an address of the old range. Nothing is dropped, every cycle ends.
        peers = [peer("p1", "gw1"), peer("p2", "nas", ip="100.64.0.2")]
        self.sync(peers, [network()], env=self.ENV)
        before = {i["id"]: dict(i) for i in self.fake.interfaces.values()}
        env = {"NETBIRD_OVERLAY_SUBNET": "10.99.0.0/16"}
        for _ in range(2):
            self.fake.writes.clear()
            with self.assertLogs("netbird_sync", level="WARNING") as logs:
                self.sync(peers, [network(cidr="10.20.0.0/16")], env=env)
            self.assertTrue(any("100.64.0.2" in line for line in logs.output))
            self.assertNotIn("delete_interface", self.fake.writes)
            self.assertNotIn("update_interface", self.fake.writes)
            self.assertEqual(self.fake.interfaces, before)
            self.assertEqual(self.overlay()["subnet"], "100.64.0.0/10")
            # The rest of the cycle ran: the route moved to the new subnet.
            self.assertEqual(
                [r["subnet"] for r in self.fake.routes.values()], ["10.20.0.0/16"]
            )
            self.assertEqual(len(self.fake.members), 2)

    def test_a_peer_on_the_new_ranges_network_address_blocks_the_move(self):
        self.sync([peer("p1", "nas")], [], env=self.ENV)
        before = {i["id"]: dict(i) for i in self.fake.interfaces.values()}
        self.fake.writes.clear()
        env = {"NETBIRD_OVERLAY_SUBNET": "10.99.0.0/16"}
        with self.assertLogs("netbird_sync", level="WARNING"):
            self.sync([peer("p1", "nas", ip="10.99.0.0")], [], env=env)
        self.assertEqual(self.fake.interfaces, before)
        self.assertNotIn("update_overlay", self.fake.writes)
        self.assertEqual(self.overlay()["subnet"], "100.64.0.0/10")

    def test_an_address_core_refuses_as_the_new_broadcast_is_never_dropped(self):
        # A hand-made interface on the new range's broadcast address: core
        # refuses the move, so the sync doesn't try — and loses nothing.
        self.sync([peer("p1", "nas")], [], env=self.ENV)
        network_id = self.overlay()["network_id"]
        other = self.fake.create_host({"hostname": "printer"})
        manual = self.fake.create_interface({
            "host_id": other["id"], "name": "eth9", "network_id": network_id,
            "ip": "100.95.255.255",
        })
        before = {i["id"]: dict(i) for i in self.fake.interfaces.values()}
        self.fake.writes.clear()
        # 100.64.0.0/11 holds the peer, but its broadcast is that address.
        env = {"NETBIRD_OVERLAY_SUBNET": "100.64.0.0/11"}
        with self.assertLogs("netbird_sync", level="WARNING") as logs:
            self.sync([peer("p1", "nas")], [], env=env)
        self.assertTrue(any(manual["ip"] in line for line in logs.output))
        self.assertEqual(self.fake.interfaces, before)
        self.assertNotIn("update_overlay", self.fake.writes)

    def seed_unowned_rows(self, ip_manual, ip_bond):
        network_id = self.overlay()["network_id"]
        other = self.fake.create_host({"hostname": "printer"})
        manual = self.fake.create_interface({
            "host_id": other["id"], "name": "eth1", "network_id": network_id,
            "ip": ip_manual,
        })
        bond = self.fake.create_interface({
            "host_id": other["id"], "name": "bond0", "network_id": network_id,
            "ip": ip_bond, "represents_bond_id": "bond-1",
        })
        return manual, bond

    def test_a_hand_made_interface_and_a_bond_device_survive_a_move(self):
        self.sync([peer("p1", "nas")], [], env=self.ENV)
        # Both already fit the new range: the move goes ahead around them.
        manual, bond = self.seed_unowned_rows("100.100.0.5", "100.100.0.6")
        env = {"NETBIRD_OVERLAY_SUBNET": "100.96.0.0/11"}
        self.sync([peer("p1", "nas", ip="100.96.0.1")], [], env=env)

        self.assertEqual(self.overlay()["subnet"], "100.96.0.0/11")
        self.assertEqual(self.fake.interfaces[manual["id"]], manual)
        self.assertEqual(self.fake.interfaces[bond["id"]], bond)
        wt0 = [i for i in self.fake.interfaces.values() if i["name"] == "wt0"]
        self.assertEqual([i["ip"] for i in wt0], ["100.96.0.1"])

    def test_a_hand_made_interface_or_bond_device_outside_blocks_the_move(self):
        self.sync([peer("p1", "nas")], [], env=self.ENV)
        manual, bond = self.seed_unowned_rows("100.64.0.5", "100.64.0.6")
        before = {i["id"]: dict(i) for i in self.fake.interfaces.values()}
        self.fake.writes.clear()
        env = {"NETBIRD_OVERLAY_SUBNET": "10.99.0.0/16"}
        with self.assertLogs("netbird_sync", level="WARNING") as logs:
            self.sync([peer("p1", "nas", ip="10.99.0.1")], [], env=env)
        self.assertTrue(any("100.64.0.5" in line for line in logs.output))
        self.assertEqual(self.overlay()["subnet"], "100.64.0.0/10")
        # Nothing touched: not theirs, and not the wt0 whose new address
        # doesn't fit the range the network still has.
        self.assertEqual(self.fake.interfaces, before)
        self.assertNotIn("delete_interface", self.fake.writes)

    def test_a_range_refused_for_an_unowned_member_does_not_churn(self):
        # Item 4: a member another tool owns still carries overlay_ip, so
        # core refuses the range. Ours must not be cleared and re-written.
        self.sync([peer("p1", "nas")], [])
        ov = self.overlay()
        self.fake.create_member(ov["id"], {
            "name": "theirs", "kind": "server", "overlay_ip": "100.64.0.9",
        })
        for _ in range(2):
            self.fake.writes.clear()
            with self.assertLogs("netbird_sync", level="WARNING"):
                self.sync([peer("p1", "nas")], [], env=self.ENV)
            self.assertEqual(self.fake.writes.count("update_member"), 0)
        self.assertIsNone(self.overlay()["network_id"])
        ours = [m for m in self.fake.members.values() if m.get("external_source")]
        self.assertEqual(ours[0]["overlay_ip"], "100.64.0.1")

    def test_a_peer_without_an_address_keeps_its_wt0_across_a_move(self):
        # Its row isn't about to be rewritten, so it doesn't step aside: it
        # blocks the move instead of being left with no address.
        self.sync(
            [peer("p1", "nas"), peer("p2", "web", ip="100.64.0.2")], [], env=self.ENV
        )
        env = {"NETBIRD_OVERLAY_SUBNET": "10.99.0.0/16", "SYNC_DELETE": "false"}
        with self.assertLogs("netbird_sync", level="WARNING"):
            self.sync(
                [peer("p1", "nas", ip="10.99.0.1"), peer("p2", "web", ip=None)],
                [], env=env,
            )
        self.assertEqual(self.overlay()["subnet"], "100.64.0.0/10")
        self.assertEqual(
            sorted(i["ip"] for i in self.fake.interfaces.values()),
            ["100.64.0.1", "100.64.0.2"],
        )

    def test_a_move_that_fails_otherwise_restores_the_addresses(self):
        self.sync([peer("p1", "nas")], [], env=self.ENV)

        def boom(oid, payload):
            raise RuntimeError("connection reset")

        self.fake.update_overlay = boom
        env = {"NETBIRD_OVERLAY_SUBNET": "10.99.0.0/16"}
        with self.assertRaises(RuntimeError):
            self.sync([peer("p1", "nas", ip="10.99.0.1")], [], env=env)
        self.assertEqual(
            [i["ip"] for i in self.fake.interfaces.values()], ["100.64.0.1"]
        )

    def test_a_dry_run_range_change_writes_nothing(self):
        self.sync([peer("p1", "nas")], [])
        self.fake.writes.clear()
        self.sync([peer("p1", "nas")], [], env={**self.ENV, "DRY_RUN": "true"})
        self.assertEqual(self.fake.writes, [])


class TestIPMazeErrorCarriesTheCode(unittest.TestCase):
    def test_status_and_code_come_from_the_body(self):
        import httpx

        from netbird_sync.ipmaze_client import IPMazeClient, IPMazeError

        client = IPMazeClient("https://ipmaze.example.com", "ipmz_abc")
        client._http = httpx.Client(
            base_url="https://ipmaze.example.com",
            transport=httpx.MockTransport(
                lambda req: httpx.Response(
                    409, json={"detail": "x", "code": "mesh_address_outside"}
                )
            ),
        )
        with self.assertRaises(IPMazeError) as ctx:
            client.update_overlay("ov-1", {"subnet": "100.96.0.0/11"})
        self.assertEqual(ctx.exception.status, 409)
        self.assertEqual(ctx.exception.code, "mesh_address_outside")


class TestDeleteAndDryRun(ReconcileCase):
    def test_sync_delete_false_keeps_orphans(self):
        self.sync([peer("p1", "gw1")], [network()])
        self.sync([], [], env={"SYNC_DELETE": "false"})
        self.assertEqual(len(self.fake.members), 1)
        self.assertEqual(len(self.fake.routes), 1)
        self.assertEqual(len(self.fake.hosts), 1)

    def test_dry_run_writes_nothing(self):
        summary, _ = self.sync(
            [peer("p1", "gw1")], [network()], env={"DRY_RUN": "true"}
        )
        self.assertEqual(self.fake.writes, [])
        self.assertEqual(self.fake.overlays, {})
        self.assertEqual(summary.overlays.created, 1)

    def test_dry_run_on_an_existing_overlay_still_writes_nothing(self):
        self.sync([peer("p1", "gw1")], [network()])
        self.fake.writes.clear()

        self.sync(
            [peer("p1", "gw1"), peer("p2", "gw2")],
            [network()],
            env={"DRY_RUN": "true"},
        )
        self.assertEqual(self.fake.writes, [])
        self.assertEqual(len(self.fake.members), 1)

    def test_rows_owned_by_another_integration_are_left_alone(self):
        overlay = self.fake.create_overlay(
            {
                "name": "somebody-elses",
                "provider": "tailscale",
                "external_source": "tailscale",
                "external_id": "tailnet",
            }
        )
        self.fake.create_member(
            overlay["id"],
            {"name": "theirs", "kind": "server", "external_source": "tailscale",
             "external_id": "x"},
        )
        self.fake.writes.clear()

        self.sync([peer("p1", "gw1")], [network()])

        # Two overlays now; theirs untouched, with its member intact.
        self.assertEqual(len(self.fake.overlays), 2)
        self.assertIn(overlay["id"], self.fake.overlays)
        self.assertEqual(len(self.fake.list_members(overlay["id"])), 1)
        self.assertNotIn("delete_member", self.fake.writes)
        self.assertNotIn("delete_overlay", self.fake.writes)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
