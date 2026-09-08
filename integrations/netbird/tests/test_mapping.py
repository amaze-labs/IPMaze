"""Mapping rules — the NetBird-specific decisions core refuses to make."""
from __future__ import annotations

import unittest

from netbird_sync.config import load_config
from netbird_sync.mapping import (
    KIND_SERVER,
    KIND_USER_DEVICE,
    build_desired_state,
    classify_peer,
    network_decision,
    resolve_site,
    router_peer_ids,
)
from netbird_sync.netbird_client import (
    NetBirdNetwork,
    NetBirdPeer,
    NetBirdResource,
    NetBirdRouter,
)

BASE_ENV = {
    "IPMAZE_URL": "https://ipmaze.example.com",
    "IPMAZE_TOKEN": "ipmz_abc",
    "NETBIRD_TOKEN": "nbtok",
}

SITES = ["azzate", "cerro", "habanera", "oracle"]


def peer(pid, name="gw", hostname="gw", ip="100.64.0.1", user_id=None, groups=()):
    return NetBirdPeer(
        id=pid,
        name=name,
        hostname=hostname,
        ip=ip,
        connected=True,
        last_seen="2026-09-08T10:00:00Z",
        version="0.30.1",
        os="Linux",
        user_id=user_id,
        group_names=tuple(groups),
        group_ids=tuple(f"g-{g}" for g in groups),
    )


class TestClassification(unittest.TestCase):
    def test_setup_key_peer_is_a_server(self):
        self.assertEqual(classify_peer(peer("p1")), KIND_SERVER)

    def test_user_enrolled_peer_is_a_user_device(self):
        self.assertEqual(
            classify_peer(peer("p2", user_id="google-oauth2|123")), KIND_USER_DEVICE
        )


class TestSiteResolution(unittest.TestCase):
    def test_group_name_wins(self):
        self.assertEqual(
            resolve_site(["azzate"], "something-else", SITES), ("azzate", None)
        )

    def test_group_match_is_case_insensitive(self):
        self.assertEqual(resolve_site(["AZZATE"], None, SITES), ("azzate", None))

    def test_ambiguous_groups_are_skipped(self):
        site, reason = resolve_site(["azzate", "cerro"], "azzate-net", SITES)
        self.assertIsNone(site)
        self.assertIn("more than one", reason)

    def test_exact_network_name(self):
        self.assertEqual(resolve_site([], "azzate", SITES), ("azzate", None))

    def test_dash_boundary_prefix(self):
        """The screenshot case: azzate-net and oracle-vcn, different suffixes."""
        self.assertEqual(resolve_site([], "azzate-net", SITES), ("azzate", None))
        self.assertEqual(resolve_site([], "oracle-vcn", SITES), ("oracle", None))
        self.assertEqual(
            resolve_site([], "habanera-net", SITES), ("habanera", None)
        )

    def test_prefix_needs_the_dash_boundary(self):
        """`azz` must not match `azzate-net`."""
        site, reason = resolve_site([], "azzatenet", ["azz"])
        self.assertIsNone(site)
        self.assertIn("match an ipmaze site", reason.lower())

    def test_longest_prefix_wins(self):
        self.assertEqual(
            resolve_site([], "azzate-lab-net", ["azzate", "azzate-lab"]),
            ("azzate-lab", None),
        )

    def test_no_match_is_skipped_with_a_reason(self):
        site, reason = resolve_site(["devs"], "unknown-net", SITES)
        self.assertIsNone(site)
        self.assertIn("unknown-net", reason)

    def test_groups_are_tried_before_the_network_name(self):
        """A peer in `cerro` routing for `azzate-net` lands in cerro."""
        self.assertEqual(
            resolve_site(["cerro"], "azzate-net", SITES), ("cerro", None)
        )


class TestRouterExpansion(unittest.TestCase):
    def test_single_peer(self):
        r = NetBirdRouter("r1", "p1", (), 100, True, True)
        self.assertEqual(router_peer_ids(r, {}), ["p1"])

    def test_peer_groups_expand_to_every_peer(self):
        r = NetBirdRouter("r1", None, ("g1",), 100, True, True)
        self.assertEqual(
            router_peer_ids(r, {"g1": ["p1", "p2"]}), ["p1", "p2"]
        )

    def test_peer_and_groups_are_deduped(self):
        r = NetBirdRouter("r1", "p1", ("g1",), 100, True, True)
        self.assertEqual(router_peer_ids(r, {"g1": ["p1", "p2"]}), ["p1", "p2"])


class TestNetworkDecision(unittest.TestCase):
    def test_exact_match_links(self):
        self.assertEqual(
            network_decision("10.10.100.0/24", {"n1": "10.10.100.0/24"}),
            ("link", "n1"),
        )

    def test_supernet_is_a_summary_and_creates_nothing(self):
        """The azzate case: /16 advertised, /24s already modelled."""
        self.assertEqual(
            network_decision(
                "10.10.0.0/16",
                {"n1": "10.10.100.0/24", "n2": "10.10.200.0/24"},
            ),
            ("summary", None),
        )

    def test_unknown_cidr_may_be_created(self):
        self.assertEqual(
            network_decision("192.168.9.0/24", {"n1": "10.10.100.0/24"}),
            ("create", None),
        )

    def test_exact_match_wins_over_containment(self):
        decision, nid = network_decision(
            "10.10.0.0/16", {"n1": "10.10.0.0/16", "n2": "10.10.100.0/24"}
        )
        self.assertEqual((decision, nid), ("link", "n1"))


class TestDesiredState(unittest.TestCase):
    def _networks(self, routers):
        return [
            NetBirdNetwork(
                id="net1",
                name="azzate-net",
                description=None,
                resources=[
                    NetBirdResource("res1", "azzate lan", "subnet", "10.10.0.0/16", True)
                ],
                routers=routers,
            )
        ]

    def test_servers_get_a_hostname_and_user_devices_do_not(self):
        cfg = load_config(BASE_ENV)
        peers = [
            peer("p1", name="nas", hostname="nas"),
            peer("p2", name="laptop", hostname="laptop", user_id="u1"),
        ]
        state = build_desired_state(cfg, peers, [], {}, SITES)
        by_id = {m.external_id: m for m in state.members}
        self.assertEqual(by_id["p1"].kind, KIND_SERVER)
        self.assertEqual(by_id["p1"].hostname, "nas")
        self.assertEqual(by_id["p2"].kind, KIND_USER_DEVICE)
        self.assertIsNone(by_id["p2"].hostname)

    def test_user_devices_can_be_dropped_entirely(self):
        cfg = load_config({**BASE_ENV, "NETBIRD_SYNC_USER_DEVICES": "false"})
        peers = [peer("p1"), peer("p2", user_id="u1")]
        state = build_desired_state(cfg, peers, [], {}, SITES)
        self.assertEqual([m.external_id for m in state.members], ["p1"])

    def test_the_mesh_address_is_carried_regardless_of_config(self):
        """Mapping records the address; the reconciler decides where it goes,
        because only it knows whether the mesh network materialised."""
        managed = load_config(
            {
                **BASE_ENV,
                "NETBIRD_OVERLAY_SITE": "mesh",
                "NETBIRD_OVERLAY_SUBNET": "100.64.0.0/10",
            }
        )
        state = build_desired_state(managed, [peer("p1")], [], {}, SITES)
        self.assertEqual(state.members[0].mesh_ip, "100.64.0.1")

        unmanaged = load_config(BASE_ENV)
        state = build_desired_state(unmanaged, [peer("p1")], [], {}, SITES)
        self.assertEqual(state.members[0].mesh_ip, "100.64.0.1")

    def test_a_routing_peer_group_becomes_one_route_per_peer(self):
        cfg = load_config(BASE_ENV)
        peers = [
            peer("p1", name="gw1", groups=("azzate",)),
            peer("p2", name="gw2", groups=("azzate",)),
        ]
        groups = {"g1": {"id": "g1", "name": "gateways", "peers": [{"id": "p1"}, {"id": "p2"}]}}
        nets = self._networks([NetBirdRouter("r1", None, ("g1",), 100, True, True)])
        state = build_desired_state(cfg, peers, nets, groups, SITES)

        self.assertEqual(len(state.routes), 2)
        self.assertEqual({r.router_peer_id for r in state.routes}, {"p1", "p2"})
        self.assertTrue(all(r.subnet == "10.10.0.0/16" for r in state.routes))
        self.assertTrue(all(r.site_name == "azzate" for r in state.routes))
        # Stable, per-peer external ids so core sees a redundancy set.
        self.assertEqual(
            {r.external_id for r in state.routes},
            {"net1:res1:p1", "net1:res1:p2"},
        )

    def test_site_falls_back_to_the_network_name(self):
        cfg = load_config(BASE_ENV)
        peers = [peer("p1", name="gw1", groups=("gateways",))]
        nets = self._networks([NetBirdRouter("r1", "p1", (), 100, True, True)])
        state = build_desired_state(cfg, peers, nets, {}, SITES)
        self.assertEqual([r.site_name for r in state.routes], ["azzate"])

    def test_a_user_device_router_loses_its_routes(self):
        cfg = load_config(BASE_ENV)
        peers = [peer("p1", name="laptop", user_id="u1", groups=("azzate",))]
        nets = self._networks([NetBirdRouter("r1", "p1", (), 100, True, True)])
        state = build_desired_state(cfg, peers, nets, {}, SITES)

        self.assertEqual(state.members[0].kind, KIND_USER_DEVICE)
        self.assertFalse(state.members[0].is_router)
        self.assertEqual(state.routes, [])
        self.assertTrue(any("setup key" in s for s in state.skipped))

    def test_non_subnet_resources_are_skipped(self):
        cfg = load_config(BASE_ENV)
        peers = [peer("p1", groups=("azzate",))]
        nets = [
            NetBirdNetwork(
                id="net1",
                name="azzate-net",
                description=None,
                resources=[
                    NetBirdResource("r-h", "a host", "host", "1.1.1.1", True),
                    NetBirdResource("r-d", "a domain", "domain", "example.com", True),
                ],
                routers=[NetBirdRouter("r1", "p1", (), 100, True, True)],
            )
        ]
        state = build_desired_state(cfg, peers, nets, {}, SITES)
        self.assertEqual(state.routes, [])

    def test_an_unresolvable_site_skips_the_route_with_a_reason(self):
        cfg = load_config(BASE_ENV)
        peers = [peer("p1", groups=("devs",))]
        nets = [
            NetBirdNetwork(
                id="net1",
                name="mystery-net",
                description=None,
                resources=[
                    NetBirdResource("res1", "lan", "subnet", "10.10.0.0/16", True)
                ],
                routers=[NetBirdRouter("r1", "p1", (), 100, True, True)],
            )
        ]
        state = build_desired_state(cfg, peers, nets, {}, SITES)
        self.assertEqual(state.routes, [])
        self.assertTrue(any("mystery-net" in s for s in state.skipped))

    def test_a_disabled_resource_yields_a_disabled_route(self):
        cfg = load_config(BASE_ENV)
        peers = [peer("p1", groups=("azzate",))]
        nets = [
            NetBirdNetwork(
                id="net1",
                name="azzate-net",
                description=None,
                resources=[
                    NetBirdResource("res1", "lan", "subnet", "10.10.0.0/16", False)
                ],
                routers=[NetBirdRouter("r1", "p1", (), 100, True, True)],
            )
        ]
        state = build_desired_state(cfg, peers, nets, {}, SITES)
        self.assertEqual(len(state.routes), 1)
        self.assertFalse(state.routes[0].enabled)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
