"""Reconcile against the in-memory FakeMazeDNS (MazeDNS#38 contract).

Covers #217's "done when":
  1. the example produces exactly its record, and a re-run writes nothing;
  2. a manual rewrite with the same name is left alone and reported;
  3. removing the host (or its label) removes its record;
  4. a record switched off in MazeDNS stays off when its address changes;
plus rename, another sync's rows, a 409 race, DRY_RUN and a MazeDNS without
ownership.
"""
from __future__ import annotations

import unittest

from mazedns_sync.mapping import build_desired
from mazedns_sync.mazedns_client import MazeDNSTooOld
from mazedns_sync.reconcile import Reconciler

from tests.fake_mazedns import FakeMazeDNS
from tests.fixtures import cfg, host, iface, vip

NAME = "srv-01.lab.example.internal"
HID = "00000000-0000-0000-0000-0000000000aa"


def _srv(ip="10.20.30.10", hostname="srv-01", labels=("dns",)):
    return host(hostname, iface(None, "dhcp"), iface(ip), labels=labels, host_id=HID)


def _sync(dns, hosts, vs=(), **over):
    c = cfg(**over)
    return Reconciler(dns, c).run(build_desired(c, hosts, [], set(), list(vs)))


class ReconcileTests(unittest.TestCase):
    def test_creates_then_noop(self):
        dns = FakeMazeDNS()
        s = _sync(dns, [_srv()])
        self.assertEqual(s.created, 1)
        [row] = dns.find(NAME)
        self.assertEqual((row["value"], row["source"], row["external_id"], row["scope_type"]),
                         ("10.20.30.10", "ipmaze", f"host:{HID}", "all"))
        dns.writes.clear()
        s = _sync(dns, [_srv()])
        self.assertEqual((s.unchanged, dns.writes), (1, []))

    def test_manual_row_left_alone_and_reported(self):
        dns = FakeMazeDNS()
        manual = dns.seed(NAME, "A", "10.99.0.1")
        s = _sync(dns, [_srv()])
        self.assertEqual(dns.writes, [])
        self.assertEqual(dns.rows[manual]["value"], "10.99.0.1")
        self.assertEqual(len(s.conflicts), 1)
        self.assertIn("manual", s.conflicts[0])

    def test_manual_row_with_narrower_scope_is_no_conflict(self):
        # A site-scoped manual row and our scope-`all` one coexist in MazeDNS
        # (the narrower scope wins where it applies).
        dns = FakeMazeDNS()
        dns.seed(NAME, "A", "10.99.0.1", scope_type="sites")
        s = _sync(dns, [_srv()])
        self.assertEqual((s.created, s.conflicts), (1, []))

    def test_another_sources_row_is_a_conflict(self):
        dns = FakeMazeDNS()
        dns.seed(NAME, "A", "10.99.0.1", source="other-ipam", external_id="x")
        s = _sync(dns, [_srv()])
        self.assertEqual(dns.writes, [])
        self.assertIn("other-ipam", s.conflicts[0])

    def test_race_409_is_a_conflict_not_a_failure(self):
        dns = FakeMazeDNS()
        dns.race = "a manual rewrite already serves it"
        s = _sync(dns, [_srv()])
        self.assertEqual((s.created, len(s.conflicts)), (0, 1))

    def test_host_removed_or_unlabelled_deletes_its_record(self):
        other = host("nas-a", iface("10.20.30.99"), labels=())
        for hosts in ([other], [_srv(labels=())]):
            dns = FakeMazeDNS()
            _sync(dns, [_srv()])
            manual = dns.seed("printer.lab.example.internal", "A", "10.20.30.30")
            s = _sync(dns, hosts)
            self.assertEqual(s.deleted, 1)
            self.assertEqual(dns.find(NAME), [])
            self.assertIn(manual, dns.rows)

    def test_an_empty_ipmaze_deletes_nothing(self):
        """#449: no host, appliance or VIP at all — a fresh database after a
        move, a restore in progress, a token now landing in an empty scope —
        is not a reason to unpublish the whole zone."""
        dns = FakeMazeDNS()
        _sync(dns, [_srv()], [vip("k8s-api.example.internal", "10.20.30.40")])
        dns.writes.clear()
        s = _sync(dns, [])
        self.assertEqual(s.deleted, 0)
        self.assertEqual(dns.writes, [])
        self.assertEqual(len(dns.find(NAME)), 1)

    def test_readdress_keeps_enabled_off(self):
        dns = FakeMazeDNS()
        _sync(dns, [_srv()])
        [row] = dns.find(NAME)
        row["enabled"] = False  # switched off in the console
        s = _sync(dns, [_srv(ip="10.20.30.50")])
        self.assertEqual(s.updated, 1)
        self.assertEqual((row["value"], row["enabled"]), ("10.20.30.50", False))

    def test_rename_is_delete_then_create(self):
        dns = FakeMazeDNS()
        _sync(dns, [_srv()])
        s = _sync(dns, [_srv(hostname="srv-99")])
        self.assertEqual((s.deleted, s.created), (1, 1))
        self.assertEqual(dns.find(NAME), [])
        self.assertEqual(len(dns.find("srv-99.lab.example.internal")), 1)

    def test_v4_to_v6_swaps_the_type(self):
        dns = FakeMazeDNS()
        _sync(dns, [_srv()])
        s = _sync(dns, [_srv(ip="2001:db8::10")])
        self.assertEqual((s.deleted, s.created), (1, 1))
        self.assertEqual(dns.find(NAME, "A"), [])
        self.assertEqual(len(dns.find(NAME, "AAAA")), 1)

    def test_a_freed_name_is_taken_in_the_same_cycle(self):
        # srv-01 is renamed away and another host takes its name: the delete
        # runs before the create, so nothing conflicts.
        dns = FakeMazeDNS()
        _sync(dns, [_srv()])
        other = host("srv-01", iface("10.20.30.77"), host_id="00000000-0000-0000-0000-0000000000bb")
        s = _sync(dns, [_srv(hostname="srv-02"), other])
        self.assertEqual(s.conflicts, [])
        [row] = dns.find(NAME)
        self.assertEqual(row["value"], "10.20.30.77")

    def test_dry_run_writes_nothing(self):
        dns = FakeMazeDNS()
        s = _sync(dns, [_srv()], dry_run=True)
        self.assertEqual((s.created, dns.writes), (1, []))

    def test_server_without_ownership_is_refused_before_any_write(self):
        dns = FakeMazeDNS(owned=False)
        dns.seed(NAME, "A", "10.99.0.1")
        with self.assertRaises(MazeDNSTooOld):
            _sync(dns, [_srv()])
        self.assertEqual(dns.writes, [])

    def test_vips_switched_off_deletes_their_records(self):
        dns = FakeMazeDNS()
        vs = [vip("k8s-api.example.internal", "10.20.30.40")]
        s = _sync(dns, [], vs)
        self.assertEqual(s.created, 1)
        self.assertEqual(len(dns.find("k8s-api.example.internal")), 1)
        s = _sync(dns, [], vs, vips=False)
        self.assertEqual(s.deleted, 1)
        self.assertEqual(dns.find("k8s-api.example.internal"), [])

    def test_only_our_source_is_ours(self):
        # Same external_id, another source: not ours, never deleted.
        dns = FakeMazeDNS()
        theirs = dns.seed("x.lab.example.internal", "A", "10.0.0.1",
                          source="other-ipam", external_id=f"host:{HID}")
        _sync(dns, [])
        self.assertIn(theirs, dns.rows)


if __name__ == "__main__":
    unittest.main()
