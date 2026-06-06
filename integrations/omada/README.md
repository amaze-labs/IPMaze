# IPMaze ↔ Omada sync

Standalone sidecar that mirrors a single **TP-Link Omada** site into IPMaze:
LAN/VLAN networks, devices (gateway / switch / AP) and clients. It is
completely separate from IPMaze core — its own package, image and lifecycle,
exactly like the speedtest [`agent/`](../../agent). **One container per IPMaze
Site.**

Every row the sync creates in IPMaze is tagged with `external_source`
(default `omada`). The integration only ever lists / updates / deletes rows
carrying that tag, so **manually-created IPMaze data is never touched**.

> **Status:** this is the scaffold + API clients only. Mapping / reconcile is
> not implemented yet. Use `--check` to validate configuration and
> connectivity to both ends.

Image: `ghcr.io/ipmaze/ipmaze-omada:test-latest`, built by the **Build omada
test image** workflow in this repo.

## Quick start

```bash
cp .env.example omada.env       # then edit omada.env
docker run --rm --env-file omada.env \
  ghcr.io/ipmaze/ipmaze-omada:test-latest --check
```

`--check` validates the config, authenticates to Omada (acquires an access
token and resolves the configured site), and probes IPMaze (`/health`,
`/api/version`, and a scoped network list to prove the token is accepted).
It exits `0` on success, `1` on a runtime/auth failure, `2` on a config error.

Local (no Docker):

```bash
cd integrations/omada
pip install -e .
set -a && source omada.env && set +a
python -m omada_sync --check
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

- A per-user static token (`ipmz_…`, *Settings → API token*). Pair it with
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

## Dry run

Set `DRY_RUN=true` to have the (future) reconcile compute and log every
create / update / delete it *would* perform without sending a single write to
IPMaze — the safe way to preview a first sync. Combine with `RUN_ONCE=true`
for a one-shot preview that exits.

## How it fits together

```
Omada Controller ──(Open API, AccessToken)──► omada_sync ──(Bearer token)──► IPMaze API
                                                  │
                                       tags rows external_source=omada
```

`config.py` fails fast on a bad environment (listing every problem at once),
`omada_client.py` speaks the Open API (token + refresh, paginated reads,
typed models), and `ipmaze_client.py` speaks the IPMaze API (CRUD with
`?external_source=` filtering; a 401/403 is fatal).
