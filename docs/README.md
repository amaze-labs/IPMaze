# IPMaze documentation

New here? The [project README](../README.md) shows what IPMaze looks like and
gets it running in two commands. These guides cover the rest.

## Guides

| Guide | For | Covers |
| --- | --- | --- |
| [Installation](installation.md) | whoever runs it | Docker Compose, the first account, reverse proxy, hardening, PostgreSQL, upgrades, backup and restore |
| [Configuration](configuration.md) | whoever runs it | Every environment variable, grouped, with its default |
| [Authentication & access](authentication.md) | admins | Local accounts, two-factor, passkeys, password recovery, single sign-on, API tokens, shared workspaces and roles, encrypted Wi-Fi passwords |
| [API & automation](api.md) | scripts and integrations | The API reference, tokens, export / import, Ansible inventory and `ssh_config`, a site's public IP, network scans, Prometheus metrics |
| [Development](development.md) | contributors | Running from source, tests, migrations, project layout, releases |

The integrations each have their own guide:
[Speedtest agent](../integrations/speedtest/README.md) ·
[Position agent](../integrations/position/README.md) ·
[Network scanner](../integrations/scanner/README.md) ·
[MazeDNS](../integrations/mazedns/README.md) ·
[Ansible inventory plugin](../integrations/ansible/README.md) ·
[Windows DHCP sync](../integrations/windows-dhcp/README.md).

## Common tasks

- [Put IPMaze behind a reverse proxy with HTTPS](installation.md#behind-a-reverse-proxy)
- [Close registration after creating the first account](installation.md#the-first-account)
- [Back up and restore](installation.md#backup-and-restore)
- [Upgrade to a new release](installation.md#upgrading)
- [Sign in with Authentik, Keycloak or Google](authentication.md#single-sign-on-oidc)
- [Share a workspace with other people](authentication.md#shared-workspaces)
- [Get an API token for a script](authentication.md#api-tokens)
- [Encrypt the Wi-Fi passwords so the server can't read them](authentication.md#encrypted-wi-fi-passwords)
- [Record a cloud site: its virtual network, gateways and subnets](api.md#cloud-sites)
- [Record several VLANs on one cable](api.md#vlans-and-bridges-on-one-cable)
- [Find what is on a network and not recorded](../integrations/scanner/README.md), or [send IPMaze a scan of your own](api.md#network-scans)
- [Generate an Ansible inventory or an `ssh_config` from a label](api.md#ansible-inventory-and-ssh_config)
- [Try IPMaze with demo data](#also-in-this-folder)

## Also in this folder

- [`demo-workspace.json`](demo-workspace.json) — an invented workspace (six
  sites, two of them in a cloud, switches with their cabling, hosts, VMs, VIPs,
  clusters, Wi-Fi, bonds, mesh VPNs) with an example of everything IPMaze records. Import it
  from *Manage workspace → Backup* into an **empty** workspace:
  import replaces what is there.
- [`demo-workspace-small.json`](demo-workspace-small.json) — one site of that
  workspace, without the documentation pages, small enough for the free plan
  of <https://app.ipmaze.net>, where the full one does not fit. Import it the
  same way.
- [`images/`](images) — the screenshots of the README, taken from that
  workspace.
- [`superpowers/`](superpowers) — design notes and implementation plans
  written while building some features. Background for contributors, not
  user documentation.
