"""Runs the real scripts against a real IPMaze (this repository's backend, on a
scratch database), with fake DhcpServer cmdlets. All data is invented.

    cd integrations/windows-dhcp
    uv run --project ../../backend python -m unittest discover -s tests

PWSH names the PowerShell to test: by default `powershell` (5.1) on Windows,
`pwsh` elsewhere.
"""

import copy
import http.cookiejar
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
INTEGRATION = HERE.parent
sys.path.insert(0, str(ROOT / "backend"))
import token_limits  # noqa: E402

PWSH = os.environ.get("PWSH") or ("powershell" if os.name == "nt" else "pwsh")

SCOPE = {
    "id": "10.20.0.0", "mask": "255.255.255.0", "name": "Office café", "description": "floor 1",
    "start": "10.20.0.50", "end": "10.20.0.200",
    "options": {"3": ["10.20.0.1"], "15": ["corp.example"]},
    "exclusions": [["10.20.0.60", "10.20.0.69"]],
    "reservations": [
        {"ip": "10.20.0.10", "mac": "02-00-00-00-00-10", "name": "printer01.corp.example", "description": "Drucker Büro"},
        {"ip": "10.20.0.11", "mac": "02-00-00-00-00-11", "name": "scanner01", "description": ""},
    ],
    "leases": [
        {"ip": "10.20.0.51", "mac": "02-00-00-00-00-51", "name": "laptop01.corp.example", "state": "Active"},
        {"ip": "10.20.0.10", "mac": "02-00-00-00-00-10", "name": "printer01", "state": "ActiveReservation"},
    ],
}
SERVERS = {"dhcp01": {"options": {"6": ["10.20.0.2", "10.20.0.3"]}, "scopes": [SCOPE]}}


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Ipmaze(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.work = Path(tempfile.mkdtemp())
        port = free_port()
        cls.url = f"http://127.0.0.1:{port}"
        env = dict(
            os.environ, DATABASE_FILE=str(cls.work / "test.db"), SECRET_KEY="test-only-" * 5,
            COOKIE_SECURE="false", RATE_LIMIT_ENABLED="false",
        )
        env.pop("DATABASE_URL", None)
        cls.log = open(cls.work / "server.log", "wb")
        cls.server = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "main:app", "--port", str(port)],
            cwd=ROOT / "backend", env=env, stdout=cls.log, stderr=subprocess.STDOUT,
        )
        for _ in range(120):
            try:
                urllib.request.urlopen(cls.url + "/health", timeout=1)
                return
            except OSError:
                time.sleep(0.5)
        raise RuntimeError((cls.work / "server.log").read_text(errors="replace"))

    @classmethod
    def tearDownClass(cls):
        cls.server.terminate()
        cls.server.wait(30)
        cls.log.close()
        shutil.rmtree(cls.work, ignore_errors=True)

    def setUp(self):
        # A new account per test: an empty workspace.
        self.dir = Path(tempfile.mkdtemp(dir=self.work))
        self.snapshots = self.dir / "snapshots"
        self.snapshots.mkdir()
        self.servers = copy.deepcopy(SERVERS)
        self.scope = self.servers["dhcp01"]["scopes"][0]
        self.config = {
            "ipmazeUrl": self.url, "snapshotPath": str(self.snapshots),
            "servers": [{"name": "dhcp01", "site": "site-a"}],
        }
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.account = {"username": f"u{self.dir.name}"[:30].replace("_", "x"), "password": "correct horse battery staple"}
        self._send(opener, "POST", "/api/register", self.account)
        self._send(opener, "POST", "/api/login", self.account)
        self.token = self._send(opener, "POST", "/api/users/me/api-tokens", {"name": "dhcp", "scope": "read-write"})["token"]
        self.site = self.api("POST", "/api/sites", {"name": "site-a"})

    def _send(self, opener, method, path, body=None, headers=None):
        request = urllib.request.Request(
            self.url + path, method=method, data=None if body is None else json.dumps(body).encode(),
            headers={"Content-Type": "application/json", "Origin": self.url, **(headers or {})},
        )
        with opener.open(request, timeout=30) as response:
            return json.loads(response.read())

    def api(self, method, path, body=None):
        return self._send(urllib.request.build_opener(), method, path, body, {"Authorization": f"Bearer {self.token}"})

    def run_ps(self, *args, expect=0, env=None):
        command = [PWSH, "-NoProfile", "-NonInteractive"]
        if os.name == "nt":
            command += ["-ExecutionPolicy", "Bypass"]
        done = subprocess.run(
            command + ["-File", *map(str, args)], capture_output=True, timeout=180,
            env=dict(os.environ, **(env or {})),
        )
        output = (done.stdout + done.stderr).decode(errors="replace")
        self.assertEqual(done.returncode, expect, output)
        return output

    def collect(self, leases=False, servers="dhcp01", expect=0):
        fake = self.dir / "fake.json"
        fake.write_text(json.dumps(self.servers), encoding="utf-8")
        args = [HERE / "fake_dhcp.ps1", "-Collector", INTEGRATION / "Export-IpmazeDhcp.ps1",
                "-OutputDirectory", self.snapshots, "-Servers", servers]
        if leases:
            args.append("-IncludeLeases")
        return self.run_ps(*args, expect=expect, env={"FAKE_DHCP": str(fake)})

    def sync(self, *switches, expect=0, token=None):
        config = self.dir / "config.json"
        config.write_text(json.dumps(self.config), encoding="utf-8")
        return self.run_ps(
            INTEGRATION / "Sync-IpmazeDhcp.ps1", "-ConfigPath", config, *switches,
            expect=expect, env={"IPMAZE_TOKEN": token or self.token},
        )

    def hosts(self):
        return {h["hostname"]: h for h in self.api("GET", "/api/hosts/overview")}

    def networks(self):
        return {n["subnet"]: n for n in self.api("GET", "/api/networks")}

    def address(self, host):
        (interface,) = host["interfaces"]
        return interface["ip"], interface["mac"], interface["addressing"]

    # ---- tests -------------------------------------------------------------

    def test_scope_options_and_reservations(self):
        self.collect()
        self.sync()
        network = self.networks()["10.20.0.0/24"]
        self.assertEqual(
            (network["dhcp_start"], network["dhcp_end"], network["gateway"], network["dhcp_dns"]),
            ("10.20.0.50", "10.20.0.200", "10.20.0.1", ["10.20.0.2", "10.20.0.3"]),
        )
        self.assertEqual(network["external_source"], "windows-dhcp")
        for text in ("Office café - floor 1", "domain: corp.example", "exclusions: 10.20.0.60-10.20.0.69", "dhcp01"):
            self.assertIn(text, network["description"])
        printer = self.hosts()["printer01"]
        self.assertEqual(self.address(printer), ("10.20.0.10", "02:00:00:00:00:10", "reserved"))
        self.assertEqual(printer["description"], "Drucker Büro; printer01.corp.example")

    def test_second_run_changes_nothing(self):
        self.collect(leases=True)
        self.config["includeLeases"] = True
        self.sync()
        self.assertIn("created=0 updated=0 deleted=0", self.sync("-Prune"))

    def test_dry_run_writes_nothing(self):
        self.collect()
        self.assertIn("would create network 10.20.0.0/24", self.sync("-DryRun"))
        self.assertEqual((self.networks(), self.hosts()), ({}, {}))

    def test_changes_swaps_and_replaced_card(self):
        self.collect()
        self.sync()
        first, second = self.scope["reservations"]
        first["ip"], second["ip"] = second["ip"], first["ip"]
        self.scope["end"] = "10.20.0.220"
        self.collect()
        self.sync()
        hosts = self.hosts()
        self.assertEqual(self.address(hosts["printer01"])[0], "10.20.0.11")
        self.assertEqual(self.address(hosts["scanner01"])[0], "10.20.0.10")
        self.assertEqual(self.networks()["10.20.0.0/24"]["dhcp_end"], "10.20.0.220")

        first["mac"] = "02-00-00-00-00-99"
        self.collect()
        self.sync()
        replaced = self.hosts()["printer01"]
        self.assertEqual(replaced["id"], hosts["printer01"]["id"])
        self.assertEqual(self.address(replaced)[1], "02:00:00:00:00:99")

    def test_what_a_person_typed_is_left_alone(self):
        network = self.api("POST", "/api/networks", {
            "subnet": "10.20.0.0/24", "site_id": self.site["id"], "description": "hand made"})
        typed = self.api("POST", "/api/hosts", {"hostname": "my-printer"})
        self.api("POST", "/api/interfaces", {"host_id": typed["id"], "network_id": network["id"], "ip": "10.20.0.10"})
        self.api("POST", "/api/reservations", {"network_id": network["id"], "ip": "10.20.0.11", "note": "keep"})
        self.collect()
        self.sync("-Prune")
        self.assertEqual(self.networks()["10.20.0.0/24"]["description"], "hand made")
        self.assertEqual(list(self.hosts()), ["my-printer"])
        self.assertEqual(len(self.api("GET", "/api/reservations")), 1)

    def test_prune_needs_the_switch_and_keeps_edited_hosts(self):
        self.collect()
        self.sync()
        label = self.api("POST", "/api/labels", {"name": "keep-me"})
        self.api("PUT", f"/api/hosts/{self.hosts()['scanner01']['id']}", {"label_ids": [label["id"]]})
        self.scope["reservations"] = []
        self.collect()
        self.sync()
        self.assertEqual(set(self.hosts()), {"printer01", "scanner01"})
        self.sync("-Prune")
        self.assertEqual(set(self.hosts()), {"scanner01"})

    def test_no_prune_without_every_server(self):
        self.collect()
        self.sync()
        self.scope["reservations"] = []
        self.collect()
        self.config["servers"].append({"name": "dhcp02", "site": "site-a"})
        self.assertIn("prune skipped", self.sync("-Prune"))
        self.assertEqual(len(self.hosts()), 2)

    def test_stale_snapshot_is_refused(self):
        self.collect()
        path = self.snapshots / "dhcp-dhcp01.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        data["collectedAt"] = "2020-01-01T00:00:00.0000000Z"
        path.write_text(json.dumps(data), encoding="utf-8")
        self.assertIn("hours old", self.sync(expect=1))
        self.assertEqual(self.networks(), {})

    def test_mass_delete_needs_force(self):
        self.scope["reservations"] = [
            {"ip": f"10.20.0.{n}", "mac": f"02-00-00-00-01-{n:02d}", "name": f"dev{n}", "description": ""}
            for n in range(10, 18)
        ]
        self.collect()
        self.sync()
        self.scope["reservations"] = []
        self.collect()
        self.assertIn("-Force", self.sync("-Prune", expect=1))
        self.assertEqual(len(self.hosts()), 8)
        self.sync("-Prune", "-Force")
        self.assertEqual(self.hosts(), {})

    def test_failover_pair_is_one_network(self):
        self.servers["dhcp02"] = copy.deepcopy(self.servers["dhcp01"])
        self.config["servers"].append({"name": "dhcp02", "site": "site-a"})
        self.collect(servers="dhcp01,dhcp02")
        self.sync()
        self.assertEqual(len(self.networks()), 1)
        self.assertEqual(len(self.hosts()), 2)

    def test_leases_then_reserved(self):
        self.config["includeLeases"] = True
        self.collect(leases=True)
        self.sync()
        laptop = self.hosts()["laptop01"]
        self.assertEqual(self.address(laptop), (None, "02:00:00:00:00:51", "dhcp"))
        self.scope["reservations"].append(
            {"ip": "10.20.0.12", "mac": "02-00-00-00-00-51", "name": "laptop01", "description": ""})
        self.scope["leases"] = []
        self.collect(leases=True)
        self.sync("-Prune")
        converted = self.hosts()["laptop01"]
        self.assertEqual(converted["id"], laptop["id"])
        self.assertEqual(self.address(converted)[::2], ("10.20.0.12", "reserved"))

    def test_scope_override_and_unknown_site(self):
        self.config["servers"][0]["site"] = "nowhere"
        self.collect()
        self.assertIn("sites are named 'nowhere'", self.sync())
        self.assertEqual(self.networks(), {})
        self.config["scopes"] = {"10.20.0.0/24": {"site": "site-a", "vlan": 20}}
        self.sync()
        self.assertEqual(self.networks()["10.20.0.0/24"]["vlan"], 20)

    def test_unreachable_server_writes_no_snapshot(self):
        self.collect(servers="dhcp01,gone", expect=1)
        self.assertEqual([p.name for p in self.snapshots.iterdir()], ["dhcp-dhcp01.json"])

    def test_prune_ignores_subnets_it_did_not_read(self):
        self.collect()
        self.sync()
        self.scope["id"], self.scope["start"], self.scope["end"] = "10.30.0.0", "10.30.0.50", "10.30.0.200"
        self.scope["options"], self.scope["exclusions"], self.scope["reservations"] = {}, [], []
        self.collect()
        self.sync("-Prune")
        self.assertEqual(len(self.hosts()), 2)

    def test_hand_edits_survive(self):
        self.collect()
        self.sync()
        hosts = self.hosts()
        self.api("PUT", f"/api/hosts/{hosts['scanner01']['id']}", {"description": "by the door"})
        (printer,) = hosts["printer01"]["interfaces"]
        self.api("PUT", f"/api/interfaces/{printer['id']}", {"addressing": "static"})
        self.sync()
        self.assertEqual(self.hosts()["scanner01"]["description"], "by the door")
        self.scope["reservations"] = []
        self.collect()
        self.sync("-Prune")
        self.assertEqual(self.address(self.hosts()["printer01"])[::2], ("10.20.0.10", "static"))

    def test_address_of_a_dropped_reservation_is_reused(self):
        self.collect()
        self.sync()
        printer, scanner = self.scope["reservations"]
        scanner["ip"] = printer["ip"]
        self.scope["reservations"] = [scanner]
        self.collect()
        self.sync()
        self.assertEqual(self.address(self.hosts()["scanner01"])[0], "10.20.0.10")

    def test_one_client_two_addresses_settles(self):
        twice = dict(self.scope["reservations"][0], ip="10.20.0.20")
        self.scope["reservations"].append(twice)
        self.collect()
        self.sync()
        self.assertIn("created=0 updated=0 deleted=0", self.sync("-Prune"))

    # ---- one subnet, two sites (#724) --------------------------------------

    def placed(self):
        """{(site, subnet): network} and {(site, ip): host}."""
        sites = {s["id"]: s["name"] for s in self.api("GET", "/api/sites")}
        rows = self.api("GET", "/api/networks")
        networks = {(sites[n["site_id"]], n["subnet"]): n for n in rows}
        self.assertEqual(len(networks), len(rows))
        hosts = {
            (sites[i["network"]["site_id"]], i["ip"]): h
            for h in self.api("GET", "/api/hosts/overview") for i in h["interfaces"]
        }
        return networks, hosts

    def branch(self, *reservations):
        """A second server, at site-b, with the subnet of the first."""
        self.api("POST", "/api/sites", {"name": "site-b"})
        self.servers["dhcp02"] = {"options": {}, "scopes": [dict(
            copy.deepcopy(SCOPE), name="Branch", end="10.20.0.150", leases=[], reservations=list(reservations))]}
        self.config["servers"].append({"name": "dhcp02", "site": "site-b"})
        self.collect(servers="dhcp01,dhcp02")

    def test_one_subnet_at_two_sites_is_two_networks(self):
        nas = {"ip": "10.20.0.30", "mac": "02-00-00-00-00-30", "name": "branch-nas", "description": ""}
        # the same card, name and address as at site-a
        self.branch(nas, copy.deepcopy(SCOPE["reservations"][0]))
        self.sync()
        networks, hosts = self.placed()
        self.assertEqual(
            {site: n["dhcp_end"] for (site, _), n in networks.items()},
            {"site-a": "10.20.0.200", "site-b": "10.20.0.150"})
        self.assertEqual(set(hosts), {
            ("site-a", "10.20.0.10"), ("site-a", "10.20.0.11"), ("site-b", "10.20.0.10"), ("site-b", "10.20.0.30")})
        self.assertEqual(hosts["site-b", "10.20.0.30"]["hostname"], "branch-nas")
        self.assertIn("created=0 updated=0 deleted=0", self.sync("-Prune"))

        # gone at one site only
        self.servers["dhcp02"]["scopes"][0]["reservations"] = [nas]
        self.collect(servers="dhcp01,dhcp02")
        self.sync("-Prune")
        left = self.placed()[1]
        self.assertEqual(set(hosts) - set(left), {("site-b", "10.20.0.10")})
        self.assertEqual({k: h["id"] for k, h in left.items()}, {k: hosts[k]["id"] for k in left})

    def test_a_typed_twin_at_another_site_is_left_alone(self):
        other = self.api("POST", "/api/sites", {"name": "site-b"})
        typed = self.api("POST", "/api/networks", {
            "subnet": "10.20.0.0/24", "site_id": other["id"], "description": "hand made"})
        self.collect()
        self.sync("-Prune")
        networks, hosts = self.placed()
        self.assertEqual(set(networks), {("site-a", "10.20.0.0/24"), ("site-b", "10.20.0.0/24")})
        twin = networks["site-b", "10.20.0.0/24"]
        self.assertEqual((twin["id"], twin["description"], twin["dhcp_start"]), (typed["id"], "hand made", None))
        self.assertEqual({site for site, _ in hosts}, {"site-a"})

    def test_a_scope_given_another_site_moves(self):
        self.api("POST", "/api/sites", {"name": "site-b"})
        self.collect()
        self.sync()
        networks, hosts = self.placed()
        self.config["servers"][0]["site"] = "site-b"
        self.sync("-Prune")
        moved, there = self.placed()
        self.assertEqual(set(moved), {("site-b", "10.20.0.0/24")})
        self.assertEqual(moved["site-b", "10.20.0.0/24"]["id"], networks["site-a", "10.20.0.0/24"]["id"])
        self.assertEqual({h["id"] for h in there.values()}, {h["id"] for h in hosts.values()})

    def test_a_missing_server_keeps_its_site(self):
        self.branch()
        (self.snapshots / "dhcp-dhcp01.json").rename(self.dir / "later.json")
        self.sync()  # site-b only
        self.assertEqual({site for site, _ in self.placed()[0]}, {"site-b"})
        (self.dir / "later.json").rename(self.snapshots / "dhcp-dhcp01.json")
        (self.snapshots / "dhcp-dhcp02.json").unlink()
        # ours at site-b may be the scope of the server that is missing
        self.assertIn("can't tell if it moved", self.sync(expect=1))
        self.assertEqual({site for site, _ in self.placed()[0]}, {"site-b"})

    # ---- what -Prune must not delete ---------------------------------------

    def test_prune_keeps_a_host_with_ssh_options_or_a_port(self):
        self.reserve(("ssh01", 20), ("port01", 21), ("plain01", 22))
        self.sync()
        hosts = self.hosts()
        self.api("PUT", f"/api/hosts/{hosts['ssh01']['id']}", {"ssh_options": "Port 2222"})
        self.api("PUT", f"/api/interfaces/{hosts['port01']['interfaces'][0]['id']}", {"media": "RJ45", "speed": "1G"})
        self.reserve()
        self.sync("-Prune")
        self.assertEqual(set(self.hosts()), {"ssh01", "port01"})

    def limited_token(self, *without):
        """A token that reads and writes everything but these areas."""
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self._send(opener, "POST", "/api/login", self.account)
        areas = frozenset(token_limits.AREAS) - set(without)
        shown = frozenset(p for p in token_limits.PROPERTIES if p.split(".")[0] in areas)
        limits = token_limits.Limits(areas, shown, frozenset(), shown - token_limits.READ_ONLY, areas, areas)
        return self._send(opener, "POST", "/api/users/me/api-tokens", {
            "name": "limited", "scope": "read-write", "limits": limits.stored()})["token"]

    def test_prune_keeps_what_the_token_cannot_see(self):
        self.config.update(self.RULES)
        self.reserve(("cabled01", 20), ("sw-01", 21))
        self.sync()
        (card,) = self.hosts()["cabled01"]["interfaces"]
        typed = self.api("POST", "/api/hosts", {"hostname": "typed", "kind": "physical"})
        far = self.api("POST", "/api/interfaces", {"host_id": typed["id"], "name": "eth0"})
        self.api("POST", f"/api/interfaces/{card['id']}/link", {"peer_interface_id": far["id"]})
        self.reserve()
        # The cable is hidden from this token, not missing.
        self.assertIn("can't see all of it", self.sync("-Prune", token=self.limited_token("ports")))
        self.assertEqual((set(self.hosts()), set(self.appliances())), ({"cabled01", "typed"}, {"sw-01"}))
        # One that sees everything keeps the cabled host and deletes the rest.
        self.sync("-Prune", token=self.limited_token())
        self.assertEqual((set(self.hosts()), set(self.appliances())), ({"cabled01", "typed"}, set()))

    def test_quoted_boolean_is_refused(self):
        self.collect()
        self.config["prune"] = "false"
        self.sync(expect=2)

    def test_failed_query_writes_an_incomplete_snapshot(self):
        self.scope["fail"] = True
        self.collect(expect=1)
        data = json.loads((self.snapshots / "dhcp-dhcp01.json").read_text(encoding="utf-8"))
        self.assertEqual((data["complete"], data["scopes"]), (False, []))

    # ---- names -> appliances and roles -------------------------------------

    RULES = {
        "applianceByName": {"^rtr": "router", "^sw-": "switch", "^ap-": "access point"},
        "role_by_name": {"^printer": "printer", "^scan": "workstation"},
    }

    def reserve(self, *entries):
        """(name, last octet[, card]): the card, by default the octet, makes the MAC."""
        self.scope["reservations"] = [
            {"ip": f"10.20.0.{ip}", "mac": f"02-00-00-00-00-{(card or [ip])[0]:02d}", "name": name, "description": ""}
            for name, ip, *card in entries
        ]
        self.collect()

    def appliances(self):
        return {a["name"]: a for a in self.api("GET", "/api/appliances/overview")}

    def test_names_decide_appliance_or_host_and_role(self):
        self.config.update(self.RULES)
        self.reserve(("rtr01", 1), ("SW-01", 2), ("ap-hall", 3), ("printer01", 10), ("misc", 11), ("", 12))
        self.sync()
        apps = self.appliances()
        self.assertEqual({n: a["kind"] for n, a in apps.items()}, {"rtr01": "router", "SW-01": "switch", "ap-hall": "ap"})
        # the router holds the gateway address, which a host could not
        self.assertEqual((apps["rtr01"]["management_ip"], apps["rtr01"]["management_mac"]), ("10.20.0.1", "02:00:00:00:00:01"))
        self.assertEqual(
            {n: h["role"] for n, h in self.hosts().items()},
            {"printer01": "printer", "misc": "other", "dhcp-10-20-0-12": "other"},
        )
        self.assertIn("created=0 updated=0 deleted=0", self.sync("-Prune"))

    def test_output_names_type_and_role_dry_and_real(self):
        self.config.update(self.RULES)
        self.reserve(("rtr01", 1), ("printer01", 10))
        expected = ("appliance rtr01, type router (reserved 10.20.0.1)", "host printer01, role printer (reserved 10.20.0.10)")
        for output in (self.sync("-DryRun"), self.sync()):
            for line in expected:
                self.assertIn("create " + line, output)
            self.assertIn("name rules read: 3 for appliances, 2 for host roles", output)
            self.assertIn("created=3 ", output)

    def test_rules_added_later(self):
        self.reserve(("sw-01", 2), ("sw-02", 4), ("printer01", 10))
        self.sync()
        label = self.api("POST", "/api/labels", {"name": "keep-me"})
        self.api("PUT", f"/api/hosts/{self.hosts()['sw-02']['id']}", {"label_ids": [label["id"]]})
        self.config.update(self.RULES)
        self.assertIn("only -Prune deletes it", self.sync())
        self.assertEqual((self.appliances(), set(self.hosts())), ({}, {"sw-01", "sw-02", "printer01"}))
        self.sync("-Prune")
        self.assertEqual(list(self.appliances()), ["sw-01"])
        hosts = self.hosts()
        self.assertEqual(set(hosts), {"sw-02", "printer01"})
        self.assertEqual(hosts["printer01"]["role"], "printer")

    def test_a_role_a_person_chose_stays(self):
        self.config.update(self.RULES)
        self.reserve(("printer01", 10))
        self.sync()
        host = self.hosts()["printer01"]
        self.api("PUT", f"/api/hosts/{host['id']}", {"role": "server"})
        self.sync()
        self.assertEqual(self.hosts()["printer01"]["role"], "server")
        self.reserve()
        self.sync("-Prune")
        self.assertIn("printer01", self.hosts())

    def test_appliances_swap_replace_and_prune(self):
        self.config.update(self.RULES)
        self.reserve(("sw-01", 2), ("sw-02", 4))
        self.sync()
        before = self.appliances()
        self.reserve(("sw-01", 4, 2), ("sw-02", 2, 4))
        self.sync()
        after = self.appliances()
        self.assertEqual((after["sw-01"]["management_ip"], after["sw-02"]["management_ip"]), ("10.20.0.4", "10.20.0.2"))
        self.assertEqual(after["sw-01"]["id"], before["sw-01"]["id"])
        self.api("PUT", f"/api/appliances/{after['sw-02']['id']}", {"model": "24 x 1G"})
        self.reserve()
        self.sync("-Prune")
        self.assertEqual(list(self.appliances()), ["sw-02"])

    def test_address_of_a_dropped_appliance_is_reused(self):
        self.config.update(self.RULES)
        self.reserve(("sw-01", 2))
        self.sync()
        self.reserve(("misc", 2, 9))
        self.sync("-Prune")
        self.assertEqual(self.address(self.hosts()["misc"])[0], "10.20.0.2")
        self.assertEqual(self.appliances(), {})

    def test_a_typed_appliance_is_left_alone(self):
        self.api("POST", "/api/appliances", {"kind": "switch", "name": "sw-01", "site_id": self.site["id"]})
        self.config.update(self.RULES)
        self.reserve(("sw-01", 2))
        self.sync("-Prune")
        self.assertEqual(self.appliances()["sw-01"]["management_ip"], None)
        self.assertEqual((list(self.appliances()), self.hosts()), (["sw-01"], {}))

    def test_a_leased_appliance_has_no_address(self):
        self.config.update(self.RULES, includeLeases=True)
        self.scope["leases"] = [{"ip": "10.20.0.51", "mac": "02-00-00-00-00-51", "name": "ap-roof", "state": "Active"}]
        self.scope["reservations"] = []
        self.collect(leases=True)
        self.sync()
        ap = self.appliances()["ap-roof"]
        self.assertEqual((ap["management_ip"], ap["management_mac"]), (None, "02:00:00:00:00:51"))
        self.assertIn("created=0 updated=0 deleted=0", self.sync("-Prune"))

    def test_bad_rules_are_refused(self):
        self.collect()
        self.config["roleByName"] = {"x": "router"}
        self.sync(expect=2)
        self.config["roleByName"] = {"(": "server"}
        self.sync(expect=2)

    def test_bad_token_and_bad_config(self):
        self.collect()
        output = self.sync(expect=1, token="ipmz_wrong")
        self.assertIn("HTTP 401", output)
        self.assertNotIn("ipmz_wrong", output)
        self.config["servers"] = []
        self.sync(expect=2)


if __name__ == "__main__":
    unittest.main()
