# IPMaze speedtest agent

Sidecar container that runs Ookla's `speedtest` CLI on a schedule and
POSTs the result to IPMaze at `POST /api/sites/{site_id}/agent/report`.
The same call also refreshes the Site's egress public IP. One container
per Site. Server-side retention is 30 days per Site (auto-pruned on
every report).

## Run

The published image is `ghcr.io/<owner>/ipmaze-agent:test-latest`
(built by the **Build agent test image** workflow in this repo).
Build locally with `docker build -t ipmaze-agent ./agent` if you prefer.

```bash
docker run -d --name ipmaze-agent --restart unless-stopped \
  -e IPMAZE_URL=https://ipmaze.example.com \
  -e IPMAZE_SITE_ID=00000000-0000-0000-0000-000000000000 \
  -e IPMAZE_TOKEN=ipmz_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx \
  ghcr.io/<owner>/ipmaze-agent:test-latest
```

The token comes from *Settings → API token* in the SPA. Static
`ipmz_…` tokens work in both `local` and `oidc` auth modes and can be
rotated or revoked from the same panel. A ready-to-fill template lives
in [`.env.example`](.env.example).

## Environment variables

| Variable                          | Required | Default                              | Notes                                                                                       |
| --------------------------------- | -------- | ------------------------------------ | ------------------------------------------------------------------------------------------- |
| `IPMAZE_URL`                      | yes      | —                                    | Base URL of your IPMaze deployment, no trailing slash.                                      |
| `IPMAZE_SITE_ID`                  | yes      | —                                    | UUID of the Site to report under. From the URL on the Site details page.                   |
| `IPMAZE_TOKEN`                    | yes      | —                                    | Static API token (`ipmz_…`). Mint or rotate from Settings → API token.                      |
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
  "server":  "Fastweb — Milan",
  "isp":     "Fastweb",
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
- SIGTERM aborts the sleep between cycles, so `docker stop ipmaze-agent`
  is quick.
- The binary is a single static Go executable on alpine + Ookla CLI;
  final image is ~30 MB.
