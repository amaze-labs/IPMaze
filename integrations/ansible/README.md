# Ansible inventory plugin for IPMaze

Reads the inventory from IPMaze each time Ansible runs, so there is no file to
download again when something changes. It lists the hosts that carry one label,
with their `ansible_host` and the groups `site_*`, `cluster_*`, `label_*`,
`role_*`, `physical` and `virtual`: the same inventory as
[the one you can download](../../docs/api.md#ansible-inventory-and-ssh_config),
which says which hosts are listed and how they are named.

## Set it up

1. Copy [`ipmaze.py`](ipmaze.py) into a folder `inventory_plugins` next to your
   `ansible.cfg`, and name that folder there:

   ```ini
   [defaults]
   inventory_plugins = ./inventory_plugins
   ```

2. Create an API token in IPMaze. A read-only one is enough.

3. Write the inventory file. Its name must end in `ipmaze.yml` or `ipmaze.yaml`:

   ```yaml
   # ipmaze.yml
   plugin: ipmaze
   api_endpoint: https://ipmaze.example.com
   label: ansible
   ```

4. Try it:

   ```bash
   export IPMAZE_TOKEN=ipmz_...
   ansible-inventory -i ipmaze.yml --graph
   ```

If your `ansible.cfg` sets `enable_plugins` under `[inventory]`, add `ipmaze`
to that list.

## Options

Bold ones are required.

| Option           | Description |
|------------------|-------------|
| **plugin**       | Always `ipmaze` |
| **api_endpoint** | Address of IPMaze, for example `https://ipmaze.example.com`, without `/api` (or `IPMAZE_URL` in the environment). Use `https`, see below |
| **label**        | The label whose hosts are listed, by its exact name |
| **token**        | API token (or `IPMAZE_TOKEN` in the environment) |
| headers          | Extra HTTP headers, see below |
| validate_certs   | Validate the server's TLS certificate (default `true`) |
| ca_path          | Path of a CA certificate bundle |
| cert             | Path of a client certificate |
| key              | Path of the client certificate's key |
| follow_redirects | `none` (default), `safe`, `all` or `urllib2`. A redirect that is followed gets the token and the extra headers, on another host too |

## Use https

The API token goes with every request. With an `http://` address it travels
unencrypted, and so do the extra `headers`: whoever is on the way can read them
and use them. The plugin still works, for a test or a trusted network, but
prints a warning at every run. If your certificate comes from a CA of your own,
set `ca_path` rather than going back to `http` or turning `validate_certs` off.

## Behind an access gateway

If a gateway in front of IPMaze asks for headers of its own, add them. Like
`token`, they can come from the environment or another lookup:

```yaml
headers:
  X-Gateway-Client-Id: example-id
  X-Gateway-Client-Secret: "{{ lookup('env', 'GATEWAY_SECRET') }}"
```

## Tests

```bash
uv run python -m unittest discover -s tests
```

## License

GNU General Public License v3.0 or later.
