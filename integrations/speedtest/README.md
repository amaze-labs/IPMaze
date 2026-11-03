# IPMaze speedtest agent

Sidecar container that runs Ookla's `speedtest` CLI on a schedule and
POSTs the result to IPMaze at `POST /api/sites/{site_id}/agent/report`.
The same call also refreshes the Site's egress public IP. One container
per Site. Server-side retention is 30 days per Site (auto-pruned on
every report).

Image: `ghcr.io/amaze-labs/ipmaze-speedtest:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow on every push to `main`;
`:dev` test builds come from the manual **Build speedtest test image**
workflow. Configure with the
env vars below; a ready-to-fill template lives in
[`.env.example`](.env.example). `IPMAZE_TOKEN` is either a per-user
static `ipmz_…` token minted from *Settings → API token* in the SPA, or
a tenant service-account `ipmzt_…` token minted by a tenant admin from
the tenant's token panel. Both work in `local` and `oidc` auth modes and
can be rotated or revoked from their respective panels. A tenant token
must have the **manager** role to report (the agent writes a speedtest
row); a `viewer` token is read-only and the report call returns 403.

## Environment variables

| Variable                          | Required | Default                              | Notes                                                                                       |
| --------------------------------- | -------- | ------------------------------------ | ------------------------------------------------------------------------------------------- |
| `IPMAZE_URL`                      | yes      | —                                    | Base URL of your IPMaze deployment, no trailing slash.                                      |
| `IPMAZE_SITE_ID`                  | yes      | —                                    | UUID of the Site to report under. From the URL on the Site details page.                   |
| `IPMAZE_TOKEN`                    | yes      | —                                    | User static API token (`ipmz_…`, Settings → API token) OR tenant service-account token (`ipmzt_…`, manager role). |
| `AGENT_INTERVAL_SECONDS`          | no       | `3600`                               | Seconds between cycles. Minimum 60.                                                          |
| `AGENT_SPEEDTEST_SERVER_ID`       | no       | (empty)                              | Pin Ookla to a specific server (`speedtest -L` to list). Empty = auto-pick the closest one. |
| `AGENT_SPEEDTEST_TIMEOUT_SECONDS` | no       | `180`                                | Hard cap on a single CLI invocation.                                                         |
| `AGENT_HTTP_TIMEOUT_SECONDS`      | no       | `30`                                 | Per-request HTTP timeout for the report and the public-IP lookup.                            |
| `AGENT_REPORT_PUBLIC_IP`          | no       | `true`                               | Set to `false` to skip the public-IP probe (backend leaves `Site.current_public_ip` alone). |
| `AGENT_PUBLIC_IP_URL`             | no       | `https://api.ipify.org?format=json`  | Source for the WAN IP. Accepts `{"ip": "..."}` JSON or raw text.                            |
| `AGENT_LOG_LEVEL`                 | no       | `INFO`                               | `DEBUG` / `INFO` / `WARN` / `ERROR`.                                                         |

## What it sends

```json
{
  "download_mbps": 942.18,
  "upload_mbps":   312.40,
  "ping_ms":         5.81,
  "server":  "ExampleNet — Frankfurt",
  "isp":     "ExampleNet",
  "public_ip": "203.0.113.42"
}
```

Bytes/s from Ookla are converted to Mbit/s before sending. `public_ip` is
omitted if the WAN lookup fails or `AGENT_REPORT_PUBLIC_IP=false`.

## Operational notes

- First run on a fresh image accepts the Ookla EULA via
  `--accept-license --accept-gdpr`. No interactive prompt to script around.
- The loop is resilient: a CLI hiccup or transient network error is logged
  and the next cycle retries — the container does not exit.
- SIGTERM aborts the sleep between cycles, so `docker stop ipmaze-speedtest`
  is quick.
- The binary is a single static Go executable on alpine + Ookla CLI;
  final image is ~30 MB.
