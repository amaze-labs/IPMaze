"""Configuration: every problem reported at once."""
from __future__ import annotations

import unittest

from mazedns_sync.config import ConfigError, load_config

GOOD = {
    "IPMAZE_URL": "https://ipmaze.example.com/",
    "IPMAZE_TOKEN": "ipmz_x",
    "MAZEDNS_URL": "https://dns.example.internal",
    "MAZEDNS_TOKEN": "mzd_x",
    "MAZEDNS_DOMAIN": "Lab.Example.Internal.",
    "MAZEDNS_LABEL": "dns",
}


class ConfigTests(unittest.TestCase):
    def test_minimal(self):
        cfg = load_config(GOOD)
        self.assertEqual(cfg.ipmaze_url, "https://ipmaze.example.com")
        self.assertEqual(cfg.domain, "lab.example.internal")
        self.assertTrue(cfg.appliances)
        self.assertTrue(cfg.vips)
        self.assertEqual(cfg.source, "ipmaze")
        self.assertEqual(cfg.sync_interval_seconds, 300)

    def test_every_missing_variable_named(self):
        with self.assertRaises(ConfigError) as ctx:
            load_config({})
        for var in GOOD:
            self.assertIn(f"{var} is required", str(ctx.exception))

    def test_wrong_token_prefixes(self):
        with self.assertRaises(ConfigError) as ctx:
            load_config({**GOOD, "IPMAZE_TOKEN": "abc", "MAZEDNS_TOKEN": "ipmz_x"})
        self.assertIn("IPMAZE_TOKEN", str(ctx.exception))
        self.assertIn("MAZEDNS_TOKEN", str(ctx.exception))

    def test_bad_domain_and_source(self):
        with self.assertRaises(ConfigError) as ctx:
            load_config({**GOOD, "MAZEDNS_DOMAIN": "lab_x.example", "MAZEDNS_SOURCE": "IPMaze"})
        self.assertIn("MAZEDNS_DOMAIN", str(ctx.exception))
        self.assertIn("MAZEDNS_SOURCE", str(ctx.exception))

    def test_tenant_id_with_tenant_token(self):
        with self.assertRaises(ConfigError):
            load_config({**GOOD, "IPMAZE_TOKEN": "ipmzt_x", "IPMAZE_TENANT_ID": "t"})


if __name__ == "__main__":
    unittest.main()
