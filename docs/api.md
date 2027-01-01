# API and automation

Everything the web app does goes through a REST API, so everything can be
scripted.

- [API reference](#api-reference)
- [Authenticating a script](#authenticating-a-script)
- [Workspaces in the API](#workspaces-in-the-api)
- [Examples](#examples)
- [Mesh VPNs](#mesh-vpns)
- [Export and import](#export-and-import)
- [Ansible inventory and ssh_config](#ansible-inventory-and-ssh_config)
- [Addresses of a router](#addresses-of-a-router)
- [A host with its first interface](#a-host-with-its-first-interface)
- [Port types and speeds](#port-types-and-speeds)
- [A router that runs as a VM](#a-router-that-runs-as-a-vm)
- [Duplicating an appliance](#duplicating-an-appliance)
- [Public addresses](#public-addresses)
- [Cloud sites](#cloud-sites)
- [Documentation pages](#documentation-pages)
- [Network scans](#network-scans)
- [Public IP of a site](#public-ip-of-a-site)
- [Prometheus metrics](#prometheus-metrics)

## API reference

The reference is generated from the code, so it is always the running
version's:

- **`/docs`** — interactive (Swagger UI). If you are signed in to IPMaze in
  the same browser, requests run as you straight away; otherwise click
  *Authorize* and paste an API token.
- **`/redoc`** — the same, as a single readable page.

  Both pages load Swagger UI / ReDoc from `cdn.jsdelivr.net`, each at one
  fixed version whose hash the page checks (Subresource Integrity): the
  browser fetches them from there, and refuses a file that isn't the expected
  one. `DOCS_ENABLED=false` removes them.
- **`/openapi.json`** — the OpenAPI 3 schema, to import into Bruno, Insomnia,
  Postman, Hoppscotch or a client generator. Each operation's
  `operationId` is a stable name (`read_hosts_overview`). Fields list what
  they accept (a closed set's values, an address's format, a number's
  bounds), each create has an example taken from the demo workspace, and its
  `201` links to the operations that take the id it returns.
- **`/llms.txt`** — a one-page primer in Markdown, following the
  [llms.txt](https://llmstxt.org) convention: how to authenticate, the reads
  worth starting from, how to write safely and the rules a write must
  respect. Point an AI agent at it first, with a `read` token unless it must
  write; it links the schema for the rest.

All four are removed by `DOCS_ENABLED=false`.

Conventions: JSON in and out; a create answers `201`; a validation error is
`422` with the field at fault, a conflict (an address already in use, a cable
already plugged) `409`.

### Errors

Every error IPMaze raises on purpose has a stable code next to the English
message:

```json
{
  "detail": "IP 10.20.0.5 is already used by nas-01 eth0",
  "code": "ip_in_use",
  "params": { "ip": "10.20.0.5", "owner": "nas-01 eth0" }
}
```

- `detail` is the English sentence, worded as it always was: log it or show
  it as is.
- `code` is what a script should branch on. Codes are snake_case, a closed
  set, and never renamed once released (a new situation gets a new code).
  The full list, with each code's English text, is
  [`frontend/src/i18n/locales/en/errors.json`](../frontend/src/i18n/locales/en/errors.json),
  generated from the registry in `backend/api_errors/`.
- `params` holds the values the sentence names, so a client can word it its
  own way (the web app does, in the user's language). An import error
  about one row (most `import_*` codes) names it as `label`, in English, and
  also in parts as `row`: `{kind, name, index}` — `kind` is a closed set
  (`site`, `network`, `host`, `interface`, …), `index` the row's 0-based
  position in its list of the document. The others have neither, only the
  values of their own sentence: those about the request or the whole document
  (`import_not_json`, `import_busy`, `import_upload_timeout`,
  `import_too_many_rows`, `import_too_many_values`,
  `import_schema_unsupported`), a `422` about the format, and a few that name
  a reference, an address or a bond instead (`import_ref_duplicate`,
  `import_duplicate_ip_*`, some `import_bond_*`).

A `422` from request validation keeps FastAPI's shape — `detail` is a list
of `{loc, msg, type, ctx}` — and an entry raised by IPMaze's own rules
carries its code as `type`, with the values in `ctx`. It lists the first 100
errors.

A list in a request (`label_ids`, `network_ids`, `dhcp_dns`, …) holds at most
10,000 items, some fewer: the `maxItems` of each is in `/openapi.json`. A longer
one is a `422` (`too_long`). In a list that takes 10,000, only the first wrong
item is named. The lists of an import have
[their own limits](#export-and-import).

An error repeats at most the start of a long value it was sent, ending in `…`.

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

A token that has [expired](authentication.md#when-a-token-expires) gets `401`
with the code `token_expired` on every call: trying again doesn't help, a
person has to create a new one.

### What a limited token gets

A [limited token](authentication.md#limited-tokens) uses the same endpoints,
and gets the same answers with something missing:

```json
{
  "id": "0b6f…",
  "hostname": "host-7c1e9a42",
  "description": null,
  "role": "server",
  "user_id": null,
  "_withheld": ["description", "user_id"]
}
```

- A hidden field is `null`, and its name is in `_withheld`, on the object it
  belongs to. An object with nothing hidden has no `_withheld`. A `null` that
  isn't listed there is a value nobody recorded.
- So a field the [reference](#api-reference) calls required can be `null` for
  these tokens.
- An alias is not listed: it is a name to use. It never changes for the same
  record, and it can't be searched for.
- Who created or changed a record is always hidden. `id`, `created_at` and
  `updated_at` never are.
- A list is not in its usual order when what it is sorted by is hidden.

| `403` code | Meaning |
|---|---|
| `limited_token_needs` | the endpoint, or a filter in the query, needs something the token doesn't read: `params.needs` names it (`hosts.hostname, sites.name`) |
| `limited_token_write` | the request changes something the token doesn't write: `params.needs` names all of it (`hosts.role`, `hosts:delete`). Nothing was changed |
| `limited_token_route` | no limited token can use this endpoint |

| `422` code | Meaning |
|---|---|
| `limited_token_empties` | the request would empty, drop or replace a value the token doesn't read. A list of addresses, ranges or networks is refused whatever it holds, as soon as something hidden is recorded there |
| `limited_token_own_alias` | the name sent is the record's own alias |

Any other error keeps its status and its `code`, but `params` is empty and
`detail` repeats the code: the usual sentence could name a hidden record.

The [inventories](#ansible-inventory-and-ssh_config) and the
[metrics](#prometheus-metrics) are text, with no place to say what is missing:
they need everything they print, or answer `limited_token_needs`. For the
inventories that means real host names, not aliases; a host whose address is
hidden, as a public one is without *Public addresses*, is left out. The hosts'
[SSH options](#ssh-options-of-a-host) are the exception: without them the `ssh_config` is
still written, and a comment at its top says that they are left out.
`GET /api/networks/{id}/next-ip` needs the network's gateway and DHCP range.

An [export](#export-and-import) made with a limited token is not a backup: its
`$schema` is `ipmaze-limited-export-v1`, and the import refuses it.

#### Writing with a limited token

- **Send only the fields you change.** Each field in the body must be one the
  token writes, even if its value stays the same. A field the API doesn't know
  is refused too.
- The answer to a write hides what the token doesn't read, like any other.
- Don't send a record back as you read it: a `null` that stands for a hidden
  value is refused, it would empty it. Leave the field out.
- A `PUT` that sets something whole, such as a line
  (`…/ports/{port_id}/uplink`), needs every field from a token that doesn't
  read them all: leaving one out would empty it.
- A write that changes something else as well needs that too: `ports.links`
  for the far end of a cable, `networks.gateway` to record an address as the
  gateway, both `interfaces.bond` and `ports.bond` for a bond.
- Creating a record needs `create` in its area, and every required field to be
  one the token writes.

The limits themselves are chosen in the web app, never with a token.
`GET /api/token-limits` lists every area and property they are made of.

## Workspaces in the API

A personal token works on your personal workspace. To work in a
[shared workspace](authentication.md#shared-workspaces) you belong to, add
its id (shown in the address bar of its settings page) as a header:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" \
  -H "X-Tenant-ID: 6f1c…" "$IPMAZE_URL/api/hosts"
```

A personal token [kept to some workspaces](authentication.md#where-a-token-works)
answers `403` (`token_workspace_not_allowed`) in any other, whether you belong
to it or not. For such a token:

- without the header, your personal workspace has to be in its list;
- `GET /api/tenants` lists only the tenants in its list;
- the three calls of a site's agents (below) go by the workspace the site is
  in;
- creating a tenant, and reading or declining your invitations, are refused:
  they are about workspaces that can't be in its list.

`GET /api/users/me` still says which workspace opens by default
(`default_tenant_id`), even when it isn't one the token works in.

A [personal workspace is optional](authentication.md#the-personal-workspace-is-optional).
Without one, a request that names no tenant answers `409`
(`personal_workspace_missing`): it never falls into a tenant you didn't name.
Only what a site's agents call works without the header, because it goes by the
site's own workspace: `POST /api/sites/{id}/agent/report`,
`POST /api/sites/{id}/agent/scan`, `PUT /api/sites/{id}/public-ip` and `GET /api/sites/{id}/speedtests`. An agent
keeps reporting after you convert your personal workspace into a tenant.

`GET /api/users/me` says whether you have one (`personal_workspace`). Two
routes change it, both from a browser session only and both answering `200`
with the account:

- `POST /api/personal` creates it, empty. If you have it already, nothing
  changes.
- `POST /api/personal/close` removes it, only when it is empty (`409`
  `personal_workspace_not_empty` otherwise).

A service token (`ipmzt_…`) belongs to one workspace and always works in it:
no header needed.

### Inviting people

Members join by invitation. `POST /api/tenants/{id}/members` no longer
exists; use `POST /api/tenants/{id}/invitations` instead.

Workspace admin. Listing is open to a personal token; create and cancel need a browser session (an API token, personal or service, gets `403`):

| Route | |
| --- | --- |
| `POST /api/tenants/{id}/invitations` | `{"identifier": "bob", "role": "viewer"}`, a username or an email, and optionally [`access_ends_at`](#an-access-that-ends) and [`sites`](#an-access-to-some-sites). Browser session only (`403` for an API token). Always `201` with the same shape whether the account exists or not; `409` if that person is already a member; `422` for an unknown role or a blank identifier; `429` past 10 a minute per admin. |
| `GET /api/tenants/{id}/invitations` | the pending ones |
| `DELETE /api/tenants/{id}/invitations/{invitation_id}` | cancel; browser session only (`403` for an API token) |

All three answer `403` to someone who isn't an admin of the workspace.

The invited person, signed in:

| Route | |
| --- | --- |
| `GET /api/invitations` | invitations waiting for you |
| `POST /api/invitations/{id}/accept` | join with the invitation's role. Browser session only (`403` for an API token, `read-write` included) |
| `POST /api/invitations/{id}/decline` | |

Accept and decline answer `404` when the invitation isn't yours, or is gone:
cancelled, expired, or already accepted or declined. Accepting, by link too, is
a `409` `invitation_access_ended` when the access it gives has already ended.

Emailed link (the token goes in the JSON body, not the URL; 10 a minute per
IP; an invalid or expired one is `400`):

| Route | |
| --- | --- |
| `POST /api/invitations/link/lookup` | `{"token": "…"}`, public: workspace, role, email, whether an account can be created |
| `POST /api/invitations/link/accept` | `{"token": "…"}`, signed in with a browser session (`403` for an API token); `403` if the invitation is for another account |
| `POST /api/invitations/link/decline` | `{"token": "…"}`, public |
| `POST /api/invitations/link/register` | `{"token", "username", "password", "full_name"}`, public, local mode only: creates the account, joins and signs it in |

### An access that ends

`access_ends_at` is the moment a viewer's or a manager's access ends, `null` =
never. It is in the members, the invitations and, for your own access, in
`GET /api/tenants`. An invitation's `expires_at` is another thing: until when it
can be accepted.

`PATCH /api/tenants/{id}/members/{user_id}` (workspace admin, browser session
only) takes `role`, `access_ends_at` and [`sites`](#an-access-to-some-sites), and
leaves alone what you don't send:

```json
{"access_ends_at": "2027-03-30T21:59:59Z"}
```

The time needs its offset and must be still to come (`422` `access_end_past`).
An admin can't have one (`422` `access_end_not_for_admin`), and a role change to
or from admin takes it away. From that moment the person is not a member: they
are in no list, and their calls with the workspace's `X-Tenant-ID`, tokens
included, answer `403` like those of anybody else.

### An access to some sites

A viewer, a manager or a service token can be
[kept to some sites](authentication.md#access-to-some-sites):

```json
{"sites": {"site_ids": ["6f1c…"], "wifi_passwords": false}}
```

`sites` is `null` for whoever sees everything. It is in the members, the
invitations and the service tokens, and for your own access in
`GET /api/tenants`. An admin sets it, in a browser session, when creating an
invitation or a service token and with their `PATCH`: left out it stays as it is,
`null` gives everything back. Who is invited reads the names, in `site_names`.
An empty `site_ids` in an answer is an access whose sites were all deleted: it
sees nothing.

| `422` code | Meaning |
|---|---|
| `site_access_empty` | `site_ids` is empty |
| `site_access_unknown` | one of them isn't a site of this workspace |
| `site_access_not_for_admin` | an admin sees every site |

A caller kept to some sites uses the same endpoints and gets only what is at
those sites; the rest is a `404`, as if it didn't exist. `GET /api/site-access`
says which sites they are and, in `read_only_ids`, which of the records the
caller sees it can't change. Its own sites are not among them: a manager edits
their record, but can't create a site or delete one (`403`
`outside_your_sites`). In the answers:

- A value that would name something hidden is `null`, or left out of its list,
  and the field is in `_withheld`, as for a
  [limited token](#what-a-limited-token-gets): the `peer` of a port that is
  cabled to something hidden, the far site of a VPN. So `null` in `_withheld`
  never means free or empty.
- `password` is always in `_withheld` without `wifi_passwords`, whether one is
  recorded or not.
- An error that could name something hidden is `details_withheld`, with the
  same status: `params.reason` is the code it would have had.

| Code | Meaning |
|---|---|
| `403` `site_access_route` | this endpoint isn't open to an access kept to some sites (export, import, documentation pages, audit log, …) |
| `403` `outside_your_sites` | the request changes something that isn't only at the caller's sites. Nothing was changed |
| `403` `wifi_passwords_hidden` | the request writes a Wi-Fi password, or asks how they are encrypted, without `wifi_passwords` |
| `409` `used_outside_your_sites` | deleting this would change something the caller can't see |
| `409` `leaves_your_sites` | after this change, what `params.name` names would be at none of the caller's sites |
| `422` `host_needs_your_site` | a new host has to be at one of the caller's sites: create it [with its first interface](#a-host-with-its-first-interface) |

### Owners

An owner is an admin with one more mark (`is_owner` in
`GET /api/tenants/{id}/members` and `GET /api/tenants`; `role` stays `admin`).
Only an owner names or removes owners, changes the role of one or removes one
from the workspace, deletes the workspace or converts it to personal (`403`
`owner_required` otherwise). At least one always stays (`409` `last_owner`).

| Route | |
| --- | --- |
| `PUT /api/tenants/{id}/owners/{user_id}` | makes a member an owner, whatever their role was. No body. |
| `DELETE /api/tenants/{id}/owners/{user_id}` | makes an owner an admin again. No body. |

Both answer `200` with the member, also when there was nothing to change, `404`
for somebody who isn't a member, and need a browser session (`403` for an API
token). `409` `owner_unavailable`: this person can't become an owner right now.
An invitation never makes one: invite an admin, then name them.

## Examples

Next free address of a network, outside its DHCP pool. One that answered the
network's [last scan](#network-scans) comes last, even if nothing is recorded
there. A [limited token](#what-a-limited-token-gets) gets this only if it reads
what the scans find; otherwise the answer leaves scans out of it, so try the
address before you use it:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" \
  "$IPMAZE_URL/api/networks/$NETWORK_ID/next-ip"
# {"ip":"10.10.10.2"}
```

Every address of a network, with who holds it:
`GET /api/networks/{id}/addresses`. Usage of every network:
`GET /api/networks/usage`. Every host with its interfaces, site and cluster
in one call: `GET /api/hosts/overview`.

A script that keeps rows in step with another system marks the ones it
creates with `external_source` (its own name) and `external_id` (their id over
there), and finds them again by the first. Hosts, networks, appliances and
VIPs have both:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" \
  "$IPMAZE_URL/api/vips?external_source=k8s-lb"
```

A row with no `external_source` was typed by a person: leave it alone.

## Mesh VPNs

A mesh VPN (WireGuard, NetBird, Tailscale, ZeroTier, …) is an overlay. Its
address range is a network of `kind` `mesh`: it belongs to no site and has no
gateway, DHCP range, VLAN or Wi-Fi, and a VIP, an appliance's
address or a reservation can't use it. The overlay owns it:

- `POST /api/overlays` with `{"name", "provider", "subnet"}` creates the
  overlay and its mesh network (`network_id` in the answer); a `PUT` with a
  new `subnet` moves the range, deleting the overlay deletes the network and
  the interfaces on it (the hosts stay).
- `POST /api/networks` never creates a mesh network, and `PUT` on one only
  changes its `description`.

A site joins a mesh through its routing peers (hosts of the site, each with
an interface on the mesh network, or its appliances, such as the router
running the VPN) and the entries it exposes to the mesh
(a name and a CIDR; a name with several CIDRs is one entry). One call sets
both:

```bash
curl -fsS -X PUT -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d '{"routers": [{"host_id": "'"$HOST_ID"'", "interface": {"name": "wt0", "ip": "100.64.0.11"}}],
       "entries": [{"name": "lan", "subnet": "10.20.0.0/24"},
                   {"name": "k3s api", "subnet": "10.20.0.25/32"}]}' \
  "$IPMAZE_URL/api/overlays/$OVERLAY_ID/sites/$SITE_ID"
```

| Call | What it does |
|---|---|
| `PUT /api/overlays/{overlay_id}/sites/{site_id}` | Sets the site's part, whole: `routers` (`host_id` plus `interface_id`, an interface it already has on the mesh, or `interface: {name, ip}`, one to create; or, for an appliance, `appliance_id` plus `ip`, its address on the mesh) and `entries` (`name`, `subnet`), routed by every listed router. A `422` for a host or an appliance not at the site, for entries with no router (`mesh_entries_need_router`), and for a new interface on a host that already has one on the mesh (`mesh_iface_exists`: send its `interface_id`). Answers the site's part |
| `DELETE /api/overlays/{overlay_id}/sites/{site_id}` | The site leaves the mesh: the site's routes go; a routing peer's member row goes too unless it routes at another site or its host belongs to another site; the interfaces on the mesh stay |
| `GET /api/overlays/{overlay_id}/sites` | Every site's part: `routers`, `entries`, `peer_site_ids`, `state` |

- `state` (of an entry, and the worst of them for the site) is `up`,
  `degraded`, `down`, or `null` when it is not tracked: none of its routers
  has a `last_seen`, which is what a mesh recorded by hand looks like (an
  integration fills it in).
- A mesh an integration keeps in sync (`external_source` set) answers `409`
  (`overlay_managed_by_integration`) to these writes.
- `GET /api/sites/overview` lists each site's meshes in `meshes`, the same
  shape plus the overlay's `name`, `provider`, `subnet`, `network_id` and
  `external_source`.

## Export and import

`GET /api/export` returns the whole current workspace as one JSON document,
the same file the *Backup* tab of *Manage workspace* (or *Manage tenant*) downloads.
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
- The answer counts what was loaded (`imported`) and lists `warnings`: things an
  earlier version let a workspace keep and that no longer hold together, such as
  a bridge on a node the VM has left. The link is dropped, an address outside
  its subnet is kept as it was, and the rest is loaded. The first 500 are
  listed, then how many more there were.
- In a shared workspace, export and import are for admins. One exception: when
  the accounts of all its owners are scheduled for deletion the workspace goes
  with them (`delete_after` in `GET /api/tenants`), and until then any member can
  export it, from the web app and not with a token.
- With a token, the document must keep the
  [encryption of the Wi-Fi passwords](authentication.md#encrypted-wi-fi-passwords) as it is in the
  workspace: one that switches it on or off, or carries another passphrase's, is
  a `403` (`workspace_admin_browser_only`). Import it from the web app.
- One import runs at a time on the server, and a user sends one document at a
  time: a second one is refused at once with `429` (`import_busy`) and a
  `Retry-After`, and isn't counted. A user may send 10 an hour (`rate_limited`
  above), the ones that are refused or never complete included. The document
  has two minutes to arrive (`408`).
- The document is UTF-8, sent with `Content-Type: application/json`: any other
  type, or none, is a `415` (`import_not_json`) before the upload starts. `curl`
  sends another one unless told.
- A document holds at most 50,000 rows, every list added up, the lists inside a
  row (links, DNS servers, a front panel's blocks, a network's ignored devices)
  included (`413`, `import_too_many_rows`, with `count` and `limit`), and at most
  55 keys, values and lists per allowed row, 2,750,000 in all (`413`,
  `import_too_many_values`): more than full rows take, and text doesn't count.
  Keys the import doesn't know do. The server's administrator can raise both:
  [`MAX_IMPORT_ROWS`](configuration.md).
- A reference (`_ref`, and whatever points at one) is at most 200 characters.
- A `422` never lists everything that is wrong. The format is checked first
  (types, missing keys), and that answer names the first wrong row of each list.
  Then the values and the references are, and those checks stop at the first
  error of the whole document: fix it and send the document again.
- Networks carry their `kind`. In a file written before mesh networks, an
  overlay's network becomes its mesh network on import when nothing else
  uses it (no VIP, management address, reservation, DHCP interface or Wi-Fi
  client, no second overlay), as the upgrade does; otherwise it stays a site
  network.
- An appliance carries its further addresses as `addresses`. A file without
  them imports as before; an older IPMaze that loads a newer file leaves them
  out.
- A virtual appliance carries `virtual`, the nodes it may run on
  (`parent_refs`, `parent_ref`) and, on its ports, `mac` and `bridge_refs`. An
  older IPMaze that loads such a file makes it a physical one.
- Public addresses are a list of their own, `public_addresses`. In a file
  written before it, a site's `public_subnet` and a line's `public_address`
  become records on import, as the upgrade does: `203.0.113.18/28` is the
  subnet and the IP in it. An older IPMaze that loads a newer file leaves the
  list out.
- [`docs/demo-workspace.json`](demo-workspace.json) is an example: five
  sites with networks, hosts, VMs, switches, cabling, Internet lines, public
  addresses, VIPs, clusters, Wi-Fi, bonds and mesh VPNs, all invented — every
  list of the format, and every case it records, appears in it at least once.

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

To have Ansible read it from IPMaze at every run instead, use the
[inventory plugin](../integrations/ansible/README.md).

- A host is listed by its first static or DHCP-reserved address (overlay
  networks skipped); hosts without one are left out.
- Names are the hostnames made DNS-safe. A host whose name can't be used, or
  two hosts with the same name, are listed in a `#` comment instead.
- The Ansible inventory sets `ansible_host` and groups the hosts by
  `site_*`, `cluster_*`, `label_*` (their other labels), `role_*`, and
  `physical` / `virtual`.
- An unknown label is a `404`, so `curl -f` never overwrites a working file
  with an empty one.

### SSH options of a host

A host can record how it is reached: the user, the port, the key, a jump host.
Write them in the host's form, or as `ssh_options` in the API, one per line.
They are added to the host's block of the `ssh_config` file; the Ansible
inventory doesn't have them.

| Option | Value |
|---|---|
| `User` | `pi`, `alice@corp.example` or `CORP\alice` |
| `Port` | 1 to 65535 |
| `IdentityFile` | where the key is on the computer that connects, from `~/` or `/`; up to 5 lines. Never the key itself |
| `IdentitiesOnly` | `yes` or `no` |
| `ProxyJump` | up to 5 `[user@]host[:port]`, separated by commas, no spaces |

```
User pi
Port 2222
IdentityFile ~/.ssh/id_ed25519
ProxyJump alice@bastion
```

- `GET /api/hosts/overview` gives the command they make in `ssh.command`, the
  one behind **SSH** on the host's page, and `ssh.url` when an `ssh://` link
  says as much. With no command, `ssh.unavailable` says why: `no_options`,
  `no_address` (no static or reserved address outside a mesh),
  `options_invalid`, or `user_only_in_file`: OpenSSH 10.6 refuses a
  `DOMAIN\name` user on the command line and takes it only from the file.
- Any other option is a `422`: some of them, like `ProxyCommand`, run a command
  on the computer of whoever uses the file.
- With `Include ipmaze.conf` first, a value from IPMaze wins over your own
  `Host *`. To override one, put your own `Host <name>` block before the
  `Include`. `IdentityFile` is the exception: `ssh` tries all of them.
- The user of a jump host is a plain name. If it needs a domain, record the
  jump host too and write it in its own `User`.
- Every member of a workspace reads the options, and a manager can change
  them: they can send a connection to another port or through a jump host, as
  they can already change the address. `ssh` still checks the host's key.

## Addresses of a router

A router has an address in every network it routes. Its management address is
`management_ip` and `management_network_id`; the others are `addresses`, with
the port each is on if you want to record it:

```bash
curl -fsS -X PUT -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"addresses\":[{\"network_id\":\"$NETWORK_ID\",\"ip\":\"10.20.0.1\",\"record_as_gateway\":true}]}" \
  "$IPMAZE_URL/api/appliances/$APPLIANCE_ID"
```

- The list replaces the one recorded; a save that leaves it out changes nothing.
  To add one, send the ones already there too.
- `record_as_gateway` also writes the address as the network's gateway. It works
  only on a network that has none: a gateway already recorded is a `409`, change
  it on the network. For the management address the same key is
  `management_record_as_gateway`, next to `management_ip`.
- Any appliance can have them, a switch that routes included. An unmanaged one
  has no address at all.

## A host with its first interface

`POST /api/hosts` takes an optional `interface`, saved together with the host:
both or neither. It has the fields of `POST /api/interfaces`, without `host_id`:

```bash
curl -fsS -X POST -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"hostname\":\"nas-01\",\"kind\":\"physical\",\"interface\":{\"network_id\":\"$NETWORK_ID\",\"ip\":\"10.20.0.15\"}}" \
  "$IPMAZE_URL/api/hosts"
```

The answer is the host. Its other interfaces are added with
`POST /api/interfaces`, as always. Whoever is
[kept to some sites](#an-access-to-some-sites) creates a host this way, unless
its cluster or its nodes already say it is at one of them.

## VLANs and bridges on one cable

A cable belongs to one interface, the physical one. What shares it sits on that
interface: a VLAN interface (`eth0.20` on `eth0`) or a bridge (`vmbr0` on
`eth0`), with an address of its own or without. In the app that is *Connect* →
*Virtual — on another interface*; in the API, `bridged_to_interface_id`:

```bash
curl -fsS -X PUT -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"bridged_to_interface_id\":\"$ETH0_ID\"}" \
  "$IPMAZE_URL/api/interfaces/$ETH0_20_ID"
```

- It is one link for both cases. `tagged` says the traffic carries a VLAN tag;
  which VLAN, the interface's network says.
- Both interfaces are on the same host, and they can't sit on each other in a
  loop. `null` removes the link and leaves both interfaces.

## Port types and speeds

An interface of a physical host has a port, like a switch has: `media` is its
type (`RJ45`, `SFP`, `SFP+`, `SFP28`, `QSFP`, `QSFP28`, `USB`) and `speed` what
it runs at. Both are optional, and nothing is filled in for you:

```bash
curl -fsS -X PUT -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d '{"media":"SFP28","speed":"25G"}' \
  "$IPMAZE_URL/api/interfaces/$INTERFACE_ID"
```

- The two have to go together: 25G on an `RJ45` port is a `422`, and so is
  `poe_needed` with a type other than `RJ45`. With no type recorded, both are
  accepted. The same rule holds for a switch port.
- A VM's interface, a bond itself (its members have them) and an interface on a
  Wi-Fi have neither.
- You can connect two ports of different types: a transceiver, an adapter or a
  breakout cable does it, so the API never refuses one. The app lists the ports
  that fit first, the others when you ask for them.
- `link_speed`, in `GET /api/hosts/overview` and `GET /api/appliances/overview`,
  is the speed to expect from a cable: the lower of its two ends, `null` while
  one of them is not recorded. It is worked out, never measured.

## The VLANs of a switch port

A port of an appliance records the VLANs it carries: `untagged_vlan` is one ID
(the PVID, or native VLAN), `tagged_vlans` is text with IDs and ranges:

```bash
curl -fsS -X PUT -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d '{"untagged_vlan":10,"tagged_vlans":"20,30,60-65"}' \
  "$IPMAZE_URL/api/appliances/$APPLIANCE_ID/ports/$PORT_ID"
```

- `null` means not recorded. A field you leave out keeps its value.
- `"1-4094"` is every VLAN, and the app shows it as "All VLANs".
- The text comes back in order, with neighbours joined: `20,21,22` is stored as
  `20-22`.
- The same VLAN can be in both fields. A VLAN needs no network with that ID, and
  the two ends of a cable are never compared.
- With `"whole_bond": true` the VLANs you send go to every port of the bond the
  port is in. Without it, only this port changes.

To change several ports in one request:

```bash
curl -fsS -X PUT -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"port_ids\":[\"$PORT_A\",\"$PORT_B\"],\"add_tagged\":\"50\"}" \
  "$IPMAZE_URL/api/appliances/$APPLIANCE_ID/ports-vlans"
```

`add_tagged` and `remove_tagged` leave the other tagged VLANs of each port alone,
`tagged_vlans` replaces them: send one of the three. `untagged_vlan` can go with
any of them. If one port can't be changed, none is.

## A router that runs as a VM

A firewall or a switch that is a VM is an appliance with `virtual` set, not a
host. It says which nodes it may run on, and which one it is on now if that is
known:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"name\":\"fw-lab\",\"kind\":\"router\",\"virtual\":true,\"site_id\":\"$SITE_ID\",\"parent_host_ids\":[\"$NODE_ID\"],\"parent_host_id\":\"$NODE_ID\"}" \
  "$IPMAZE_URL/api/appliances"
```

- Its ports are its virtual NICs. `POST /api/appliances/{appliance_id}/ports`
  takes a `label`, a `role`, a `mac` and `bridge_interface_ids`, the bridges of
  its nodes the NIC is on; `number` can be left out.
- It has no front panel, no cables, no bonds and no PoE: those calls are a
  `409`. Addresses, the gateway and the Internet line on a `wan` port work as on
  any router.
- An access point can't be virtual, and an appliance with a cable or a bond
  can't become it until they are removed.
- Two routers behind one virtual address (CARP, VRRP) are recorded on the VIP,
  next section. Record the Internet line they share once, on one of them.

## Routers behind a VIP

A VIP is held by a cluster (`cluster_id`) or by routers (`appliance_ids`),
never by both:

```bash
curl -fsS -X PUT -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"cluster_id\":null,\"appliance_ids\":[\"$ROUTER_A\",\"$ROUTER_B\"]}" \
  "$IPMAZE_URL/api/vips/$VIP_ID"
```

- `appliance_ids` replaces the set; omitted or null keeps it, `[]` empties it.
  Empty means "not recorded": nothing is read off the network's other routers.
- The upgrade that brought this, and the import of an older backup, record the
  routers of a VIP on its network's gateway when the network has one or two.
  With three or more they record none: choose them on the VIP.
- Each one is a router, a box or a virtual one, with an address on the VIP's
  network. While it is recorded there, an edit that would leave it without one
  is a `409 appliance_holds_vip`.
- Routers recorded on the same VIP name each other in `pair`
  (`GET /api/appliances/overview`), whether the VIP is the network's gateway or
  not. Which one is active is not recorded.

## Routers with an integrated access point

A router with its own Wi-Fi is one appliance, a router with `integrated_ap`:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"name\":\"gw-field\",\"kind\":\"router\",\"integrated_ap\":true,\"site_id\":\"$SITE_ID\",\"wifi_ids\":[\"$WIFI_ID\"]}" \
  "$IPMAZE_URL/api/appliances"
```

- It does what an access point does over the air: it broadcasts `wifi_ids`, an
  interface can join it by name (`wifi_ap_ids`), and an access point can be
  uplinked to it (`wireless_uplink_id`). In everything else it is a router: its
  ports, its addresses and its own uplink, which is never over the air.
- Only a router has one, and never a virtual one: `422`
  `integrated_ap_router_only`, `integrated_ap_virtual`.
- Left out on a `PUT` it stays as it is. Set to `false`, the Wi-Fis it
  broadcasts are removed with it; it is a `409` while an interface joins it by
  name (`ap_clients_pinned_wifi`) or an access point is uplinked to it
  (`integrated_ap_has_uplinks`).

## Duplicating an appliance

A second switch, router or access point like one you already have:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"name\":\"sw-office\",\"site_id\":\"$OTHER_SITE_ID\",\"copy_labels\":false}" \
  "$IPMAZE_URL/api/appliances/$APPLIANCE_ID/duplicate"
```

- Only `name` is required. Without `site_id` the new one is at the same site.
  Send `"copy_labels": false` when the port labels name what is plugged in.
- Copied: the kind, model, description and settings, the front panel, every port
  with its settings and VLANs, and the Wi-Fis it broadcasts.
- Not copied: addresses and MACs, cables, bonds, Internet lines, a wireless
  uplink, the nodes and bridges of a virtual one, `external_source` and
  `external_id`.
- What a provider runs at a [cloud site](#cloud-sites) can't be duplicated:
  `409 appliance_cloud_duplicate`.
- It is all or nothing. A [limited token](#writing-with-a-limited-token) needs to
  read and write everything that is copied, labels included, and to create
  appliances and ports. An access kept to [some sites](#an-access-to-some-sites)
  is refused (`403 outside_your_sites`) when the original broadcasts a Wi-Fi it
  doesn't see.

## What a cable passes through

A patch panel, a wall socket, a PoE injector, a surge protector, a modem or an
ONT is an **in-line device**: it sits in the middle of a cable or of an Internet
line, never at an end of one. This records a panel, then a cable through it:

```bash
panel=$(curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"site_id\":\"$SITE_ID\",\"kind\":\"patch_panel\",\"name\":\"pp-rack\",\"positions\":24}" \
  "$IPMAZE_URL/api/in-line-devices" | jq -r .id)
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"peer_interface_id\":\"$INTERFACE_ID\",\"path\":[{\"device_id\":\"$panel\",\"position\":7}]}" \
  "$IPMAZE_URL/api/appliances/$APPLIANCE_ID/ports/$PORT_ID/link"
```

- `path` is in order from the end in the URL outwards; on an Internet line,
  from the router or the host towards the provider. The other end reads the same
  path the other way round.
- To change it on a connected cable, `PUT` the whole `path` to `…/link/path`, on
  the port or on the interface; `[]` removes it. On a line it goes with `PUT …/uplink`,
  which keeps it when it is left out.
- `position` is required on a device with more than one, and each position takes
  one cable (`409 path_position_taken`).
- A modem and an ONT go only on a line, a PoE injector only on a cable. A
  cellular port has no path: it is its own modem.
- Disconnecting the cable or deleting the line frees the positions. Deleting the
  device leaves its cables connected.
- What an injector powers reads `poe_in` against the injector's `poe_standard`,
  not the far port's, and names it in `poe_injector`. With an injector and a port
  that both supply PoE, the nearest to the device is the one that counts.

`GET /api/in-line-devices/overview` lists every device with what goes through
each position. Only what passes on a connected cable or line is recorded: a
socket already patched to the switch, with nothing plugged in, reads as free.

## Public addresses

An address a provider gives a site, one IP or a whole subnet, is recorded once,
where it comes in: on one of the site's Internet lines (`uplink_id`) or on the
site itself (`site_id`). When a machine, a VIP, a port of an appliance or a
cloud gateway has it, the record names that too (`interface_id`, `vip_id`,
`port_id` or `appliance_id`):

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"address\":\"203.0.113.50\",\"site_id\":\"$SITE_ID\",\"interface_id\":\"$INTERFACE_ID\"}" \
  "$IPMAZE_URL/api/public-addresses"
```

`GET /api/public-addresses?site_id=…` lists a site's. An Internet line, an
interface, a VIP and a cloud gateway show their own as `public_addresses`: a save that sends the
list replaces it, one that leaves it out changes nothing. An address taken off a
line is deleted, one taken off a machine stays recorded at the site. The one
exception is a machine whose own IP is itself a recorded public address: it keeps
that record even when the list leaves it out.

`PUT /api/appliances/{appliance_id}/ports/{port_id}/uplink` with
`"make_wan": true` sets up a line in one call: the port becomes `wan`, and an
address the site already has on no line moves onto it. Deleting a line deletes
its public addresses; add `?keep_addresses=true` to leave them at the site.

## Cloud sites

What a provider runs at a site with `"cloud": true` is recorded as an appliance
of its own `kind`: `vnet` (a virtual network, with its `ranges` if you want them checked), `igw` and
`natgw` (Internet and NAT gateway), `vpngw` (VPN gateway) and `lb` (load
balancer). This records a virtual network with one subnet, then a NAT gateway in it with
its public address and the subnets that go out through it:

```bash
api() { curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" "$@"; }

vnet=$(api "$IPMAZE_URL/api/appliances" \
  -d "{\"kind\":\"vnet\",\"name\":\"vnet-main\",\"site_id\":\"$SITE_ID\",\"ranges\":[\"10.60.0.0/16\"],\"subnet_ids\":[\"$NETWORK_ID\"]}" | jq -r .id)
api "$IPMAZE_URL/api/appliances" -d "{\"kind\":\"natgw\",\"name\":\"nat-main\",\"site_id\":\"$SITE_ID\",
  \"cloud_network_id\":\"$vnet\",\"public_addresses\":[\"203.0.113.60\"],\"way_out_network_ids\":[\"$NETWORK_ID\"]}"
```

On the network itself the virtual network is `cloud_network_id`, by id, since two
virtual networks may use the same addresses. The way out is `way_out_id`, or `no_way_out: true`
when it has none; neither means it isn't recorded.

The same subnet can be recorded at two sites, or in two virtual networks of one
site. Twice in one virtual network, or twice at a site with no virtual network
named, is `409 subnet_exists`. A script that looks a network up by its subnet has
to look at `site_id` and `cloud_network_id` too, or keep the network's id.

A site also takes a `region` and a `zone`, as the provider calls them. They are
free text, and never change `latitude` and `longitude`.

## Documentation pages

The workspace's documentation is a set of Markdown pages, under *Documentation*
in the app and `/api/pages` in the API. A page has a `title` and a `body`.

A link to a record holds its id, so it follows a rename:

```markdown
Backups go to [nas-01](ipmaze:host/6f1c1e0e-5b0f-4c55-9f3a-0d0f3c1f7a11).
```

What comes after `ipmaze:` is `site`, `network`, `host`, `appliance`, `vip`,
`cluster`, `wifi` or `page`, then the record's id. The app shows the record's
current name; the text between the brackets is what is left once the record is
deleted.

A change sends the `revision` it was made on, so two people never overwrite
each other: when the page was saved in between, the answer is a `409`
`page_changed` and nothing is written.

```bash
page=$(curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" "$IPMAZE_URL/api/pages/$PAGE_ID")
jq '{revision, body: (.body + "\n- Checked today\n")}' <<<"$page" |
  curl -fsS -X PUT -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
    --data-binary @- "$IPMAZE_URL/api/pages/$PAGE_ID"
```

A page holds 100,000 characters, the pages of one workspace 2,000,000 together.
No earlier version is kept: a page overwritten or deleted comes back only from
an [export](#export-and-import), which carries the pages and their links.
Everybody in the workspace can read them and they are not encrypted, so they
are no place for passwords.

## Network scans

IPMaze takes what a scan of a network saw, compares it with what is recorded and
shows the differences on the network's page. Nothing is recorded by itself: a
person registers, corrects or ignores each one. The
[network scanner](../integrations/scanner/README.md) does this out of the box.
Anything else that knows who is on a network, such as a script that reads a
router's ARP table, can send the same report:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -H "Content-Type: application/json" \
  "$IPMAZE_URL/api/sites/$SITE_ID/agent/scan" -d '{
    "subnet": "10.20.0.0/24",
    "method": "arp",
    "interval_seconds": 3600,
    "excluded": ["10.20.0.200/29"],
    "answers": [
      {"ip": "10.20.0.10", "macs": [{"mac": "00:00:5E:00:53:10"}]},
      {"ip": "10.20.0.57", "name": "printer-02.lan",
       "macs": [{"mac": "00:00:5E:00:53:57", "vendor": "Example Devices, Inc."}]}
    ]
  }'
```

The answer is a `204`. One report is one whole network, and **takes the place of
its last scan**, whoever sent that: send it only when the scan was complete, and
from one place.

Only `subnet`, `method` and `answers` are required, and in each answer its `ip`
(with `arp`, its `macs` too). **One wrong row refuses the whole report** with a
`422`, and the last scan stays:

- `subnet` is a network of that site, from a `/20` to a `/30`. None is a `404`
  (`scan_network_not_found`), more than one a `409` (`scan_network_ambiguous`).
- `method` is `arp` when you know the MAC of each address, and then every answer
  has at least one, 8 at most: several are an IP conflict, unless they are all
  one recorded device's. It is `ping` when you only know that somebody answered:
  no `macs`, and optionally the `port` that did. A `port` with `arp` is refused.
- `answers` are the addresses where somebody is, each inside `subnet`, not in
  `excluded` and listed once: two MACs at one address go in the `macs` of one
  answer. An empty list is a valid scan: nobody answered.
- A `mac` is written with `:`, with `-` or with nothing between the digits, and
  every zero: `0000.5e00.5357` and `0:0:5e:0:53:57` are refused.
- `excluded` are the addresses you left out, or CIDRs, 100 at most, so that
  IPMaze doesn't count them as silent. A range (`10.20.0.200-10.20.0.207`) is
  refused.
- `macs` and `excluded`, when you have none, are left out or empty, never `null`.
- `interval_seconds` is how often you send one, from 60 to 31536000 (a year). It
  decides when IPMaze says that a newer scan was expected (after two intervals, a
  day at least), and when it stops showing this one (three intervals, 30 days at
  least).
- `name` and `vendor` are hints for the person who reads.
- A report over 2 MB is a `413` (`request_body_too_large`,
  [`MAX_BODY_BYTES`](configuration.md)). A full `/20` fits, unless the names and
  vendors are very long.

**The token** must be able to write: a personal one with the `read-write` scope,
or a service token with the `manager` role. Choose the **Scanner** purpose when
you make it: it can send scans, and neither read nor change anything else.

### Reading the differences

`GET /api/scans` has every network with a scan, `GET /api/networks/{id}/scan` one
of them (`404` `scan_not_found` when there is none, it is too old, or the network
was given another subnet since and nothing that answered is in it). The
comparison is made when you ask, so a corrected record is gone from it at once:

```json
{
  "subnet": "10.20.0.0/24", "method": "arp", "scanned_at": "2026-05-04T09:00:00Z",
  "answered": 41, "matched": 40, "silent": 6, "differences": 1,
  "findings": [
    {"kind": "not_recorded", "ip": "10.20.0.57", "pool": "outside",
     "macs": [{"mac": "00:00:5E:00:53:57", "vendor": "Example Devices, Inc."}],
     "name": "printer-02.lan"}
  ]
}
```

(Shortened: the [reference](#api-reference) has every field.)

| `kind` | Meaning |
|---|---|
| `not_recorded` | nobody has this address, and no recorded device has its MAC |
| `not_recorded_local_mac` | the same, with a MAC made up by software: often a phone or a virtual machine |
| `reserved_in_use` | the address is kept for later, or a public one that nobody has, and somebody answers there |
| `mac_missing` | the address is a recorded device's, with no MAC |
| `address_changed` | a recorded device answers at another address (`recorded` is where it should be) |
| `additional_address` | a recorded device answers at its address and at this one too |
| `address_not_recorded` | a recorded device answers, and none of its addresses are on this network; or several devices have that MAC |
| `different_device` | the address is recorded on one device, and another answers |
| `ip_conflict` | several devices answer at one address |
| `one_mac_many_addresses`, `every_address_answered`, `nothing_answered` | not a device: something to know about the whole scan. Not counted in `differences` |

A recorded address that stayed silent is only counted (`silent`): a device that is
off is not a device that is gone. With `ping`, an address of the DHCP pool that
nobody has is only counted too (`leases`): without a MAC, nothing tells a recorded
DHCP device from an unknown one.

Both reads need everything that the comparison uses. A
[limited token](#what-a-limited-token-gets) gets them only if it reads all of it,
which the *Monitoring* purpose does; `params.needs` of the `403` names what is
missing.

A caller kept to [some sites](#an-access-to-some-sites) gets the scans of its
networks, still compared with everything that is recorded: a device it can't see
is not in `devices` or `owner`, and the field is in the finding's `_withheld`,
with `recorded` and `fix` when they had something to say. Empty without that, the
device is recorded nowhere. A device it does see, known only by the MAC of an
interface at another site, counts as one it can't see.

### Ignoring a device

`POST /api/networks/{id}/scan-ignores` with a `mac`, or with an `ip` where the scan
sees no MAC, and a `note` if you like. The device is no longer listed on that
network, until `DELETE /api/networks/{id}/scan-ignores/{ignore_id}`. An
`ip_conflict` and a `different_device` are always listed.

For the phones and guests of a whole DHCP pool, set `scan_ignores_pool` to `true`
on the network (`PUT /api/networks/{id}`): the unknown devices in the pool are no
longer listed, only counted in `pool_hidden`.

`DELETE /api/networks/{id}/scan` forgets what the last scan saw, until the next
report. What you ignored stays. An [export](#export-and-import) carries what you
ignored, not the scans.

## Public IP of a site

A site can show its current public address, next to the
[ones recorded](#public-addresses), which it never changes. The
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

## Prometheus metrics

`GET /api/metrics` serves one workspace in the Prometheus text format, for
Prometheus, VictoriaMetrics or Grafana Alloy to scrape: how full each network
and DHCP pool is, hosts, appliances and VIPs per site, the state of each
subnet an overlay advertises, and each site's latest speedtest. The numbers
are the ones the Networks and Sites pages show. A mesh VPN's range is not a
site network and has no `ipmaze_network_*` series.

It is scoped like the rest of the API: a scrape sees the workspace its token
names, never the others. Give the scraper a read-only token:

- a shared workspace: a [service token](authentication.md#api-tokens) with
  the `viewer` role — it names its workspace, so no header is needed;
- your personal workspace, if you have one: a [personal token](authentication.md#api-tokens)
  with the `read` scope.

```yaml
scrape_configs:
  - job_name: ipmaze-site-a
    metrics_path: /api/metrics
    scheme: https
    authorization:
      credentials: ipmzt_…
    static_configs:
      - targets: ["ipmaze.example.com"]
```

One job per workspace. Every series carries `workspace` (the workspace's
name, `personal` for yours) and `workspace_id`, so several jobs can share one
Prometheus; sites, networks and overlays carry their id next to their name,
so a series survives a rename. A label with no value (a network without a
VLAN, a host without a site) is empty.

| Metric | Labels | |
| --- | --- | --- |
| `ipmaze_info` | `version` | Always 1. |
| `ipmaze_network_usable_addresses`, `_used_addresses`, `_free_addresses`, `_dhcp_pool_addresses`, `_dhcp_free_addresses` | `network_id`, `subnet`, `vlan`, `site`, `site_id` | `used` is static and DHCP-reserved addresses plus dynamic DHCP leases; `free` is what *Next free* can still hand out. |
| `ipmaze_network_full` | same | 1 when no static address and no lease is left. |
| `ipmaze_hosts` | `site`, `site_id`, `kind` | Physical or virtual. |
| `ipmaze_appliances`, `ipmaze_vips` | `site`, `site_id` | |
| `ipmaze_overlay_route_state` | `overlay`, `overlay_id`, `site`, `site_id`, `subnet`, `state` | One series per state: 1 for the current one (`up`, `degraded`, `down`), 0 for the others. |
| `ipmaze_overlay_route_redundant` | `overlay`, `overlay_id`, `site`, `site_id`, `subnet` | 1 when more than one router advertises the subnet. |
| `ipmaze_site_speedtest_download_mbps`, `_upload_mbps`, `_ping_ms`, `_timestamp_seconds` | `site`, `site_id` | Only for sites with a speedtest. |

An alert on a network running out of addresses:

```yaml
- alert: NetworkAlmostFull
  expr: ipmaze_network_free_addresses < 5 and ipmaze_network_dhcp_free_addresses < 5
  for: 15m
```

`METRICS_ENABLED=false` removes the endpoint
([configuration](configuration.md)).
