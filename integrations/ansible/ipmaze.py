# plugins/inventory/ipmaze.py
# Copyright: (c) 2026
# GNU General Public License v3.0+ (see COPYING or https://www.gnu.org/licenses/gpl-3.0.txt)

import json
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode

from ansible.errors import AnsibleError
from ansible.module_utils.common.text.converters import to_native, to_text
from ansible.module_utils.common.yaml import yaml_load
from ansible.module_utils.urls import open_url
from ansible.plugins.inventory import BaseInventoryPlugin

DOCUMENTATION = r"""
name: ipmaze
author: IPMaze inventory plugin contributors
short_description: Inventory from IPMaze
description:
  - Fetches an Ansible inventory from IPMaze.
options:
  plugin:
    description: Name of this plugin.
    required: true
    choices: ["ipmaze"]
  api_endpoint:
    description:
      - IPMaze instance URL, for example https://ipmaze.example.com.
      - The plugin appends /api/inventory/ansible.
    required: true
    type: str
    env:
      - name: IPMAZE_URL
  label:
    description:
      - The single IPMaze label used to select hosts.
    required: true
    type: str
  token:
    description: IPMaze bearer token.
    required: true
    type: str
    env:
      - name: IPMAZE_TOKEN
  validate_certs:
    description: Validate the server TLS certificate.
    type: bool
    default: true
  cert:
    description: Client certificate path.
    type: str
  key:
    description: Client certificate key path.
    type: str
  ca_path:
    description: CA certificate bundle path.
    type: str
  follow_redirects:
    description: Redirect handling policy for the HTTP request.
    type: str
    default: urllib2
    choices: [urllib2, all, yes, safe, none]
"""

EXAMPLES = r"""
# ipmaze.yml
plugin: ipmaze
api_endpoint: https://ipmaze.example.com
label: ansible
token: "{{ lookup('env', 'IPMAZE_TOKEN') }}"
validate_certs: true
"""


class InventoryModule(BaseInventoryPlugin):
    NAME = "ipmaze"

    def verify_file(self, path):
        return super().verify_file(path) and path.endswith(
            ("ipmaze.yml", "ipmaze.yaml")
        )

    def parse(self, inventory, loader, path, cache=True):
        super().parse(inventory, loader, path, cache)

        self._read_config_data(path)

        base_url = self.get_option("api_endpoint").rstrip("/")
        label = self.get_option("label")
        token = self.templar.template(self.get_option("token"))

        url = "{}/api/inventory/ansible?{}".format(
            base_url, urlencode({"label": label})
        )

        try:
            response = open_url(
                url,
                method="GET",
                headers={"Authorization": f"Bearer {token}"},
                validate_certs=self.get_option("validate_certs"),
                client_cert=self.get_option("cert"),
                client_key=self.get_option("key"),
                ca_path=self.get_option("ca_path"),
                follow_redirects=self.get_option("follow_redirects"),
            )
            raw_data = to_text(response.read(), errors="surrogate_or_strict")
            yaml_data = yaml_load(raw_data)
            data = json.loads(json.dumps(yaml_data))

            print(data)
        except (HTTPError, URLError, ValueError, UnicodeError) as exc:
            raise AnsibleError(f"Unable to fetch IPMaze inventory: {to_native(exc)}")

        if not isinstance(data, dict):
            raise AnsibleError("IPMaze inventory response must be a JSON object")

        # Load the API response directly; do not transform its groups or hostvars.
        self._populate(data)

    def _populate(self, data):
        for key, value in data.items():
            if key == "_meta":
                hostvars = value.get("hostvars", {})
                for hostname, variables in hostvars.items():
                    self.inventory.add_host(hostname)
                    for var, var_value in variables.items():
                        self.inventory.set_variable(hostname, var, var_value)
                continue

            if not isinstance(value, dict):
                continue

            group = self.inventory.add_group(key)

            for hostname in value.get("hosts", []):
                self.inventory.add_host(hostname, group=group)

            for child in value.get("children", []):
                self.inventory.add_group(child)
                self.inventory.add_child(group, child)

            for var, var_value in value.get("vars", {}).items():
                self.inventory.set_variable(group, var, var_value)
