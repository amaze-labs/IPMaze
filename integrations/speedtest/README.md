# IPMaze speedtest agent

Sidecar container that runs a speedtest on a schedule and POSTs the result
to IPMaze at `POST /api/sites/{site_id}/agent/report`.
The same call also refreshes the Site's egress public IP. One container
per Site. Server-side retention is 30 days per Site (auto-pruned on
every report).

Image: `ghcr.io/amaze-labs/ipmaze-speedtest:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow. Configure with the
env vars below; a ready-to-fill template lives in
[`.env.example`](.env.example). `IPMAZE_TOKEN` is either a per-user
static `ipmz_…` token minted from *Settings → Personal tokens*
with the **read-write** scope (a `read` token's report returns 403), or
a tenant service-account `ipmzt_…` token minted by a tenant admin from
the tenant's token panel. Both work in `local` and `oidc` auth modes and
can be rotated or revoked from their respective panels. A tenant token
must have the **manager** role to report (the agent writes a speedtest
row); a `viewer` token is read-only and the report call returns 403.
A personal token goes by the site's own workspace: it keeps reporting when
the site moves to a tenant you belong to, with nothing to change here.

## Two engines

The agent measures with one of two speedtest tools, picked by `AGENT_ENGINE`:

| | **LibreSpeed** (default) | **Ookla** |
| --- | --- | --- |
| `AGENT_ENGINE` | `librespeed` (or unset) | `ookla` |
| Tool | [`librespeed-cli`](https://github.com/librespeed/speedtest-cli), open source (LGPL-3.0) | Ookla's `speedtest` CLI, closed source |
| Licence | Free for any use, commercial included | Ookla's terms: personal, non-commercial use |
| In the image | Yes, built from source | No: downloaded from Ookla on first start, after you accept its terms |
| Servers | LibreSpeed's public servers, or your own | Ookla's server network (the one speedtest.net uses) |
| Extra setting | none | `AGENT_ACCEPT_OOKLA_LICENSE=true` |

LibreSpeed needs nothing: leave `AGENT_ENGINE` unset and the agent works.
Ookla is there for those who prefer its servers and are entitled to use it.

### LibreSpeed (default)

With no other setting the CLI picks, at each run, the closest of
[LibreSpeed's public servers](https://librespeed.org/backend-servers/servers.php)
(~20, run by volunteers and sponsors — be gentle with the interval). To pin
one, set `AGENT_SPEEDTEST_SERVER_ID` to its `id` in that list.

Results stay between the agent and IPMaze: the agent never passes `--share`
or a `--telemetry` option, so nothing is sent to librespeed.org.

**Your own LibreSpeed server.** For the most stable numbers (or not to
lean on public servers), run [LibreSpeed](https://github.com/librespeed/speedtest)
somewhere past your link, e.g. on a VPS:

```bash
docker run -d --name librespeed --restart unless-stopped -p 8080:8080 \
  -e MODE=standalone ghcr.io/librespeed/speedtest
```

then describe it in a server list and point the agent at it with
`AGENT_LIBRESPEED_SERVERS` — a file path inside the container, or an
`http(s)://` URL of a list the agent fetches:

```json
[
  {
    "id": 1,
    "name": "my-vps",
    "server": "https://speed.example.com/",
    "dlURL": "backend/garbage.php",
    "ulURL": "backend/empty.php",
    "pingURL": "backend/empty.php",
    "getIpURL": "backend/getIP.php"
  }
]
```

```bash
docker run -d --name ipmaze-speedtest --restart unless-stopped \
  --env-file speedtest.env \
  -e AGENT_LIBRESPEED_SERVERS=/config/servers.json \
  -v "$PWD/servers.json:/config/servers.json:ro" \
  ghcr.io/amaze-labs/ipmaze-speedtest:latest
```

`server` keeps the scheme you write (`http://` or `https://`); the
`backend/…` paths are where the LibreSpeed image serves them. Several
entries = the agent picks the closest each run.

### Ookla

Ookla's `speedtest` CLI is **not part of this project and not in this
image**: it is Ookla's closed-source software, and Ookla licenses it — and
the results it produces — for personal, non-commercial use. So the agent
downloads it from Ookla itself, on your machine, and only after **you**
accept Ookla's terms. Step by step:

1. Read Ookla's terms:
   - End User License Agreement: <https://www.speedtest.net/about/eula>
   - Terms of Use: <https://www.speedtest.net/about/terms>
   - Privacy Policy: <https://www.speedtest.net/about/privacy>
2. If you accept them and your use fits them, add to your env file:

   ```bash
   AGENT_ENGINE=ookla
   AGENT_ACCEPT_OOKLA_LICENSE=true
   ```

   Setting that variable IS your acceptance, between you and Ookla. Without
   it the container exits with code 2 and links the terms.
3. Start (or restart) the container as in the [quick start](#quick-start).
   The log shows the download, then the first measurement:

   ```text
   level=INFO msg="downloading the Ookla speedtest CLI from Ookla" url=https://install.speedtest.net/app/cli/ookla-speedtest-1.2.0-linux-x86_64.tgz
   level=INFO msg="running speedtest" engine=ookla args="[--accept-license --accept-gdpr -f json]"
   level=INFO msg=reporting … download_mbps=942.18 upload_mbps=312.4 ping_ms=5.81
   ```

4. Optional: pin a server with `AGENT_SPEEDTEST_SERVER_ID`. To list the
   ones near you, once the CLI is downloaded:

   ```bash
   docker exec ipmaze-speedtest sh -c '"$HOME"/.ookla/speedtest-* -L'
   ```

The download is a pinned version (1.2.0) from `install.speedtest.net`,
checked against its SHA-256 and kept in `AGENT_OOKLA_DIR`: a restart reuses
it, a new container downloads it again (~1 MB) — mount a volume on
`AGENT_OOKLA_DIR` to keep it. Your acceptance is passed on to the CLI as
`--accept-license --accept-gdpr`, so it never waits on a prompt. A failed
download (no network, checksum mismatch) is logged and retried on the next
cycle.

## Quick start

1. In IPMaze, open the Site and copy its id from the address bar
   (`/sites/<id>`), and create a read-write token (*Settings → Personal tokens*).
   The site's *Edit* dialog also has a prefilled block for this, under
   *Speedtest agent*.
2. Fill an env file from the template:

   ```bash
   curl -fsSLo speedtest.env \
     https://raw.githubusercontent.com/amaze-labs/IPMaze/main/integrations/speedtest/.env.example
   # set IPMAZE_URL, IPMAZE_SITE_ID and IPMAZE_TOKEN
   # (and, for Ookla, the two lines of the section above)
   ```
3. Start it, one container per site:

   ```bash
   docker run -d --name ipmaze-speedtest --restart unless-stopped \
     --env-file speedtest.env ghcr.io/amaze-labs/ipmaze-speedtest:latest
   docker logs -f ipmaze-speedtest
   ```

The first measurement runs at start-up, then one every
`AGENT_INTERVAL_SECONDS`; the site's page shows it after a minute or so.
Started with a required variable missing, the container exits with code 2
and names it.

## At a cloud site

The agent measures from the machine it runs on. At a site of your own that is
the site's line; at a cloud site it is what that one machine reaches, limited
by its size and by the way out of its subnet. So IPMaze shows it there as
"Measured from a machine here", names the machine or the gateway when the
public IP reported with the test is recorded, and compares it with no
subscribed speed.

Run one agent for each cloud site, on a machine whose way out you want to
know: the results of two would mix in one history.

## Environment variables

| Variable                          | Required | Default                              | Notes                                                                                       |
| --------------------------------- | -------- | ------------------------------------ | ------------------------------------------------------------------------------------------- |
| `IPMAZE_URL`                      | yes      | —                                    | Base URL of your IPMaze deployment, no trailing slash.                                      |
| `IPMAZE_SITE_ID`                  | yes      | —                                    | UUID of the Site to report under. From the URL on the Site details page.                   |
| `IPMAZE_TOKEN`                    | yes      | —                                    | User static API token (`ipmz_…`, read-write, Settings → Personal tokens) OR tenant service-account token (`ipmzt_…`, manager role). |
| `IPMAZE_EXTRA_HEADERS`            | no       | (empty)                              | Extra headers for the report request only, as one line of JSON: `{"Name":"value"}` ([Behind an access gateway](#behind-an-access-gateway)). Never sent to the speedtest servers or the public-IP lookup. |
| `AGENT_ENGINE`                    | no       | `librespeed`                         | `librespeed` or `ookla` ([Two engines](#two-engines)).                                      |
| `AGENT_ACCEPT_OOKLA_LICENSE`      | with `ookla` | —                                | `true` once you have read and accept Ookla's terms ([Ookla](#ookla)). Anything else is not an acceptance. Ignored by LibreSpeed. |
| `AGENT_INTERVAL_SECONDS`          | no       | `3600`                               | Seconds between cycles. Minimum 60.                                                          |
| `AGENT_SPEEDTEST_SERVER_ID`       | no       | (empty)                              | Pin a server of the engine in use: an `id` of the LibreSpeed list, or an Ookla server (`speedtest -L`). Empty = the closest one. |
| `AGENT_LIBRESPEED_SERVERS`        | no       | (empty)                              | LibreSpeed only: your own server list, a path inside the container or an `http(s)://` URL ([format](#librespeed-default)). Empty = the public servers. |
| `AGENT_SPEEDTEST_TIMEOUT_SECONDS` | no       | `180`                                | Hard cap on a single speedtest run, and on the Ookla CLI's download.                         |
| `AGENT_OOKLA_DIR`                 | no       | `/home/agent/.ookla`                 | Ookla only: where the downloaded CLI is kept. Mount a volume here to download it once per version, not once per container. |
| `AGENT_HTTP_TIMEOUT_SECONDS`      | no       | `30`                                 | Per-request HTTP timeout for the report and the public-IP lookup.                            |
| `AGENT_REPORT_PUBLIC_IP`          | no       | `true`                               | Set to `false` to skip the public-IP probe (backend leaves `Site.current_public_ip` alone). |
| `AGENT_PUBLIC_IP_URL`             | no       | `https://api.ipify.org?format=json`  | Source for the WAN IP. Accepts `{"ip": "..."}` JSON or raw text.                            |
| `AGENT_LOG_LEVEL`                 | no       | `INFO`                               | `DEBUG` / `INFO` / `WARN` / `ERROR`.                                                         |

## Behind an access gateway

If IPMaze sits behind a reverse proxy or an access gateway that wants
credentials of its own on every request (a service token's headers, a
shared key), put them in `IPMAZE_EXTRA_HEADERS` as one JSON object of
header name → value, on one line so it fits an env file:

```bash
IPMAZE_EXTRA_HEADERS={"X-Gateway-Client-Id":"example-id","X-Gateway-Client-Secret":"example-secret"}
```

They go on the report to `IPMAZE_URL` and nowhere else: not to the
speedtest servers, not to the public-IP lookup, not to Ookla's download,
and never across a redirect (the agent follows none on the report). The
agent exits with code 2 if the value isn't a JSON object of strings, if a
name isn't a valid header name, if a value holds a line break, or if it
tries to set a header the agent sets itself (`Authorization`,
`Content-Type`, `Host`, `Content-Length`). Only the names are logged.
Treat the variable as a secret, like `IPMAZE_TOKEN`.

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

Speeds are Mbit/s whichever the engine (Ookla's bytes/s are converted).
`isp` comes from the engine when it knows it (Ookla always, LibreSpeed only
if the server reports it), `server` is the server's name. `public_ip` is
omitted if the WAN lookup fails or `AGENT_REPORT_PUBLIC_IP=false`.

Switching engine changes the servers you measure against, so the history
can step a little at the switch.

## Operational notes

- The loop is resilient: a CLI hiccup or transient network error is logged
  and the next cycle retries — the container does not exit.
- SIGTERM aborts the sleep between cycles, so `docker stop ipmaze-speedtest`
  is quick.
- The image is two static Go executables (the agent and `librespeed-cli`)
  on alpine, ~25 MB; with Ookla, its CLI adds ~2.5 MB on disk once
  downloaded.
- `librespeed-cli` is LGPL-3.0: its licence is in the image at
  `/usr/share/licenses/librespeed-cli/LICENSE`, and the binary is built
  unmodified from its source at the tag `LIBRESPEED_VERSION` in the
  [Dockerfile](Dockerfile) (<https://github.com/librespeed/speedtest-cli>).
