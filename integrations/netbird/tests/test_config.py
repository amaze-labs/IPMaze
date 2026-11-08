"""Config validation — every problem reported at once, nothing guessed."""
from __future__ import annotations

import unittest

from netbird_sync.config import ConfigError, load_config

BASE = {
    "IPMAZE_URL": "https://ipmaze.example.com/",
    "IPMAZE_TOKEN": "ipmz_abc",
    "NETBIRD_TOKEN": "nbtok",
}


class TestConfig(unittest.TestCase):
    def test_defaults(self):
        cfg = load_config(BASE)
        self.assertEqual(cfg.ipmaze_url, "https://ipmaze.example.com")
        self.assertEqual(cfg.netbird_api_url, "https://api.netbird.io")
        self.assertEqual(cfg.overlay_name, "netbird")
        self.assertEqual(cfg.external_source, "netbird")
        self.assertEqual(cfg.overlay_interface, "wt0")
        self.assertTrue(cfg.sync_user_devices)
        self.assertTrue(cfg.sync_delete)
        self.assertFalse(cfg.dry_run)
        self.assertFalse(cfg.run_once)
        self.assertEqual(cfg.sync_interval_seconds, 300)
        self.assertFalse(cfg.manages_overlay_network)

    def test_missing_required_are_all_reported(self):
        with self.assertRaises(ConfigError) as ctx:
            load_config({})
        msg = str(ctx.exception)
        for var in ("IPMAZE_URL", "IPMAZE_TOKEN", "NETBIRD_TOKEN"):
            self.assertIn(var, msg)

    def test_token_prefix_is_checked(self):
        with self.assertRaises(ConfigError) as ctx:
            load_config({**BASE, "IPMAZE_TOKEN": "wrong_abc"})
        self.assertIn("ipmz_", str(ctx.exception))

    def test_tenant_id_refused_with_a_tenant_token(self):
        with self.assertRaises(ConfigError) as ctx:
            load_config(
                {**BASE, "IPMAZE_TOKEN": "ipmzt_abc", "IPMAZE_TENANT_ID": "t1"}
            )
        self.assertIn("IPMAZE_TENANT_ID", str(ctx.exception))
        # ...but it is fine with a user token.
        cfg = load_config({**BASE, "IPMAZE_TENANT_ID": "t1"})
        self.assertEqual(cfg.ipmaze_tenant_id, "t1")

    def test_subnet_alone_turns_interfaces_on(self):
        cfg = load_config({**BASE, "NETBIRD_OVERLAY_SUBNET": "100.64.0.5/10"})
        self.assertTrue(cfg.manages_overlay_network)
        # Normalised to the network address, like every IPMaze subnet.
        self.assertEqual(cfg.overlay_subnet, "100.64.0.0/10")
        self.assertFalse(load_config(BASE).manages_overlay_network)

    def test_overlay_site_is_ignored_with_a_warning(self):
        with self.assertLogs("netbird_sync", level="WARNING") as logs:
            cfg = load_config({**BASE, "NETBIRD_OVERLAY_SITE": "mesh-site"})
        self.assertIn("NETBIRD_OVERLAY_SITE", "\n".join(logs.output))
        self.assertIn("deprecated", "\n".join(logs.output))
        # A site alone is no longer a half-pair error, and turns nothing on.
        self.assertFalse(cfg.manages_overlay_network)

    def test_overlay_subnet_must_be_a_cidr(self):
        with self.assertRaises(ConfigError) as ctx:
            load_config(
                {
                    **BASE,
                    "NETBIRD_OVERLAY_SUBNET": "not-a-cidr",
                }
            )
        self.assertIn("NETBIRD_OVERLAY_SUBNET", str(ctx.exception))

    def test_interval_floor_and_bad_booleans(self):
        with self.assertRaises(ConfigError) as ctx:
            load_config({**BASE, "SYNC_INTERVAL_SECONDS": "5"})
        self.assertIn("SYNC_INTERVAL_SECONDS", str(ctx.exception))

        with self.assertRaises(ConfigError) as ctx:
            load_config({**BASE, "DRY_RUN": "maybe"})
        self.assertIn("DRY_RUN", str(ctx.exception))

    def test_user_devices_can_be_turned_off(self):
        cfg = load_config({**BASE, "NETBIRD_SYNC_USER_DEVICES": "false"})
        self.assertFalse(cfg.sync_user_devices)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
