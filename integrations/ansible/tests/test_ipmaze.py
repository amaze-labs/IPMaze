"""The plugin run by the real `ansible-inventory`, against a small HTTP server
that answers what `GET /api/inventory/ansible` answers."""

import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

PLUGIN_DIR = Path(__file__).resolve().parent.parent
TOKEN = "ipmz_test"

# The format of backend/tests/test_inventory.py (test_ansible_groups).
INVENTORY = """\
# Ansible inventory from IPMaze, label "my servers" · 2 hosts
all:
  hosts:
    "123":
      ansible_host: "10.20.0.32"
    "pve-01":
      ansible_host: "10.20.0.31"
  children:
    cluster_pve_lab:
      hosts:
        "pve-01":
    site_site_a:
      hosts:
        "123":
        "pve-01":
"""
TEMPLATE = """{{ 'exe' + 'cuted' }}"""
HOSTILE = {
    "template": {"hosts": {"web": {"ansible_host": TEMPLATE}}},
    "zone": {"hosts": {"web": {"ansible_host": "fe80::1%" + TEMPLATE}}},
    "ssh option": {"hosts": {"web": {"ansible_host": "-oProxyCommand=example"}}},
    "number": {"hosts": {"web": {"ansible_host": 1}}},
    "host name": {"hosts": {TEMPLATE: None}},
    "group name": {"hosts": {"web": None}, "children": {TEMPLATE: {"hosts": {"web": None}}}},
    "variables": {
        "hosts": {"web": {"ansible_host": "10.20.0.31", "ansible_connection": "local"}},
        "vars": {"ansible_ssh_common_args": "-o ProxyCommand=example"},
    },
}
EMPTY = '# Ansible inventory from IPMaze, label "empty" · 0 hosts\nall:\n  hosts: {}\n'


class Server(HTTPServer):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.requests = []
        self.url = f"http://127.0.0.1:{self.server_port}"
        self.redirect_to = None
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def close(self):
        self.shutdown()
        self.server_close()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        self.server.requests.append((url.path, dict(self.headers)))
        label = parse_qs(url.query).get("label", [""])[0]
        if self.server.redirect_to:
            self.answer(302, "", {"Location": self.server.redirect_to + self.path})
        elif self.headers.get("Authorization") != f"Bearer {TOKEN}":
            self.answer(401, json.dumps({"detail": "Invalid API token"}))
        elif label == "my servers":
            self.answer(200, INVENTORY)
        elif label == "empty":
            self.answer(200, EMPTY)
        elif label in HOSTILE:
            self.answer(200, json.dumps({"all": HOSTILE[label]}))
        elif label == "login page":
            self.answer(200, "<!DOCTYPE html>\n<html><body>Sign in: here</body></html>")
        elif label == "broken":
            self.answer(502, "<html>Bad gateway</html>")
        else:
            self.answer(404, json.dumps({"detail": f"Label '{label}' not found"}))

    def answer(self, status, body, headers=None):
        self.send_response(status)
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *args):
        pass


def plain(value):
    """`--list` wraps a value that came over the network, which Ansible never
    runs as a template, in `__ansible_unsafe`."""
    return value.get("__ansible_unsafe", value)


class PluginTest(unittest.TestCase):
    def setUp(self):
        self.server = Server()
        self.addCleanup(self.server.close)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def run_inventory(self, source, enabled="ipmaze", command=("ansible-inventory", "--list"), **env):
        return subprocess.run(
            [Path(sys.executable).with_name(command[0]), "-i", source, *command[1:]],
            capture_output=True,
            text=True,
            cwd=self.dir,
            env={
                "PATH": os.environ["PATH"],
                "HOME": str(self.dir),
                "LC_ALL": "C.UTF-8" if sys.platform != "darwin" else "en_US.UTF-8",
                "ANSIBLE_INVENTORY_PLUGINS": str(PLUGIN_DIR),
                "ANSIBLE_INVENTORY_ENABLED": enabled,
                "ANSIBLE_INVENTORY_ANY_UNPARSED_IS_FAILED": "true",
                # macOS only: the proxy lookup of a forked Python can crash.
                "no_proxy": "*",
                "IPMAZE_URL": self.server.url,
                "IPMAZE_TOKEN": TOKEN,
                **env,
            },
        )

    def config(self, label="my servers", **options):
        path = self.dir / "ipmaze.yml"
        # JSON is YAML.
        path.write_text(json.dumps({"plugin": "ipmaze", "label": label, **options}))
        return path

    def inventory(self, source, **kwargs):
        result = self.run_inventory(source, **kwargs)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout, object_hook=plain)

    def failure(self, source, **kwargs):
        result = self.run_inventory(source, **kwargs)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertNotIn(TOKEN, result.stdout + result.stderr)
        return " ".join(result.stderr.split())

    def test_same_inventory_as_the_downloaded_file(self):
        downloaded = self.dir / "inventory.yml"
        downloaded.write_text(INVENTORY)
        expected = self.inventory(downloaded, enabled="yaml")
        self.assertEqual(expected["_meta"]["hostvars"]["pve-01"], {"ansible_host": "10.20.0.31"})
        self.assertEqual(expected["cluster_pve_lab"], {"hosts": ["pve-01"]})
        self.assertEqual(self.inventory(self.config()), expected)

    def test_found_by_the_inventory_plugins_ansible_enables_by_default(self):
        self.assertIn("site_site_a", self.inventory(self.config(), enabled="host_list,script,auto,yaml,ini,toml"))

    def test_url_and_token_from_the_file(self):
        source = self.config(api_endpoint=self.server.url + "/", token="{{ lookup('env', 'MY_TOKEN') }}")
        self.inventory(source, IPMAZE_URL="", IPMAZE_TOKEN="", MY_TOKEN=TOKEN)
        self.assertEqual(self.server.requests[0][0], "/api/inventory/ansible")

    def test_a_label_no_host_carries_is_an_empty_inventory(self):
        self.assertEqual(self.inventory(self.config("empty"))["_meta"]["hostvars"], {})

    def test_errors_say_what_the_api_said(self):
        unknown = self.failure(self.config("nope"))
        self.assertIn("HTTP 404: Label 'nope' not found", unknown)
        self.assertNotIn("HTTP Error 404", unknown)
        self.assertIn("Invalid API token", self.failure(self.config(token="wrong")))
        self.assertIn("502", self.failure(self.config("broken")))

    def test_an_answer_that_is_not_an_inventory(self):
        self.assertIn("not an Ansible inventory", self.failure(self.config("login page")))

    def test_nobody_answers(self):
        self.assertIn("Unable to fetch", self.failure(self.config(api_endpoint="http://127.0.0.1:1")))

    def test_the_token_never_follows_a_redirect_by_default(self):
        other = Server()
        self.addCleanup(other.close)
        self.server.redirect_to = other.url
        self.assertIn("redirect", self.failure(self.config()))
        self.assertEqual(other.requests, [])
        self.inventory(self.config(follow_redirects="all"))
        self.assertEqual(len(other.requests), 1)

    def test_a_warning_when_the_token_travels_unencrypted(self):
        def warned(result):
            return "api_endpoint is http://" in " ".join(result.stderr.split())

        plain_http = self.run_inventory(self.config())
        self.assertEqual(plain_http.returncode, 0, plain_http.stderr)
        self.assertTrue(warned(plain_http), plain_http.stderr)
        self.assertNotIn(TOKEN, plain_http.stderr)
        upper_case = self.config(api_endpoint=self.server.url.replace("http", "HTTP"))
        self.assertTrue(warned(self.run_inventory(upper_case)))
        # Nobody speaks TLS there: the request fails, without the warning.
        https = self.config(api_endpoint=self.server.url.replace("http", "https"))
        self.assertFalse(warned(self.run_inventory(https)))

    def test_an_address_that_is_not_one_is_refused(self):
        for label in ("template", "zone", "ssh option", "number"):
            with self.subTest(label):
                self.assertIn("is not a valid address", self.failure(self.config(label)))

    def test_a_name_that_is_not_one_is_refused(self):
        for label in ("host name", "group name"):
            with self.subTest(label):
                self.assertIn("not a valid host or group name", self.failure(self.config(label)))

    def test_the_server_sets_no_other_variable(self):
        hostvars = self.inventory(self.config("variables"))["_meta"]["hostvars"]
        self.assertEqual(hostvars, {"web": {"ansible_host": "10.20.0.31"}})

    def test_a_secret_is_never_in_an_error(self):
        self.inventory(self.config(token=TOKEN + "\n"))
        # failure() checks that the token is not in the output.
        self.assertIn("check api_endpoint, token and headers", self.failure(self.config(token=f"{TOKEN}\nx")))
        self.failure(self.config(headers={"X-Gateway-Secret": f"{TOKEN}\n"}))

    def test_extra_headers(self):
        source = self.config(
            headers={"X-Gateway-Secret": "{{ lookup('env', 'GATEWAY_SECRET') }}", "authorization": "Basic eA=="}
        )
        self.inventory(source, GATEWAY_SECRET="example-secret")
        sent = {name.lower(): value for name, value in self.server.requests[0][1].items()}
        self.assertEqual(sent["x-gateway-secret"], "example-secret")
        self.assertEqual(sent["authorization"], f"Bearer {TOKEN}")


if __name__ == "__main__":
    unittest.main()
