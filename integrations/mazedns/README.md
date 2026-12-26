# IPMaze → MazeDNS sync

Standalone sidecar that publishes the hosts, appliances and VIPs recorded in IPMaze
as **MazeDNS Local DNS** records, so a host added or readdressed in IPMaze
resolves by name without editing DNS by hand. One-way: IPMaze → MazeDNS.

It is completely separate from both products: its own package, image and
lifecycle. It reads IPMaze through its public API with an `ipmz_` token and
writes MazeDNS through its admin API with an `mzd_` token. Neither product
knows it exists.

Every record it writes carries `source: ipmaze` and an `external_id`. MazeDNS
shows the source as a chip on the Local DNS page and keeps those rows
read-only there, apart from the on/off switch. **A manual rewrite is never
touched**: if one already serves a name, the sync reports a conflict and
leaves it alone (see [Ownership](#ownership)).

Image: `ghcr.io/amaze-labs/ipmaze-mazedns:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow on every push to `main`;
`:dev` test builds come from the manual **Build mazedns test image** workflow.

## Requirements

- **MazeDNS with rewrite ownership** (amaze-labs/MazeDNS#38). The sync checks
  it on every cycle and refuses to write to an older server, where a write
  could overwrite manual rewrites.
- A **MazeDNS API token with the `admin` role** (Settings → Access & sign-in
  → API tokens), created from an account that will stay: deleting or demoting
  that account revokes or downgrades the token.
- An **IPMaze token** that can read: a per-user `ipmz_` token, or a tenant
  `ipmzt_` token (a `viewer` is enough).

## Quick start

```bash
cp .env.example mazedns.env       # then edit mazedns.env

# 1) Pre-flight: validate config + auth to both ends, write nothing.
docker run --rm --env-file mazedns.env \
  ghcr.io/amaze-labs/ipmaze-mazedns:latest --check

# 2) Preview the first sync without touching MazeDNS.
docker run --rm --env-file mazedns.env -e DRY_RUN=true -e RUN_ONCE=true \
  ghcr.io/amaze-labs/ipmaze-mazedns:latest

# 3) Run the sync loop for real.
docker run -d --name ipmaze-mazedns --env-file mazedns.env --restart unless-stopped \
  ghcr.io/amaze-labs/ipmaze-mazedns:latest
```

`--check` validates the config, probes IPMaze (`/health`, `/api/version`,
the hosts overview, and how many hosts carry `MAZEDNS_LABEL`) and MazeDNS
(the token's role must be `admin`, the server must have rewrite ownership).
It exits `0` on success, `1` on a runtime/auth failure, `2` on a config error.

The default (no `--check`) reconciles every `SYNC_INTERVAL_SECONDS`. Set
`RUN_ONCE=true` for a single cycle (cron / Kubernetes `CronJob`). Each cycle
ends with one line:

```
Sync applied — created 1 | updated 0 | deleted 0 | unchanged 12 | conflicts 1 | skipped 0
```

A transient error is logged and retried next cycle — the loop never crashes.
A rejected token, a MazeDNS without ownership or a config error exits
non-zero.

Local (no Docker):

```bash
cd integrations/mazedns
pip install -e .
set -a && source mazedns.env && set +a
python -m mazedns_sync --check     # or: python -m mazedns_sync
python -m unittest discover -s tests -t .
```

## Environment variables

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `IPMAZE_URL` | yes | — | IPMaze base URL. |
| `IPMAZE_TOKEN` | yes | — | `ipmz_…` or `ipmzt_…`, read access. |
| `MAZEDNS_URL` | yes | — | MazeDNS control-plane base URL. |
| `MAZEDNS_TOKEN` | yes | — | `mzd_…`, `admin` role. |
| `MAZEDNS_DOMAIN` | yes | — | Every name is `<name>.<domain>`. |
| `MAZEDNS_LABEL` | yes | — | Only hosts carrying this IPMaze label (exact name) are published. |
| `MAZEDNS_APPLIANCES` | no | `true` | Also publish appliances by their management IP. |
| `MAZEDNS_VIPS` | no | `true` | Also publish every VIP (see [VIPs](#vips)). |
| `MAZEDNS_SOURCE` | no | `ipmaze` | The `source` on every record. Keep it stable. |
| `MAZEDNS_VERIFY_TLS` | no | `true` | `false` only for a self-signed MazeDNS on a trusted network. |
| `IPMAZE_TENANT_ID` | no | — | `X-Tenant-ID` for an `ipmz_` token reading a tenant. Never with `ipmzt_`. |
| `SYNC_INTERVAL_SECONDS` | no | `300` | Seconds between cycles, min 60. |
| `DRY_RUN` | no | `false` | Log the plan, write nothing. |
| `RUN_ONCE` | no | `false` | One cycle, then exit. |
| `LOG_LEVEL` | no | `INFO` | `DEBUG` / `INFO` / `WARN` / `ERROR`. |

## What it publishes

At most **one record per object**, scoped to every MazeDNS node (`all`).
MazeDNS answers the reverse lookup (PTR) of every A / AAAA record by itself.

**Hosts** carrying the label `MAZEDNS_LABEL`, by their **first fixed
address**: the first interface, in the host's own order (the one set in Edit
host), whose addressing is `static` or `reserved` (a DHCP reservation: the
server always gives the same address) and whose network is not an overlay's.

- `dhcp` interfaces are passed over: the lease is dynamic, the address moves.
- `none` interfaces have no address.
- An address on an overlay network (a VPN address) is passed over, as it is
  for a host's Site.

**Appliances** (with `MAZEDNS_APPLIANCES=true`) by their management IP,
unless it sits on an overlay network.

**VIPs** (with `MAZEDNS_VIPS=true`, every one of them — a VIP has no labels)
by their address, unless it sits on an overlay network. See [VIPs](#vips)
for their name.

The record type follows the address: IPv4 → `A`, IPv6 → `AAAA`.

**The name** is `<label>.<MAZEDNS_DOMAIN>`, where the label comes from the
hostname / appliance name:

- accents are folded (`Caffè` → `caffe`), then lowercase;
- spaces and `_` become `-`;
- any other character outside `a-z 0-9 -` is dropped, edge `-` trimmed.

A name with a dot (`srv-01.old` is already a name in another domain), a name
with nothing left, or one longer than 63 characters is **skipped and
logged** — never shortened or guessed.

**Two objects with the same name** (two hosts, or a host and an appliance)
publish **neither**; a warning names both, every cycle, until one is renamed.

### VIPs

A VIP's `hostname` is often already a full name (`k8s-api.example.internal`):
the operator recorded that name for that floating address. So, for a VIP
only:

- a hostname **with a dot** is published **as it is**, even outside
  `MAZEDNS_DOMAIN` — only lowercased and stripped of a trailing dot. It must
  be a valid DNS name (labels of `a-z 0-9 -`, ≤ 63 characters each, ≤ 253 in
  all); otherwise it is skipped and logged, never rewritten;
- a hostname **without a dot** follows the host rule:
  `<label>.<MAZEDNS_DOMAIN>`.

Hosts and appliances keep their rule: a dotted name is skipped for them.
A VIP's full name takes part in the same collision rule as everything else.

### Example

Made up: `MAZEDNS_DOMAIN=lab.example.internal`, `MAZEDNS_LABEL=dns`.

| In IPMaze | In MazeDNS |
|---|---|
| host `srv-01`, label `dns`, `eth0` DHCP, `eth1` static `10.20.30.10` | `srv-01.lab.example.internal A 10.20.30.10` |
| host `srv-02`, no label | nothing |
| switch `sw-core`, management IP `10.20.30.2` | `sw-core.lab.example.internal A 10.20.30.2` |
| VIP `k8s-api.example.internal`, `10.20.30.40` | `k8s-api.example.internal A 10.20.30.40` |
| VIP `pve`, `10.20.30.30` | `pve.lab.example.internal A 10.20.30.30` |

## Ownership

Ownership lives in MazeDNS, so the sync keeps no state of its own: losing the
container loses nothing.

- Every record it writes carries `source` (`MAZEDNS_SOURCE`) and
  `external_id` (`host:<uuid>` / `appliance:<uuid>` / `vip:<uuid>`).
- Each cycle it reads every rewrite. Rows with its source are **its own**;
  every other row only tells it which names are taken.
- A name another owner (a manual rewrite or another sync) already serves to
  every node is a **conflict**: logged and skipped, never written. MazeDNS
  itself answers 409 to a write across owners, so a race with the console
  ends the same way. A manual rewrite scoped to some sites or nodes is not a
  conflict: MazeDNS lets the narrower scope win where it applies.
- Its own rows are **updated** when the address changes, passing `enabled`
  back as found — a record switched off in MazeDNS stays off. They are
  **deleted** when the object, its label, its address or its name is gone,
  or when the name starts colliding. A rename is delete + create (MazeDNS
  can't change a rewrite's domain in place), so the new name starts
  switched on. When IPMaze answers no host, no appliance and no VIP at all
  (an empty or restored database, a token landing in an empty workspace),
  nothing is deleted that cycle: the published zone stays as it is.
- **Detach** in MazeDNS turns one of its rows into a manual one: from then on
  the sync reports that name as a conflict and never touches it.

## Dry run

`DRY_RUN=true` reads both ends, plans the cycle and logs every write it
would make (`[dry-run] would create …`) without sending any. Combine with
`RUN_ONCE=true` for a one-shot preview.
