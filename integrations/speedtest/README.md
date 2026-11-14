# IPMaze speedtest agent

Sidecar container that runs a speedtest on a schedule and POSTs the result
to IPMaze at `POST /api/sites/{site_id}/agent/report`.
The same call also refreshes the Site's egress public IP. One container
per Site. Server-side retention is 30 days per Site (auto-pruned on
every report).

Image: `ghcr.io/amaze-labs/ipmaze-speedtest:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow on every push to `main`;
`:dev` test builds come from the manual **Build speedtest test image**
workflow. Configure with the
env vars below; a ready-to-fill template lives in
[`.env.example`](.env.example). `IPMAZE_TOKEN` is either a per-user
static `ipmz_…` token minted from *Settings → API tokens*
with the **read-write** scope (a `read` token's report returns 403), or
a tenant service-account `ipmzt_…` token minted by a tenant admin from
the tenant's token panel. Both work in `local` and `oidc` auth modes and
can be rotated or revoked from their respective panels. A tenant token
must have the **manager** role to report (the agent writes a speedtest
row); a `viewer` token is read-only and the report call returns 403.

## The Ookla speedtest CLI

The measurement itself is made by Ookla's `speedtest` CLI, which is **not
part of this project and not in this image**: it is Ookla's closed-source
software, and Ookla licenses it for personal, non-commercial use only. The
agent downloads it from Ookla (`install.speedtest.net`, a pinned version
checked against its SHA-256) on your machine, and only after **you** accept
Ookla's terms by setting `AGENT_ACCEPT_OOKLA_LICENSE=true`:

- End User License Agreement: <https://www.speedtest.net/about/eula>
- Terms of Use: <https://www.speedtest.net/about/terms>
- Privacy Policy: <https://www.speedtest.net/about/privacy>

Setting the variable is your acceptance of those terms, between you and
Ookla; whether your use fits them is yours to judge. Without it the
container exits with code 2 and links them.

## Quick start

1. In IPMaze, open the Site and copy its id from the address bar
   (`/sites/<id>`), and create a read-write token (*Settings → API tokens*).
   The site's *Edit* dialog also has a prefilled block for this, under
   *Speedtest agent*.
2. Fill an env file from the template:

   ```bash
   curl -fsSLo speedtest.env \
     https://raw.githubusercontent.com/amaze-labs/IPMaze/main/integrations/speedtest/.env.example
   # set IPMAZE_URL, IPMAZE_SITE_ID and IPMAZE_TOKEN, then, once you
   # have read Ookla's terms (above), AGENT_ACCEPT_OOKLA_LICENSE=true
   ```
3. Start it, one container per site:

   ```bash
   docker run -d --name ipmaze-speedtest --restart unless-stopped \
     --env-file speedtest.env ghcr.io/amaze-labs/ipmaze-speedtest:latest
   docker logs -f ipmaze-speedtest
   ```

The first start downloads the Ookla CLI (~1 MB), then the first measurement
runs, then one every
`AGENT_INTERVAL_SECONDS`; the site's page shows it after a minute or so.
Started with a required variable missing, the container exits with code 2
and names it.

## Environment variables

| Variable                          | Required | Default                              | Notes                                                                                       |
| --------------------------------- | -------- | ------------------------------------ | ------------------------------------------------------------------------------------------- |
| `IPMAZE_URL`                      | yes      | —                                    | Base URL of your IPMaze deployment, no trailing slash.                                      |
| `IPMAZE_SITE_ID`                  | yes      | —                                    | UUID of the Site to report under. From the URL on the Site details page.                   |
| `IPMAZE_TOKEN`                    | yes      | —                                    | User static API token (`ipmz_…`, read-write, Settings → API tokens) OR tenant service-account token (`ipmzt_…`, manager role). |
| `AGENT_ACCEPT_OOKLA_LICENSE`      | yes      | —                                    | `true` once you have read and accept Ookla's terms ([above](#the-ookla-speedtest-cli)). Anything else is not an acceptance. |
| `AGENT_INTERVAL_SECONDS`          | no       | `3600`                               | Seconds between cycles. Minimum 60.                                                          |
| `AGENT_SPEEDTEST_SERVER_ID`       | no       | (empty)                              | Pin Ookla to a specific server (`speedtest -L` to list). Empty = auto-pick the closest one. |
| `AGENT_SPEEDTEST_TIMEOUT_SECONDS` | no       | `180`                                | Hard cap on a single CLI invocation, and on the CLI's download.                              |
| `AGENT_OOKLA_DIR`                 | no       | `/home/agent/.ookla`                 | Where the downloaded CLI is kept. Mount a volume here to download it once per version, not once per container. |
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

- The CLI is downloaded on the first cycle of a new container and kept in
  `AGENT_OOKLA_DIR`; a restart reuses it. A failed download (no network,
  checksum mismatch) is logged and retried on the next cycle. Your
  `AGENT_ACCEPT_OOKLA_LICENSE=true` is passed on to the CLI as
  `--accept-license --accept-gdpr`, so it never waits on a prompt.
- The loop is resilient: a CLI hiccup or transient network error is logged
  and the next cycle retries — the container does not exit.
- SIGTERM aborts the sleep between cycles, so `docker stop ipmaze-speedtest`
  is quick.
- The image is a single static Go executable on alpine, ~16 MB; the Ookla
  CLI adds ~2.5 MB on disk once downloaded.
