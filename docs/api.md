# API and automation

Everything the web app does goes through a REST API, so everything can be
scripted.

- [API reference](#api-reference)
- [Authenticating a script](#authenticating-a-script)
- [Workspaces in the API](#workspaces-in-the-api)
- [Examples](#examples)
- [Export and import](#export-and-import)
- [Ansible inventory and ssh_config](#ansible-inventory-and-ssh_config)
- [Public IP of a site](#public-ip-of-a-site)

## API reference

The reference is generated from the code, so it is always the running
version's:

- **`/docs`** — interactive (Swagger UI). If you are signed in to IPMaze in
  the same browser, requests run as you straight away; otherwise click
  *Authorize* and paste an API token.
- **`/redoc`** — the same, as a single readable page.
- **`/openapi.json`** — the OpenAPI 3 schema, to import into Bruno, Insomnia,
  Postman, Hoppscotch or a client generator.

All three are removed by `DOCS_ENABLED=false`.

Conventions: JSON in and out; a create answers `201`; a validation error is
`422` with the field at fault, a conflict (an address already in use, a cable
already plugged) `409`.

## Authenticating a script

Use an API token in the `Authorization` header — see
[API tokens](authentication.md#api-tokens) for the two kinds and where to
create them. A script that only reads is best given a personal token with
the `read` scope:

```bash
export IPMAZE_URL=https://ipmaze.example.com
export IPMAZE_TOKEN=ipmz_…

curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" "$IPMAZE_URL/api/sites"
```

Only API tokens are accepted in that header. The web app's session lives in
a cookie and can't be used as a bearer token.

## Workspaces in the API

A personal token works on your personal workspace. To work in a
[shared workspace](authentication.md#shared-workspaces) you belong to, add
its id (shown in the address bar of its settings page) as a header:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" \
  -H "X-Tenant-ID: 6f1c…" "$IPMAZE_URL/api/hosts"
```

A service token (`ipmzt_…`) belongs to one workspace and always works in it:
no header needed.

## Examples

Next free address of a network (outside its DHCP pool):

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" \
  "$IPMAZE_URL/api/networks/$NETWORK_ID/next-ip"
# {"ip":"10.10.10.2"}
```

Every address of a network, with who holds it:
`GET /api/networks/{id}/addresses`. Usage of every network:
`GET /api/networks/usage`. Every host with its interfaces, site and cluster
in one call: `GET /api/hosts/overview`.

## Export and import

`GET /api/export` returns the whole current workspace as one JSON document,
the same file *Settings → Data → Backup & restore* downloads.
`POST /api/import` loads such a document back:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" "$IPMAZE_URL/api/export" -o ipmaze.json

curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  --data-binary @ipmaze.json "$IPMAZE_URL/api/import"
```

- The file carries no internal ids — records refer to each other by local
  references (`s_0`, `n_3`, …) — so it can go to another account or another
  instance. Any `id` or owner field in it is ignored.
- Import **replaces** the workspace, in one transaction: either the whole file
  is loaded or nothing changes. `?replace=false` refuses to run on a
  workspace that already has data.
- In a shared workspace, export and import are for admins.
- [`docs/demo-workspace.json`](demo-workspace.json) is an example: three
  sites with networks, hosts, VMs, switches, cabling, VIPs and clusters, all
  invented.

## Ansible inventory and ssh_config

IPMaze writes an Ansible inventory or an `ssh_config` with the hosts that
carry a label. Download them from the label's page, or fetch them in a cron
job:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -G \
  --data-urlencode label=ssh "$IPMAZE_URL/api/inventory/ssh-config" \
  -o ~/.ssh/ipmaze.conf.new && mv ~/.ssh/ipmaze.conf.new ~/.ssh/ipmaze.conf
# then in ~/.ssh/config: `Include ipmaze.conf` first, your own `Host *` after

curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -G \
  --data-urlencode label=ansible "$IPMAZE_URL/api/inventory/ansible" -o inventory.yml
```

- A host is listed by its first static address (overlay networks skipped);
  hosts without one are left out.
- Names are the hostnames made DNS-safe. A host whose name can't be used, or
  two hosts with the same name, are listed in a `#` comment instead.
- The Ansible inventory sets `ansible_host` and groups the hosts by
  `site_*`, `cluster_*`, `label_*` (their other labels), `role_*`, and
  `physical` / `virtual`.
- An unknown label is a `404`, so `curl -f` never overwrites a working file
  with an empty one.

## Public IP of a site

A site can show its current public address. The
[speedtest agent](../integrations/speedtest/README.md) reports it along with
the bandwidth. To update only the address, call
`PUT /api/sites/{site_id}/public-ip` with `{"public_ip": "…"}`, for example
every few minutes from cron:

```bash
curl -fsS -X PUT -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"public_ip\":\"$(curl -fsS https://api.ipify.org)\"}" \
  "$IPMAZE_URL/api/sites/$SITE_ID/public-ip"
```

A Kubernetes CronJob doing the same is in
[`deploy/k8s/cronjob-public-ip.yaml`](../deploy/k8s/cronjob-public-ip.yaml).
