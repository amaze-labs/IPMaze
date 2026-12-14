# IPMaze ↔ Omada sync

Standalone sidecar that mirrors a single **TP-Link Omada** site into IPMaze:
LAN/VLAN networks, devices (gateway / switch / AP) and clients. It is
completely separate from IPMaze core — its own package, image and lifecycle,
exactly like the speedtest [`agent`](../speedtest). **One container per IPMaze
Site.**

Every row the sync creates in IPMaze is tagged with `external_source`
(default `omada`) and a stable `external_id`. The integration only ever
lists / updates / deletes rows carrying its own `external_source`, so
**manually-created IPMaze data is never touched** (see
[Manual rows are protected](#manual-rows-are-protected)).

Image: `ghcr.io/amaze-labs/ipmaze-omada:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow on every push to `main`;
`:dev` test builds come from the manual **Build omada test image** workflow.

## Quick start

```bash
cp .env.example omada.env       # then edit omada.env

# 1) Pre-flight: validate config + auth to both ends, write nothing.
docker run --rm --env-file omada.env \
  ghcr.io/amaze-labs/ipmaze-omada:latest --check

# 2) Preview the first sync without touching IPMaze.
docker run --rm --env-file omada.env -e DRY_RUN=true -e RUN_ONCE=true \
  ghcr.io/amaze-labs/ipmaze-omada:latest

# 3) Run the sync loop for real (full mirror every SYNC_INTERVAL_SECONDS).
docker run -d --name ipmaze-omada --env-file omada.env --restart unless-stopped \
  ghcr.io/amaze-labs/ipmaze-omada:latest
```

`--check` validates the config, authenticates to Omada (acquires an access
token and resolves the configured site), and probes IPMaze (`/health`,
`/api/version`, and a scoped network list to prove the token is accepted).
It exits `0` on success, `1` on a runtime/auth failure, `2` on a config error.

The default (no `--check`) runs a **full mirror** of the Omada site into the
IPMaze Site every `SYNC_INTERVAL_SECONDS`. Set `RUN_ONCE=true` for a single
cycle (cron / Kubernetes `CronJob`). Each cycle logs a per-type summary:

```
Sync applied — networks: +1 ~0 -0 (skipped 0) | appliances: +2 ~0 -0 ... | hosts: +1 ...
```

(`+` created · `~` updated · `-` deleted). A transient error (network blip,
Omada hiccup) is logged and retried next cycle — the loop never crashes; only
a fatal auth (401/403) or config error exits non-zero.

Local (no Docker):

```bash
cd integrations/omada
pip install -e .
set -a && source omada.env && set +a
python -m omada_sync --check     # or: python -m omada_sync
python -m unittest discover -s tests   # run the reconcile tests
```

## Omada Open API app registration

The sync uses the **official Omada Open API** (v5.x) with the
`client_credentials` grant — it does not use the controller's internal
`/api/v2` interface or a user login.

1. In the Omada Controller, go to **Settings → Platform Integration → Open
   API** (exact path varies by controller version).
2. Create an application:
   - Grant type: **Client Credentials**.
   - Scope / role: it must be allowed to **view** the target site (sites,
     devices, clients, networks). Read access is enough for the sync, which
     only reads from Omada.
3. Note the generated **Client ID**, **Client Secret**, and the controller's
   **Omadac ID** → `OMADA_CLIENT_ID`, `OMADA_CLIENT_SECRET`, `OMADAC_ID`.
4. `OMADA_BASE_URL` is your controller's base URL (include the port if
   non-standard, e.g. `https://omada.example.com:443`).
5. `OMADA_SITE` is the site's display name (or its raw `siteId`).

The Open API surface varies slightly across controller versions; if a future
reconcile run reports an unexpected endpoint, confirm the exact paths against
your controller's `/openapi` Swagger UI.

## IPMaze token & role requirements

`IPMAZE_TOKEN` must have **write access** to the workspace holding the target
Site:

- A per-user static token (`ipmz_…`, *Settings → API tokens*, scope
  **read-write** — a `read` token gets 403 on every write). Pair it with
  `IPMAZE_TENANT_ID` when the Site lives in a tenant workspace.
- A tenant service-account token (`ipmzt_…`, created by a tenant admin) with
  the **manager** role. A `viewer` token is read-only and writes return 403.
  Do **not** set `IPMAZE_TENANT_ID` with an `ipmzt_` token — it already names
  its tenant (the sync will refuse to start).

## Environment variables

| Variable               | Required | Default                  | Notes                                                                                          |
| ---------------------- | -------- | ------------------------ | ---------------------------------------------------------------------------------------------- |
| `IPMAZE_URL`           | yes      | —                        | Base URL of your IPMaze deployment, no trailing slash.                                          |
| `IPMAZE_SITE_ID`       | yes      | —                        | UUID of the IPMaze Site to mirror into. One instance per Site.                                  |
| `IPMAZE_TOKEN`         | yes      | —                        | Write-capable token: `ipmz_…` (user) or `ipmzt_…` (tenant, manager role).                       |
| `OMADA_BASE_URL`       | yes      | —                        | Omada controller / Open API base URL, no trailing slash.                                        |
| `OMADA_CLIENT_ID`      | yes      | —                        | Open API application Client ID.                                                                 |
| `OMADA_CLIENT_SECRET`  | yes      | —                        | Open API application Client Secret.                                                             |
| `OMADAC_ID`            | yes      | —                        | The controller's Omadac ID.                                                                     |
| `OMADA_SITE`           | yes      | —                        | Omada site display name (or raw siteId) to read.                                                |
| `IPMAZE_TENANT_ID`     | no       | (none)                   | `X-Tenant-ID` for `ipmz_` user tokens. Omit for `ipmzt_` tokens.                                |
| `SYNC_INTERVAL_SECONDS`| no       | `300`                    | Seconds between reconcile cycles. Minimum 60.                                                   |
| `SYNC_DELETE`          | no       | `true`                   | Remove owned IPMaze rows that disappeared from Omada. `false` = create/update only.            |
| `DRY_RUN`              | no       | `false`                  | Log planned changes without writing to IPMaze.                                                  |
| `EXTERNAL_SOURCE`      | no       | `omada`                  | Ownership tag written on every mirrored row (max 32 chars). Keep stable.                        |
| `OMADA_VERIFY_TLS`     | no       | `true`                   | Verify the controller's TLS cert. `false` only for trusted self-signed setups.                 |
| `RUN_ONCE`             | no       | `false`                  | Run one cycle and exit (cron-style) instead of looping.                                         |
| `LOG_LEVEL`            | no       | `INFO`                   | `DEBUG` / `INFO` / `WARN` / `ERROR`.                                                            |

## What it mirrors

Reconcile runs in dependency order: **networks → appliances (+ ports) →
hosts (+ interfaces) → links**. Every created/updated row is scoped to
`IPMAZE_SITE_ID` and tagged `external_source=EXTERNAL_SOURCE`.

| Omada object              | IPMaze resource        | Key fields mirrored                                                                                                  | `external_id`     |
| ------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------- |
| LAN / VLAN network        | **Network**            | `subnet` (from gateway IP + mask, or CIDR), `vlan`, `gateway`, `dhcp_start`/`dhcp_end`/`dhcp_dns` *where available*  | Omada network id  |
| Device — gateway          | **NetworkAppliance** `router` | `name`, `model`, `management_ip`/`management_mac`, `management_network_id` (matched to the synced network containing the mgmt IP) | device MAC |
| Device — switch           | **NetworkAppliance** `switch` | …as above, **plus** one **AppliancePort** per Omada port (number, label, PoE)                                | device MAC        |
| Device — AP               | **NetworkAppliance** `ap`     | …as above                                                                                                    | device MAC        |
| Client (wired + wireless) | **Host** `physical`    | `hostname` (name → hostname → MAC), one **Interface** `{ip, mac, name "omada", network_id}` matched to a network by subnet | client MAC |
| Client → switch port      | **ApplianceLink**      | cable from the switch port to the host interface — **best-effort, only if the controller exposes the topology**       | (n/a)             |

Notes & deliberate skips:

- A network with no parseable subnet, or a device of an unrecognized kind, is
  skipped (we never guess).
- A client without a usable IP **and** MAC is skipped; so is one whose IP
  falls in no synced network (its interface couldn't be placed).
- Children IPMaze doesn't tag are matched under their managed parent:
  **ports by number**, **interfaces by MAC**.
- Links are created **only** when Omada reports the client's switch + port.
  No topology → no link is fabricated. Re-linking an already-cabled endpoint
  is a no-op.
- Port `speed`/`media` are left unset — Omada's enums don't map cleanly onto
  IPMaze's, and a wrong value is worse than none.

## Delete behavior

With `SYNC_DELETE=true` (the default), a row this integration previously
created is **deleted** once its `external_id` is gone from Omada (e.g. a
client disconnected, a VLAN was removed). Deleting an appliance or host
cascades its ports / interfaces server-side. Set `SYNC_DELETE=false` to only
ever create and update — vanished rows are then left in place.

Delete only ever considers rows the sync owns (fetched with
`?external_source=EXTERNAL_SOURCE`); see below. Two more guards keep an
outage from emptying the inventory:

- When Omada lists **no networks** (or **no devices**) while the sync still
  owns some, that kind's delete pass is skipped for the cycle, with a
  warning: an empty answer is an outage, a lost API scope or a controller
  restore far more often than a site with nothing left. Delete them by hand
  if they are really gone.
- Deleting a network removes every interface, VIP and reservation on it,
  including the ones you made by hand. A mirrored network that still holds
  one of those (or a mesh member) is **kept**, with a warning naming why;
  move or delete that row, and the next cycle removes the network.

## Manual rows are protected

The sync **only** reads its own rows — every list call is filtered by
`?external_source=EXTERNAL_SOURCE`. Rows you created by hand (no
`external_source`, or a different one) are invisible to it and are therefore
**never updated or deleted**, even by the delete pass. The same holds for the
children of a manual parent: ports/interfaces are only reconciled under
appliances/hosts the sync manages.

Of its own rows, a container only considers those of its `IPMAZE_SITE_ID`:
networks and appliances by their site, a host by the networks its interfaces
are on. One container per site can therefore share the default
`EXTERNAL_SOURCE` in one workspace without touching each other's rows.

Corollary: don't reuse one `EXTERNAL_SOURCE` value across two different
integrations pointed at the same workspace, and don't change it after a first sync — doing
so orphans the previously-mirrored rows (they keep the old tag and the sync
stops recognizing them).

## Dry run

Set `DRY_RUN=true` to compute and **log** every create / update / delete the
sync *would* perform without sending a single write to IPMaze — the safe way
to preview a first run. Combine with `RUN_ONCE=true` for a one-shot preview
that exits. Lines look like:

```
DRY-RUN would create network: 10.0.0.0/24
DRY-RUN would create appliance: sw1
DRY-RUN would create host: laptop
```

## How it fits together

```
Omada Controller ──(Open API, AccessToken)──► omada_sync ──(Bearer token)──► IPMaze API
                                                  │
                                       tags rows external_source=omada
```

`config.py` fails fast on a bad environment (listing every problem at once),
`omada_client.py` speaks the Open API (token + refresh, paginated reads,
typed models), `ipmaze_client.py` speaks the IPMaze API (CRUD with
`?external_source=` filtering; a 401/403 is fatal), `mapping.py` turns Omada
models into the desired IPMaze state (pure, no I/O), and `reconcile.py`
diffs that against what IPMaze already owns and applies the create / update /
delete set. `tests/` exercises reconcile against an in-memory IPMaze.
