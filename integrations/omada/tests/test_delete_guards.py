"""The delete pass never wipes the inventory on an outage, and never takes
hand-made rows with a mirrored network (#447).

- An answer from Omada with no networks (or no devices) while the sync owns
  some is an outage, a lost scope or a restore — not "everything is gone":
  that kind's delete pass is skipped for the cycle.
- Deleting a Network cascades to every interface, VIP and reservation on it,
  made by hand or not: a mirrored network that still holds a row the sync
  doesn't own is left in place."""
from __future__ import annotations

import unittest

from omada_sync.mapping import build_desired_state
from omada_sync.reconcile import Reconciler

from tests.fake_ipmaze import FakeIPMaze
from tests.test_reconcile import _cfg, _omada, _sync


def _sync_with(fake, nets, devs, clients):
    cfg = _cfg()
    return Reconciler(fake, cfg).run(build_desired_state(cfg, nets, devs, clients))


class EmptyAnswerTests(unittest.TestCase):
    def test_an_empty_answer_deletes_nothing(self):
        fake = FakeIPMaze()
        _sync(fake, _cfg())
        fake.writes.clear()
        s = _sync_with(fake, [], [], [])
        self.assertEqual(len(fake.networks), 1)
        self.assertEqual(len(fake.appliances), 2)
        self.assertNotIn("delete_network", fake.writes)
        self.assertNotIn("delete_appliance", fake.writes)
        self.assertEqual((s.networks.deleted, s.appliances.deleted), (0, 0))

    def test_no_devices_keeps_the_appliances(self):
        fake = FakeIPMaze()
        _sync(fake, _cfg())
        nets, _, clients = _omada()
        _sync_with(fake, nets, [], clients)
        self.assertEqual(len(fake.appliances), 2)

    def test_a_vlan_really_removed_is_still_deleted(self):
        fake = FakeIPMaze()
        nets, devs, clients = _omada(with_client=False)
        from omada_sync.omada_client import OmadaNetwork
        guest = OmadaNetwork(id="lan2", name="Guest", vlan=20,
                             gatewayIp="10.0.20.1", subnetMask="255.255.255.0")
        _sync_with(fake, nets + [guest], devs, clients)
        self.assertEqual(len(fake.networks), 2)
        s = _sync_with(fake, nets, devs, clients)
        self.assertEqual(len(fake.networks), 1)
        self.assertEqual(s.networks.deleted, 1)


class ForeignRowsTests(unittest.TestCase):
    def _mirrored_guest(self, fake):
        from omada_sync.omada_client import OmadaNetwork
        nets, devs, clients = _omada(with_client=False)
        guest = OmadaNetwork(id="lan2", name="Guest", vlan=20,
                             gatewayIp="10.0.20.1", subnetMask="255.255.255.0")
        _sync_with(fake, nets + [guest], devs, clients)
        nid = next(n["id"] for n in fake.networks.values() if n["subnet"] == "10.0.20.0/24")
        return nid, (nets, devs, clients)

    def test_a_network_holding_a_hand_made_interface_is_kept(self):
        fake = FakeIPMaze()
        nid, (nets, devs, clients) = self._mirrored_guest(fake)
        fake.hosts["manual-1"] = {"id": "manual-1", "hostname": "nas-a",
                                  "external_source": None, "external_id": None}
        fake.interfaces["manual-if"] = {"id": "manual-if", "host_id": "manual-1",
                                        "network_id": nid, "ip": "10.0.20.10",
                                        "mac": "02:00:00:00:00:10"}
        s = _sync_with(fake, nets, devs, clients)   # Guest gone from Omada
        self.assertIn(nid, fake.networks)
        self.assertIn("manual-if", fake.interfaces)
        self.assertEqual(s.networks.deleted, 0)
        self.assertEqual(s.networks.skipped, 1)

    def test_a_network_holding_a_vip_or_a_reservation_is_kept(self):
        for table, row in (
            ("vips", {"id": "vip-1", "ip": "10.0.20.5", "hostname": "vip-a"}),
            ("reservations", {"id": "res-1", "ip": "10.0.20.6", "note": "printer"}),
        ):
            with self.subTest(table):
                fake = FakeIPMaze()
                nid, (nets, devs, clients) = self._mirrored_guest(fake)
                getattr(fake, table)[row["id"]] = {**row, "network_id": nid}
                _sync_with(fake, nets, devs, clients)
                self.assertIn(nid, fake.networks)
                self.assertIn(row["id"], getattr(fake, table))

    def test_the_syncs_own_hosts_dont_keep_a_network(self):
        fake = FakeIPMaze()
        from omada_sync.omada_client import OmadaClient
        nid, (nets, devs, _) = self._mirrored_guest(fake)
        guest_client = [OmadaClient(mac="DE-AD-BE-EF-00-20", name="phone",
                                    ip="10.0.20.50", wireless=True)]
        from omada_sync.omada_client import OmadaNetwork
        guest = OmadaNetwork(id="lan2", name="Guest", vlan=20,
                             gatewayIp="10.0.20.1", subnetMask="255.255.255.0")
        _sync_with(fake, nets + [guest], devs, guest_client)
        _sync_with(fake, nets, devs, [])           # the VLAN and its client go
        self.assertNotIn(nid, fake.networks)


if __name__ == "__main__":
    unittest.main(verbosity=2)
