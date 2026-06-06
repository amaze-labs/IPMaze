"""Reconcile behaviour tests against the in-memory FakeIPMaze.

Covers the prompt's verification checklist:
  1. first run creates networks / appliances / hosts (+ ports / interfaces)
  2. an identical re-run is a no-op (no writes)
  3. removing a client in Omada deletes only that synced host next run
  4. a manual (untagged) host is untouched
  5. DRY_RUN writes nothing
  6. SYNC_DELETE=false keeps a vanished host
"""
from __future__ import annotations

import unittest

from omada_sync.config import Config
from omada_sync.mapping import build_desired_state
from omada_sync.omada_client import OmadaClient, OmadaDevice, OmadaDevicePort, OmadaNetwork
from omada_sync.reconcile import Reconciler

from tests.fake_ipmaze import FakeIPMaze

SITE = "11111111-1111-1111-1111-111111111111"


def _cfg(dry_run=False, sync_delete=True) -> Config:
    return Config(
        ipmaze_url="http://x", ipmaze_site_id=SITE, ipmaze_token="ipmz_x",
        omada_base_url="http://o", omada_client_id="c", omada_client_secret="s",
        omadac_id="oc", omada_site="Default", ipmaze_tenant_id=None,
        sync_interval_seconds=300, sync_delete=sync_delete, dry_run=dry_run,
        external_source="omada", omada_verify_tls=True, run_once=True,
        log_level="WARNING",
    )


def _omada(with_client=True):
    nets = [OmadaNetwork(id="lan1", name="LAN", vlan=10,
                         gatewayIp="10.0.0.1", subnetMask="255.255.255.0")]
    devs = [
        OmadaDevice(mac="AA-BB-CC-00-00-01", name="gw", model="ER605",
                    type="gateway", ip="10.0.0.1"),
        OmadaDevice(mac="AA-BB-CC-00-00-02", name="sw1", model="TL-SG2008",
                    type="switch", ip="10.0.0.2",
                    ports=[OmadaDevicePort(port=1, name="p1", poe=True),
                           OmadaDevicePort(port=2, name="p2", poe=False)]),
    ]
    clients = []
    if with_client:
        clients.append(OmadaClient(mac="DE-AD-BE-EF-00-01", name="laptop",
                                   ip="10.0.0.50", wireless=False))
    return nets, devs, clients


def _sync(fake, cfg, with_client=True):
    nets, devs, clients = _omada(with_client=with_client)
    desired = build_desired_state(cfg, nets, devs, clients)
    return Reconciler(fake, cfg).run(desired)


class ReconcileTests(unittest.TestCase):
    def test_first_run_creates(self):
        fake = FakeIPMaze()
        s = _sync(fake, _cfg())
        self.assertEqual(len(fake.networks), 1)
        self.assertEqual(len(fake.appliances), 2)
        self.assertEqual(len(fake.ports), 2)          # switch ports
        self.assertEqual(len(fake.hosts), 1)
        self.assertEqual(len(fake.interfaces), 1)
        self.assertEqual((s.networks.created, s.appliances.created,
                          s.hosts.created), (1, 2, 1))
        # gateway → router, switch → switch
        kinds = sorted(a["kind"] for a in fake.appliances.values())
        self.assertEqual(kinds, ["router", "switch"])
        # everything carries the ownership tag
        self.assertTrue(all(n["external_source"] == "omada"
                            for n in fake.networks.values()))
        # appliance mgmt network resolved to the synced network
        sw = [a for a in fake.appliances.values() if a["kind"] == "switch"][0]
        self.assertTrue(sw["management_network_id"])
        # host interface placed in the matching network
        iface = list(fake.interfaces.values())[0]
        self.assertEqual(iface["network_id"], list(fake.networks)[0])

    def test_rerun_is_noop(self):
        fake = FakeIPMaze()
        _sync(fake, _cfg())
        fake.writes.clear()
        s = _sync(fake, _cfg())
        self.assertEqual(fake.writes, [], f"unexpected writes: {fake.writes}")
        self.assertEqual(s.networks.updated + s.appliances.updated
                         + s.hosts.updated + s.ports.updated
                         + s.interfaces.updated, 0)

    def test_removed_client_deletes_only_that_host(self):
        fake = FakeIPMaze()
        _sync(fake, _cfg())
        self.assertEqual(len(fake.hosts), 1)
        fake.writes.clear()
        s = _sync(fake, _cfg(), with_client=False)  # client gone in Omada
        self.assertEqual(len(fake.hosts), 0)
        self.assertEqual(s.hosts.deleted, 1)
        # networks/appliances untouched
        self.assertEqual(len(fake.networks), 1)
        self.assertEqual(len(fake.appliances), 2)
        self.assertNotIn("delete_network", fake.writes)
        self.assertNotIn("delete_appliance", fake.writes)

    def test_manual_untagged_row_untouched(self):
        fake = FakeIPMaze()
        # A hand-created host with NO external_source.
        fake.hosts["manual-1"] = {"id": "manual-1", "hostname": "by-hand",
                                  "external_source": None, "external_id": None}
        _sync(fake, _cfg(), with_client=False)  # nothing to mirror
        self.assertIn("manual-1", fake.hosts, "manual host must survive")
        # delete pass only sees tagged rows, so it never touched it
        self.assertNotIn("delete_host", fake.writes)

    def test_dry_run_writes_nothing(self):
        fake = FakeIPMaze()
        s = _sync(fake, _cfg(dry_run=True))
        self.assertEqual(fake.writes, [])
        self.assertEqual(len(fake.networks), 0)
        self.assertEqual(len(fake.hosts), 0)
        # ...but the plan still reports what it WOULD create
        self.assertEqual(s.networks.created, 1)
        self.assertEqual(s.hosts.created, 1)

    def test_sync_delete_false_keeps_vanished_host(self):
        fake = FakeIPMaze()
        _sync(fake, _cfg())
        _sync(fake, _cfg(sync_delete=False), with_client=False)
        self.assertEqual(len(fake.hosts), 1, "host kept when SYNC_DELETE=false")


if __name__ == "__main__":
    unittest.main(verbosity=2)
