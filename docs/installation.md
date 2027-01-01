# Installation

IPMaze ships as one Docker image: the API and the web app on port 8000,
SQLite in `/data`. Every setting is an environment variable; the full list is
in [Configuration](configuration.md).

- [Docker Compose](#docker-compose)
- [The first account](#the-first-account)
- [Behind a reverse proxy](#behind-a-reverse-proxy)
- [Hardening a public instance](#hardening-a-public-instance)
- [PostgreSQL](#postgresql)
- [Upgrading](#upgrading)
- [Backup and restore](#backup-and-restore)
- [Encrypting the two-factor secrets](#encrypting-the-two-factor-secrets)
- [Health check and logs](#health-check-and-logs)
- [Installing as an app](#installing-as-an-app)
- [The map](#the-map)

## Docker Compose

Requirements: Docker 20.10+ with the Compose plugin. The images are built for
`linux/amd64` and `linux/arm64`.

```yaml
# docker-compose.yml
services:
  ipmaze:
    image: ghcr.io/amaze-labs/ipmaze:latest   # or a release, e.g. :3.9.43
    container_name: ipmaze
    restart: unless-stopped
    ports:
      - "127.0.0.1:8000:8000"
    env_file: .env
    security_opt:
      - "no-new-privileges:true"
    cap_drop:
      - ALL
    volumes:
      - ipmaze-data:/data

volumes:
  ipmaze-data:
```

```bash
echo "SECRET_KEY=$(openssl rand -hex 32)" > .env
docker compose up -d
```

`SECRET_KEY` is the only required variable: it signs the session cookies, and
the app refuses to start without it. Keep it stable — changing it logs
everybody out, unless `SESSION_SIGNING_PRIVATE_KEY` is set and signs the
sessions instead. Any other variable from [Configuration](configuration.md) goes
in the same `.env`; a change takes `docker compose up -d`, no rebuild. To keep
the secrets out of the container's variables, see
[Secrets from files](configuration.md#secrets-from-files).

The port is published on `127.0.0.1` only, so the app is reachable from the
machine itself and from a reverse proxy running there. To reach it from the
LAN without a proxy, publish `"8000:8000"` instead, knowing that the session
cookie then travels over plain HTTP.

The image runs as uid 1000. With a bind mount instead of the named volume,
make the directory writable by that user (`sudo chown 1000:1000 ./data`).
Without it the app stops at startup, and its last log lines name the folder
and the command.

### Unraid and other container managers

When you fill in a form instead of using the compose file, these are the
settings that matter:

| Setting | Value |
|---|---|
| Repository | `ghcr.io/amaze-labs/ipmaze:latest` |
| Port | container port `8000` |
| Variable | `SECRET_KEY`, a long random string (`openssl rand -hex 32`) |
| Path | container path **`/data`**, on a host folder such as `/mnt/user/appdata/ipmaze/data` |

The container path must be exactly `/data`. With any other path the app starts
and works, but the database stays inside the container and is **lost** the next
time it is updated or edited. Make the host folder writable by uid 1000 before
the first start (`chown 1000:1000 /mnt/user/appdata/ipmaze/data`), and check
that `database.db` appears in it.

### Building from source

The repository's own `docker-compose.yml` builds the image from the checkout
and adds a health check and an optional PostgreSQL service:

```bash
git clone https://github.com/amaze-labs/IPMaze.git
cd IPMaze
echo "SECRET_KEY=$(openssl rand -hex 32)" > .env
docker compose up -d --build
```

To stamp a version on the build (shown under the logo and by
`GET /api/version`): `APP_VERSION=1.2.3 docker compose build`.

## The first account

There is no default user and no setup command: the first account is created
by **registering** in the web app, which is why registration is open by
default (`REGISTRATION_ENABLED=true`). Once everyone who needs an account has
one, close it:

```bash
echo "REGISTRATION_ENABLED=false" >> .env
docker compose up -d
```

Sign-up is then refused by the API and the page says to contact an
administrator. To add someone later, open it again for the time it takes.

Each account chooses at its first sign-in: a **personal workspace** of its
own, or a shared one to work on the same data with other people — see
[Shared workspaces](authentication.md#shared-workspaces). With single sign-on
(`AUTH_MODE=oidc`) there is no registration at all: accounts are created on
first login, see [OIDC](authentication.md#single-sign-on-oidc).

## Behind a reverse proxy

IPMaze serves plain HTTP. For anything beyond your own machine put a reverse
proxy in front (Caddy, Traefik, nginx, …) and terminate TLS there. Three
settings matter:

1. **`COOKIE_SECURE=true`** once the site is on HTTPS, so the session cookie
   is never sent over plain HTTP. This also turns on
   `Strict-Transport-Security`.
2. **`FORWARDED_ALLOW_IPS`** — which addresses may set `X-Forwarded-For` and
   `X-Forwarded-Proto`. Without it IPMaze sees the proxy as the client: every
   login appears to come from one address, which defeats the per-IP rate
   limits and makes the audit log useless. The default, `127.0.0.1`, is
   rarely right inside Docker, because the proxy reaches the container
   through a Docker network:
   - **proxy on the host**, port published on `127.0.0.1:8000`: requests come
     from the Docker network's gateway. Find it with
     `docker network inspect <project>_default -f '{{(index .IPAM.Config 0).Gateway}}'`
     (typically `172.18.0.1`) and set it.
   - **proxy in a container** on the same Docker network: set the proxy
     container's address, or the network's subnet (`172.18.0.0/16`). In this
     case drop the `ports:` block entirely — the container doesn't need to be
     published at all.

   Never use `*` on a reachable instance: any client could then claim any
   address. To check the setting, look at the `client=` field of the access
   log (`docker compose logs ipmaze`): it must show your browser's address,
   not the proxy's.
3. **`PUBLIC_BASE_URL`** (`https://ipmaze.example.com`) if you turn on
   email (password recovery, address confirmation): it is the address used in
   the emailed links, and email stays off without it.
   [Passkeys](authentication.md#passkeys) need it too, on https with a domain
   name; without it they are not offered.

The web app and the API share one origin, so no CORS setting is needed.
`CORS_ALLOWED_ORIGINS` is only for a web app served from another origin.

A minimal Caddy site, with Caddy on the host:

```
ipmaze.example.com {
    reverse_proxy 127.0.0.1:8000
}
```

## Hardening a public instance

What IPMaze already does, and what is left to you.

- **Rate limiting** is on by default (`RATE_LIMIT_ENABLED=true`): login at
  5/min per client address **and** 5/min per username, registration at 3/min
  per address, the two-factor step at 5/min (and, after 10 wrong codes in a
  row, closed for 15 minutes, then 30, then an hour… up to a day, until a
  sign-in completes — a recovery code still gets in), signing in with a passkey
  at 10/min per address, and invalid API
  tokens at 20/min
  per address. An IPv6 client counts as its whole /64, since one host owns
  that many addresses. Over the limit the answer is `429` with `Retry-After`. A
  username over its limit is not locked out: an address that made no login
  attempt in the last minute still gets one try, and only the right password
  gets in (at most 10 such tries a minute per username).
  Outgoing mail is capped, each purpose on its own budget so invitations
  never use up the resets': a password reset at 3 an hour to one address
  (past that no new link is issued, so the last one mailed stays valid),
  an invitation at 3 an hour from one workspace to one address, 10 an hour
  to one address from all workspaces, 20 an hour per inviter, a link that
  confirms an email at 3 an hour from one client address to one mailbox, 10 an
  hour to one mailbox from all clients and 20 an hour per client address (10
  per account), with sign-ups on a budget of their own, the notice of a passkey
  added or removed at 10 an hour to one address, and each
  purpose at 100 an hour for the instance. A capped mail is
  logged, and the request still answers as usual — except a confirmation
  link: the sign-up, or the change of address, is refused with `429`, so
  nobody waits for a mail that was never sent.
  Passwords are hashed with argon2. The counters live in memory: they reset
  on restart and are not shared between replicas, so a limit at the proxy
  (optionally with fail2ban on the access log) is still a good second layer.
  The OIDC callback is not rate-limited by IPMaze.
- **Security headers** are sent by the app: a baseline
  `Content-Security-Policy` (`CSP_ENABLED`), `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`,
  a `Permissions-Policy` that turns off camera, microphone and geolocation,
  and `Strict-Transport-Security` only when `COOKIE_SECURE=true`. A header
  the proxy already sets wins; nothing is sent twice.

  If you write your own CSP at the proxy: the UI needs
  `style-src 'unsafe-inline'`; encrypting the Wi-Fi passwords needs
  `script-src 'self' 'wasm-unsafe-eval'`; images need `data:` and `blob:` in
  `img-src`; and the map needs `https://tiles.openfreemap.org` in both
  `img-src` and `connect-src`, plus `worker-src 'self' blob:`. Add
  `https://www.gravatar.com` to `img-src` unless `GRAVATAR_ENABLED=false`, and
  `https://api.pwnedpasswords.com` to `connect-src` with
  `PASSWORD_BREACH_CHECK_ENABLED=true`.
- **Things to switch off** on an instance reachable from the Internet:
  `REGISTRATION_ENABLED=false` once the accounts exist,
  `DOCS_ENABLED=false` to remove `/docs`, `/redoc`, `/openapi.json` and
  `/llms.txt`, and `SHOW_VERSION=false` to hide which version it runs.
- **Request size** is capped at 2 MB (`MAX_BODY_BYTES`), and at 32 MB for an
  import by someone who may run it (`MAX_IMPORT_BYTES`: a backup carries every
  site photo). An import is also capped at 50,000 rows (`MAX_IMPORT_ROWS`),
  one runs at a time, and a user may send 10 an hour, one after the other.
  With SQLite, other requests can wait for the database while a large one is
  written, up to about 10 seconds.
  While it arrives the document is a temporary file: `/tmp` must be writable,
  with room for one document per user importing at that moment, and a `/tmp`
  in memory counts as the container's memory. The largest import the defaults
  allow takes the process to about 400 MB; give the container 512 MB if
  people you don't know can import, and more if you raise the limits. A reverse
  proxy has a limit of its own — nginx's `client_max_body_size` is 1 MB by
  default — so set it to at least the import's, or restoring a backup stops
  at the proxy.
- **Compression**: the web app's files are sent gzipped to a browser that
  accepts it (the 2.4 MB entry script goes out as about 680 kB); the API's
  answers are not compressed. A reverse proxy that compresses too sees an
  already-encoded answer and leaves it as it is.

## PostgreSQL

SQLite is the default and is enough for a homelab. It has one writer: while
an import runs (seconds, for thousands of rows), the other writes wait for it,
up to 30 s, and are answered `503` with `Retry-After` past that; reads go on.
An instance shared by many people belongs on PostgreSQL. To use it, set
`DATABASE_URL` in `.env`:

```bash
DATABASE_URL=postgresql://ipmaze:change-me@db:5432/ipmaze
```

The repository's `docker-compose.yml` contains a commented-out `db` service
(PostgreSQL 17) with the matching settings: uncomment it, its volume, and the
`depends_on` shown there. The schema is created on first start. There is no
migration from SQLite to PostgreSQL: move the data with an
[export and import](#backup-and-restore).

## Upgrading

```bash
docker compose pull      # or: git pull && docker compose build
docker compose up -d
```

Database migrations run automatically at start-up, before the app answers any
request. Your data is in the volume and survives the new container. Pin a
release (`ghcr.io/amaze-labs/ipmaze:3.9.43`) instead of `latest` to choose
when to upgrade; the version in use is shown under the logo.

[Copy the database](#backup-and-restore) first: an older release doesn't start
on a database a newer one has upgraded, so going back means restoring that copy.

[Passkeys](authentication.md#passkeys) only add tables to the database: there
is nothing to do, and everybody signs in as before. They are offered once
[`PUBLIC_BASE_URL`](configuration.md#network-and-proxy) is the https address of
the app, with a domain name.

Release versions follow the commits: a feature bumps the minor number, a fix
the patch, a breaking change the major one.

## Backup and restore

Two independent ways, use both:

- **The database.** With SQLite, everything is one file in the volume. Copy
  it while the app is stopped:

  ```bash
  docker compose stop ipmaze
  docker compose cp ipmaze:/data/database.db ./ipmaze-$(date +%F).db
  docker compose start ipmaze
  ```

  To restore, write the file back with the app stopped, owned by the app's
  user (uid 1000) — `docker compose cp` would leave it owned by yours, and
  the app could no longer write. The volume is `<project>_ipmaze-data`, the
  project being the directory name; `docker volume ls` shows it:

  ```bash
  docker compose stop ipmaze
  docker run --rm -i -v myproject_ipmaze-data:/data alpine \
    sh -c 'cat > /data/database.db && chown 1000:1000 /data/database.db' < ipmaze-2026-01-31.db
  docker compose start ipmaze
  ```

  With PostgreSQL, use `pg_dump` and `pg_restore`.
- **A workspace export.** *Manage workspace → Backup* (or *Manage tenant →
  Backup*), in the workspace switcher, downloads the
  whole current workspace as a JSON file (`GET /api/export`). It contains no
  internal IDs, so it can be imported into another account, another
  instance, or from SQLite into PostgreSQL. Import **replaces** the current
  workspace in a single transaction: if anything in the file is invalid,
  nothing changes. A shared workspace has the same panel in its own
  settings.

An export holds everything the workspace records, Wi-Fi passwords included
(encrypted, if the workspace [encrypts them](authentication.md#encrypted-wi-fi-passwords)):
store it like a password.

## Encrypting the two-factor secrets

The secrets behind the [two-factor](authentication.md#two-factor-authentication)
codes are stored in clear text unless you give the app a key for them. With a
key, a copy of the database alone is not enough to make anybody's codes. It is
optional, and nobody has to set up two-factor again.

[Copy the database](#backup-and-restore), then, once:

```bash
echo "MFA_ENCRYPTION_KEYS=$(openssl rand -base64 32)" >> .env
docker compose up -d
```

The secrets already stored are encrypted at that start.

- **Keep a copy of the key, apart from the database's backups.** Together they
  protect nothing; without the key, a backup's two-factor secrets can't be read.
- **Backups made before the key** still hold the secrets in clear text: delete
  them when you no longer need them.
- **To replace the key**, write the new one first, `MFA_ENCRYPTION_KEYS=new,old`,
  and run `docker compose up -d`: every secret moves to the new key. Not
  `docker compose restart`, which doesn't read `.env` again. Before you remove
  the old key, check that the log of that start says `the first of 2 key(s)`
  and `0 not`:

  ```bash
  docker compose logs ipmaze | grep "Two-factor secrets" | tail -1
  ```

  Then remove it, `docker compose up -d` again, and keep it as long as you keep
  a backup made under it.
- **With several replicas**, update all of them to a release that knows this
  setting before you set the key. To replace it, roll out `old,new` first, then
  `new,old`, then `new`. While replicas with different keys run together, some
  authenticator codes are refused; recovery codes work, and nothing is lost.
- **Copies of the database's files** (a disk snapshot, not `pg_dump`) can still
  hold the clear text for a while: PostgreSQL keeps old rows until it vacuums.
  With SQLite outside the Docker image, run `VACUUM` once after setting the key.
- **To go back to a release without this setting**, restore a copy of the
  database from before the key. Removing the key alone doesn't decrypt anything.

If the key is missing or wrong, the app doesn't start, changes nothing, and its
last log lines name the id of the key it needs: put the key back. Only if it is
lost for good, turn two-factor off for the accounts it locked:

```bash
docker compose run --rm ipmaze python -m mfa reset-unreadable        # only counts them
docker compose run --rm ipmaze python -m mfa reset-unreadable --yes
```

Without Compose (Unraid and other container managers), stop the container and
run the same command in a new one, with the same version, the same variables
(`DATABASE_URL` too, with PostgreSQL) and the same `/data`:

```bash
docker run --rm -e SECRET_KEY=... -e MFA_ENCRYPTION_KEYS=... \
  -v /mnt/user/appdata/ipmaze/data:/data \
  ghcr.io/amaze-labs/ipmaze:latest python -m mfa reset-unreadable
```

They sign in with their password and can set two-factor up again, except where
the only passkey is lost or no longer works and there is no recovery code left:
[remove that passkey](authentication.md#letting-a-user-back-in) first, once the
app is running again. Nothing else depends on this key. If you no longer have
one, remove `MFA_ENCRYPTION_KEYS` or make a new one before starting the app.

## Health check and logs

- `GET /health` answers `{"status":"ok","db":true}`, or `503` when the
  database is unreachable. The image's `HEALTHCHECK` polls it every 30 s.
- Logs go to stdout, one line per record, with a request id that ties the
  access line to the messages of the same request:

  ```
  2026-05-17T12:34:56+0200 [INFO] ipmaze.users req=ab3f1c2d4e09: User logged in: alice
  ```

  `LOG_FORMAT=json` gives one JSON object per line for Loki, ELK or
  CloudWatch. An inbound `X-Request-ID` is reused and echoed back. The
  `LOG_*` variables in [Configuration](configuration.md#logging) set the
  levels; `LOG_ACCESS_ENABLED=false` drops the access log when the proxy
  already keeps one.

## Installing as an app

IPMaze is a Progressive Web App. On Android Chrome accept the "Add to Home
screen" prompt, on iOS Safari use *Share → Add to Home Screen*, on desktop
Chrome or Edge click the install icon in the address bar. The app then opens
in its own window. Updates install themselves the next time the app is in the
background.

### Reading it when the server is down

Off until you turn it on, in each browser where you want it: **Settings →
Offline**. The browser then keeps a copy of the workspace you are in: every
list and every page, refreshed after you sign in and then every 30 minutes
while IPMaze is open. Every page still asks the server first; only when the request fails
(IPMaze is stopped, or the network to it is down) does the page show the
saved copy, with a banner saying how old it is. It is read-only: changes need
the server. Other workspaces are kept only for the pages you opened in them.

With IPMaze open in several tabs of one browser, one of them refreshes the copy
for all. When the server is slow to answer, it is asked for one thing at a time:
a large workspace may take a few minutes. **Settings → Offline** says how old
the copy is and about how much space it takes.

The copy needs HTTPS (or `localhost`), like the app install itself, and holds
what the pages show, Wi-Fi passwords included. Signing out deletes it (it is
saved again at your next sign-in there), and so does an expired session the next time IPMaze answers.

## The map

Site maps use vector tiles from [OpenFreeMap](https://openfreemap.org/): no
API key, no account. The browser loads them from `tiles.openfreemap.org`, so a
client without Internet access sees the rest of the app but an empty map. The
`© OpenMapTiles © OpenStreetMap` credit in the corner is required by the data
licence and must stay.
