"""The name rule: hostname → DNS label, never invented."""
from __future__ import annotations

import unittest

from mazedns_sync.naming import dns_label, fqdn, valid_domain, vip_name


class DnsLabelTests(unittest.TestCase):
    def test_already_a_label(self):
        self.assertEqual(dns_label("srv-01"), "srv-01")

    def test_lowercase_spaces_underscores(self):
        self.assertEqual(dns_label("Print Server_2"), "print-server-2")

    def test_accents_folded(self):
        self.assertEqual(dns_label("Caffè"), "caffe")

    def test_other_characters_dropped(self):
        self.assertEqual(dns_label("nas (old)!"), "nas-old")

    def test_edges_trimmed(self):
        self.assertEqual(dns_label("_tv_"), "tv")

    def test_a_dot_is_another_domain_not_glued(self):
        self.assertIsNone(dns_label("srv-01.lab"))

    def test_nothing_left(self):
        self.assertIsNone(dns_label("!!!"))
        self.assertIsNone(dns_label(""))

    def test_too_long_is_skipped_not_cut(self):
        self.assertEqual(dns_label("a" * 63), "a" * 63)
        self.assertIsNone(dns_label("a" * 64))


class DomainTests(unittest.TestCase):
    def test_valid(self):
        self.assertTrue(valid_domain("lab.example.internal"))
        self.assertTrue(valid_domain("lan"))

    def test_invalid(self):
        for d in ("", "Lab.example", "lab..example", "-lab.example", "lab_x.example"):
            self.assertFalse(valid_domain(d), d)

    def test_fqdn_length(self):
        self.assertEqual(fqdn("srv-01", "lab.example.internal"), "srv-01.lab.example.internal")
        self.assertIsNone(fqdn("a" * 63, ".".join(["b" * 63] * 3)))


class VipNameTests(unittest.TestCase):
    def test_full_name_as_it_is(self):
        self.assertEqual(vip_name("k8s.example.internal", "lab.example.internal"),
                         "k8s.example.internal")

    def test_lowercase_and_trailing_dot(self):
        self.assertEqual(vip_name("K8S.Example.Internal.", "lab"), "k8s.example.internal")

    def test_short_name_gets_the_domain(self):
        self.assertEqual(vip_name("PVE Cluster", "lab.example.internal"),
                         "pve-cluster.lab.example.internal")

    def test_invalid_full_name_is_none(self):
        for n in ("bad..name.example", "my_vip.example", "-x.example", "a." + "b" * 64):
            self.assertIsNone(vip_name(n, "lab"), n)


if __name__ == "__main__":
    unittest.main()
