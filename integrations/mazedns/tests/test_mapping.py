"""Which objects get a record, by which address and name."""
from __future__ import annotations

import unittest

from mazedns_sync.mapping import build_desired

from tests.fixtures import VPN, appliance, cfg, host, iface


def _records(hosts=(), aps=(), overlays=frozenset(), **over):
    d = build_desired(cfg(**over), list(hosts), list(aps), set(overlays))
    return {(r.domain, r.rrtype, r.value) for r in d.records.values()}, d


class MappingTests(unittest.TestCase):
    def test_issue_example(self):
        recs, _ = _records(
            hosts=[
                host("srv-01", iface(None, "dhcp"), iface("10.20.30.10")),
                host("srv-02", iface("10.20.30.11"), labels=()),
            ],
            aps=[appliance("sw-core", "10.20.30.2")],
        )
        self.assertEqual(recs, {
            ("srv-01.lab.example.internal", "A", "10.20.30.10"),
            ("sw-core.lab.example.internal", "A", "10.20.30.2"),
        })

    def test_first_static_interface_only(self):
        recs, _ = _records(hosts=[host("srv-01", iface("10.20.30.10"), iface("10.20.30.11"))])
        self.assertEqual(recs, {("srv-01.lab.example.internal", "A", "10.20.30.10")})

    def test_none_and_dhcp_publish_nothing(self):
        recs, d = _records(hosts=[host("tv", iface(None, "dhcp"), iface(None, "none"))])
        self.assertEqual(recs, set())
        self.assertEqual(d.skipped, [])

    def test_overlay_address_passed_over(self):
        recs, _ = _records(
            hosts=[host("srv-01", iface("100.64.0.5", network=VPN), iface("10.20.30.10"))],
            overlays={VPN},
        )
        self.assertEqual(recs, {("srv-01.lab.example.internal", "A", "10.20.30.10")})

    def test_label_is_exact(self):
        recs, _ = _records(hosts=[host("srv-01", iface("10.20.30.10"), labels=("DNS",))])
        self.assertEqual(recs, set())

    def test_ipv6_is_aaaa(self):
        recs, _ = _records(hosts=[host("srv-01", iface("2001:DB8::10"))])
        self.assertEqual(recs, {("srv-01.lab.example.internal", "AAAA", "2001:db8::10")})

    def test_appliances_switch(self):
        recs, _ = _records(aps=[appliance("sw-core", "10.20.30.2")], appliances=False)
        self.assertEqual(recs, set())

    def test_appliance_without_ip(self):
        recs, _ = _records(aps=[appliance("sw-core", None)])
        self.assertEqual(recs, set())

    def test_name_that_cant_be_a_label_is_reported(self):
        recs, d = _records(hosts=[host("srv-01.old", iface("10.20.30.10"))])
        self.assertEqual(recs, set())
        self.assertEqual(len(d.skipped), 1)
        self.assertIn("srv-01.old", d.skipped[0])

    def test_collision_publishes_neither(self):
        recs, d = _records(
            hosts=[host("NAS", iface("10.20.30.20")), host("nas", iface("10.20.30.21"))],
            aps=[appliance("printer", "10.20.30.30")],
        )
        self.assertEqual(recs, {("printer.lab.example.internal", "A", "10.20.30.30")})
        self.assertEqual(len(d.skipped), 1)
        self.assertIn("'NAS'", d.skipped[0])
        self.assertIn("'nas'", d.skipped[0])

    def test_host_and_appliance_collide_too(self):
        recs, _ = _records(hosts=[host("gw", iface("10.20.30.1"))],
                           aps=[appliance("gw", "10.20.30.254")])
        self.assertEqual(recs, set())

    def test_external_ids(self):
        _, d = _records(hosts=[host("srv-01", iface("10.20.30.10"), host_id="h-1")],
                        aps=[appliance("sw-core", "10.20.30.2", appliance_id="a-1")])
        self.assertEqual(set(d.records), {"host:h-1", "appliance:a-1"})


if __name__ == "__main__":
    unittest.main()
