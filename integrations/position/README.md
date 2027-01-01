# IPMaze position agent

Keeps a **mobile site's** position current: a boat, a camper, a vehicle, a
field kit. On a schedule the agent reads a fix from a GPS source on site and
writes the site's `latitude` / `longitude` through the public API
(`PUT /api/sites/{site_id}`). Nothing else of the site changes. One container
per moving site, best run on the small board that travels with it. The site may
start without a position: the first fix records it.

Image: `ghcr.io/amaze-labs/ipmaze-position:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow. A static Go binary on Alpine, for `linux/amd64` and `linux/arm64`
(a Raspberry Pi 3/4/5 with a 64-bit OS).

## How it works

Every `POSITION_INTERVAL_SECONDS` (default 5 minutes):

1. it reads **one** fix from `POSITION_SOURCE`, within `POSITION_READ_TIMEOUT_SECONDS`;
2. it refuses a fix that is out of range or `0,0` (what many receivers send
   before they have a fix), and one older than `POSITION_MAX_AGE_SECONDS`
   when the source says when it was taken;
3. it compares it with the coordinates IPMaze holds (read once at start, then
   kept from each write) and **writes only when the site moved at least
   `POSITION_MIN_MOVE_METERS`** (default 25 m), so a site at anchor or parked
   doesn't write every cycle.

Being offline is normal for a site that moves: a cycle that can't read the
source or reach IPMaze logs a warning and the next one tries again. Nothing
is queued: the next fix is the one that counts.

## Token

`IPMAZE_TOKEN` must be able to change the site:

- a personal static `ipmz_…` token from *Settings → Personal tokens* with the
  **read-write** scope (a `read` token gets 403), or
- a workspace service-account `ipmzt_…` token with the **manager** role
  (a `viewer` token gets 403).

For a site in a shared workspace use the second: the agent edits the site and
names no workspace, so a personal token looks for it in your personal one and
gets a 404, or a 409 if you have none. Converting your personal workspace into
a tenant moves the site there: give the agent a service token then.

## Sources

`POSITION_SOURCE` picks one.

### `signalk`: Signal K (boats, NMEA 2000 / NMEA 0183)

Reads `navigation.position` of the server's own vessel through the Signal K
REST API (`/signalk/v1/api/vessels/self/navigation/position`). On a boat the
GPS on the NMEA 2000 backbone (or an NMEA 0183 input) is what Signal K
publishes there, with its timestamp.

| Variable | Required | |
| --- | --- | --- |
| `SIGNALK_URL` | yes | The server, e.g. `http://localhost:3000` |
| `SIGNALK_TOKEN` | no | Only if the server requires a login for reads: a device or user token, sent as `Authorization: Bearer` |

### `gpsd`: any GPS on a Linux box

Connects to gpsd, asks for its JSON stream and takes the first `TPV` report
with a 2D or 3D fix. USB receivers, GPS hats and LTE modems with GPS all end
up here.

| Variable | Required | |
| --- | --- | --- |
| `GPSD_ADDRESS` | no | `host:port`, default `127.0.0.1:2947` |

### `nmea0183`: a stream of NMEA 0183 sentences

Takes the first `RMC` (status `A`) or `GGA` (fix quality above 0) sentence
from any talker (`GP`, `GN`, `GL`, …) **with a correct checksum**; everything
else on the stream is skipped. `RMC` carries the date and time of the fix,
`GGA` doesn't.

| Variable | Required | |
| --- | --- | --- |
| `NMEA_ADDRESS` | yes | `tcp://host:port` (connects: a multiplexer, a router, a chartplotter, e.g. `tcp://192.0.2.10:10110`), `udp://[host]:port` (listens: many devices broadcast, e.g. `udp://:10110`), or a serial device path such as `/dev/ttyUSB0` |

A serial device must already run at the right speed (`stty -F /dev/ttyUSB0
4800`, or 38400 for most AIS units), and the container needs it:
`--device /dev/ttyUSB0 --group-add dialout` (the agent runs as uid 1000).
A UDP listener needs the port published or `--network host`.

### `http`: any JSON API

Reads any URL answering JSON and takes the values at dotted paths: object
keys, and array indexes as numbers (`positions.0.latitude`). A number or a
string holding one is accepted. Covers home-automation hubs, tracking
servers, a router's API.

| Variable | Required | |
| --- | --- | --- |
| `HTTP_URL` | yes | The URL to `GET` |
| `HTTP_LAT_PATH` | yes | Path of the latitude, e.g. `attributes.latitude` |
| `HTTP_LON_PATH` | yes | Path of the longitude |
| `HTTP_TIME_PATH` | no | Path of the fix time: an RFC 3339 string, or a Unix time in seconds or milliseconds. Without it no fix is too old. |
| `HTTP_HEADERS` | no | Headers for that request, one line of JSON, e.g. `{"Authorization":"Bearer …"}` |

For instance, a Home Assistant `device_tracker`:

```
POSITION_SOURCE=http
HTTP_URL=https://hub.example.com/api/states/device_tracker.van
HTTP_LAT_PATH=attributes.latitude
HTTP_LON_PATH=attributes.longitude
HTTP_TIME_PATH=last_updated
HTTP_HEADERS={"Authorization":"Bearer <long-lived token>"}
```

The URL's query string is never logged (it may carry a key), nor is any
header value.

## Configuration

A ready-to-fill template is in [`.env.example`](.env.example).

| Variable | Default | |
| --- | --- | --- |
| `IPMAZE_URL` | required | Base URL of IPMaze |
| `IPMAZE_SITE_ID` | required | UUID of the site that moves |
| `IPMAZE_TOKEN` | required | See [Token](#token) |
| `POSITION_SOURCE` | required | `signalk`, `gpsd`, `nmea0183` or `http` |
| `IPMAZE_EXTRA_HEADERS` | none | Headers for the IPMaze requests only, one line of JSON, e.g. the credentials of an access gateway in front of IPMaze (as in the [speedtest agent](../speedtest/README.md)). The agent's own `Authorization` / `Content-Type` are refused; values are never logged and never sent to the source. |
| `POSITION_INTERVAL_SECONDS` | `300` | Between two readings, at least 10 |
| `POSITION_MIN_MOVE_METERS` | `25` | No write below this distance; `0` writes every fix |
| `POSITION_MAX_AGE_SECONDS` | `300` | Older dated fixes are skipped |
| `POSITION_READ_TIMEOUT_SECONDS` | `30` | One reading from the source |
| `POSITION_HTTP_TIMEOUT_SECONDS` | `20` | One request to IPMaze |
| `POSITION_RUN_ONCE` | `false` | `true`: one cycle, then exit 0 (done) or 1 (failed), for cron or a test |
| `POSITION_LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARN`, `ERROR` |

A configuration error (a missing or invalid variable) exits with code 2 and
names the variable.

## Run

```sh
docker run -d --name ipmaze-position --restart unless-stopped \
  --env-file ./position.env \
  ghcr.io/amaze-labs/ipmaze-position:latest
```

With Signal K or gpsd on the same machine, add `--network host` so
`localhost` is that machine (or point the URL / address at its LAN address).

## Develop

```sh
cd integrations/position
go vet ./... && go test ./...
docker build -t ipmaze-position .
```

Standard library only: no dependency to vet or update.
