"""One container per IPMaze Site, all with the default EXTERNAL_SOURCE
(#448): each sync owns only the rows of ITS site. They were listed by tag
alone, so two sites' containers saw each other's networks, appliances and
hosts as vanished, deleted them every cycle and recreated their own."""
from __future__ import annotations

import dataclasses
import unittest

from omada_sync.mapping import build_desired_state
from omada_sync.omada_client import OmadaClient, OmadaDevice, OmadaNetwork
from omada_sync.reconcile import Reconciler

from tests.fake_ipmaze import FakeIPMaze
from tests.test_reconcile import _cfg

SITE_A = "11111111-1111-1111-1111-111111111111"
SITE_B = "22222222-2222-2222-2222-222222222222"


def _site(octet: int, suffix: str):
    nets = [OmadaNetwork(id=f"lan-{suffix}", name="LAN", vlan=10,
                         gatewayIp=f"10.{octet}.0.1", subnetMask="255.255.255.0")]
    devs = [OmadaDevice(mac=f"AA-BB-CC-00-{octet:02d}-01", name=f"sw-{suffix}",
                        model="TL-SG2008", type="switch", ip=f"10.{octet}.0.2")]
    clients = [OmadaClient(mac=f"DE-AD-BE-EF-{octet:02d}-01", name=f"pc-{suffix}",
                           ip=f"10.{octet}.0.50", wireless=False)]
    return nets, devs, clients


def _run(fake, site_id, octet, suffix):
    cfg = dataclasses.replace(_cfg(), ipmaze_site_id=site_id)
    return Reconciler(fake, cfg).run(build_desired_state(cfg, *_site(octet, suffix)))


class OneContainerPerSiteTests(unittest.TestCase):
    def test_two_sites_with_the_default_tag_leave_each_other_alone(self):
        fake = FakeIPMaze()
        _run(fake, SITE_A, 20, "alpha")
        _run(fake, SITE_B, 30, "bravo")
        fake.writes.clear()
        for _ in range(2):
            sa = _run(fake, SITE_A, 20, "alpha")
            sb = _run(fake, SITE_B, 30, "bravo")
            for s in (sa, sb):
                self.assertEqual(
                    (s.networks.deleted, s.appliances.deleted, s.hosts.deleted), (0, 0, 0)
                )
        self.assertEqual(fake.writes, [], f"unexpected writes: {fake.writes}")
        self.assertEqual(len(fake.networks), 2)
        self.assertEqual(len(fake.appliances), 2)
        self.assertEqual(len(fake.hosts), 2)

    def test_a_site_still_deletes_its_own_vanished_client(self):
        fake = FakeIPMaze()
        _run(fake, SITE_A, 20, "alpha")
        _run(fake, SITE_B, 30, "bravo")
        cfg = dataclasses.replace(_cfg(), ipmaze_site_id=SITE_A)
        nets, devs, _ = _site(20, "alpha")
        s = Reconciler(fake, cfg).run(build_desired_state(cfg, nets, devs, []))
        self.assertEqual(s.hosts.deleted, 1)
        self.assertEqual(sorted(h["hostname"] for h in fake.hosts.values()), ["pc-bravo"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
