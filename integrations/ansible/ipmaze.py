# plugins/inventory/ipmaze.py
# Copyright: (c) 2026
# GNU General Public License v3.0+ (see COPYING or https://www.gnu.org/licenses/gpl-3.0.txt)

import json
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import urlencode

import yaml
from ansible.errors import AnsibleError
from ansible.module_utils.common.text.converters import to_native
from ansible.module_utils.urls import ConnectionError as AnsibleConnectionError
from ansible.module_utils.urls import open_url
from ansible.plugins.inventory import BaseInventoryPlugin
from ansible.utils.unsafe_proxy import wrap_var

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
    description: IPMaze API token. A read-only one is enough.
    required: true
    type: str
    env:
      - name: IPMAZE_TOKEN
  headers:
    description:
      - Extra HTTP headers, for an access gateway in front of IPMaze.
      - Authorization is always the token.
    type: dict
    default: {}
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
    description:
      - Redirect handling policy for the HTTP request.
      - A redirect that is followed gets the token and the extra headers, on another host too.
    type: str
    default: none
    choices: [none, safe, all, urllib2]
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
        headers = dict(self.templar.template(self.get_option("headers")))
        # Last, so that it wins over an extra header of the same name.
        headers["Authorization"] = "Bearer {}".format(
            self.templar.template(self.get_option("token"))
        )

        url = "{}/api/inventory/ansible?{}".format(
            base_url, urlencode({"label": label})
        )

        # `from None`: Ansible prints the whole chain, the same error twice.
        try:
            response = open_url(
                url,
                method="GET",
                headers=headers,
                validate_certs=self.get_option("validate_certs"),
                client_cert=self.get_option("cert"),
                client_key=self.get_option("key"),
                ca_path=self.get_option("ca_path"),
                follow_redirects=self.get_option("follow_redirects"),
            )
            body = response.read()
        except HTTPError as exc:
            raise AnsibleError(
                f"Unable to fetch IPMaze inventory: {self._reason(exc)}"
            ) from None
        except (OSError, HTTPException, AnsibleConnectionError, ValueError) as exc:
            raise AnsibleError(
                f"Unable to fetch IPMaze inventory: {to_native(exc)}"
            ) from None

        try:
            data = yaml.safe_load(body)
        except (yaml.YAMLError, UnicodeError):
            data = None
        if not isinstance(data, dict) or not isinstance(data.get("all"), dict):
            raise AnsibleError(
                f"The answer of {base_url} is not an Ansible inventory: check api_endpoint"
            )

        self._add_group("all", data["all"])

    @staticmethod
    def _reason(exc):
        """The API's own message ("Label 'x' not found"), else the HTTP status."""
        if 300 <= exc.code < 400:
            return (
                f"HTTP {exc.code}, a redirect that was not followed: check "
                "api_endpoint, or headers if an access gateway is in front of IPMaze"
            )
        try:
            detail = json.loads(exc.read())["detail"]
        except (OSError, HTTPException, ValueError, KeyError, TypeError):
            detail = exc.reason
        return f"HTTP {exc.code}: {to_native(detail)}"

    def _add_group(self, name, group):
        """One group of a YAML inventory: `hosts` with their variables, `vars`,
        and `children`, each a group again. An empty one is null.

        `wrap_var`: before 2.19 Ansible would run a value as a template."""
        self.inventory.add_group(name)
        for host, variables in (group.get("hosts") or {}).items():
            self.inventory.add_host(host, group=name)
            for key, value in (variables or {}).items():
                self.inventory.set_variable(host, key, wrap_var(value))
        for key, value in (group.get("vars") or {}).items():
            self.inventory.set_variable(name, key, wrap_var(value))
        for child, content in (group.get("children") or {}).items():
            self._add_group(child, content or {})
            self.inventory.add_child(name, child)
