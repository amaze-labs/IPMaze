# IPMaze

IPMaze is a self-hosted **IPAM** (IP Address Management) app for homelabs
and small networks. It catalogues sites, networks, Wi-Fi SSIDs, hosts
(physical + virtual), interfaces, VIPs, clusters, labels and site-to-site
VPNs.

**Stack:** FastAPI + SQLModel + SQLite (Alembic migrations) on the backend;
React + Vite + HeroUI + TanStack Query on the frontend. Auth via HttpOnly
cookie session (JWT) for the SPA, plus optional static `ipmz_` Bearer
tokens for scripts and the speedtest agent. The SPA ships inside the same
Docker image as the API (same-origin, no CORS).

## Quick start (Docker)

Recommended. Single image bundling API + built SPA on port 8000.

**Prerequisites:** Docker 20.10+ with the Compose plugin.

```bash
git clone https://github.com/IPMaze/IPMaze.git
cd IPMaze

# 1. Generate a secret
echo "SECRET_KEY=$(python -c 'import secrets; print(secrets.token_hex(32))')" > .env

# 2. Build & start
docker compose up -d --build
```

Open `http://localhost:8000`, register the first user, you're in. Interactive
API docs at `/docs`.

Registration is open by default, which is what makes that first account
possible. If you close it with `REGISTRATION_ENABLED=false` before creating
one, there is no CLI or seed to fall back on — reopen it, register, then
close it again.

- **Data:** SQLite lives in the named volume `ipmaze-data` (mounted at
  `/data` in the container). Swap for a host bind mount in
  `docker-compose.yml` to pin it to a specific path.
- **Update:** `git pull && docker compose up -d --build`. The volume
  survives rebuilds, so your data stays put. Alembic runs at startup and
  applies any pending schema migration before the API accepts requests.

### Behind a reverse proxy

- Drop the `ports:` block in `docker-compose.yml` and attach the `ipmaze`
  service to your reverse-proxy network instead.
- Set `COOKIE_SECURE=true` once you're on HTTPS.
- Set `CORS_ALLOWED_ORIGINS` **only** if the SPA is served from a different
  origin than the API (same-origin setups don't need it).

The image already trusts `X-Forwarded-*` headers (`FORWARDED_ALLOW_IPS=*`),
so the app sees real client IPs and the right scheme out of the box.

### Deployment hardening

For any deployment reachable from the public internet IPMaze **expects**
a reverse proxy (Caddy / Traefik / nginx) or an edge service
(Cloudflare, BunkerWeb, …) in front. Below, what IPMaze handles itself
and what it leaves to that layer:

- **TLS termination.** IPMaze itself serves plain HTTP on `:8000`. Flip
  `COOKIE_SECURE=true` once HTTPS is wired so the session cookie carries
  the `Secure` flag.
- **Rate limiting.** IPMaze *does* throttle the auth-sensitive
  endpoints in-process, on by default (`RATE_LIMIT_ENABLED=true`):
  login at 5/min per client IP **and** 5/min per username (so a spray
  distributed across IPs against one account is still capped), register
  at 3/min per IP, and invalid `ipmz_` tokens at 20/min per IP before
  `verify_jwt` starts answering 429 instead of 401. Over-limit requests
  get `429` with a `Retry-After` header. Password verification is argon2
  on top of that (~50–200 ms per attempt).

  The buckets live in process memory, so they reset on restart and are
  not shared across replicas. A proxy-level limit — optionally paired
  with fail2ban watching the access log — is still worth adding as a
  second layer, and is the only option if you run more than one
  instance. `/api/auth/oidc/callback` is *not* rate-limited in-process;
  cover it at the proxy if your IdP doesn't.
- **Security headers.** IPMaze emits these from the application layer
  already: `Content-Security-Policy` (baseline policy, toggle with
  `CSP_ENABLED`), `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`,
  `Referrer-Policy: strict-origin-when-cross-origin`,
  `Permissions-Policy` with camera / microphone / geolocation disabled,
  and `Strict-Transport-Security`
  **only** when `COOKIE_SECURE=true` (emitting HSTS on a plain-HTTP lab
  instance would pin browsers to an https:// origin that doesn't
  exist).

  Each one is set with `setdefault`, so anything your proxy already
  sends wins and nothing is duplicated. You only need to configure them
  at the proxy if you want values other than the defaults — a starting
  set:

  ```
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Content-Security-Policy: default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'
  ```

  HeroUI injects inline styles at runtime, so a `style-src` strict
  enough to drop `'unsafe-inline'` will break the SPA. The other
  directives can usually be tightened further.

  If you override the CSP at the proxy, keep the basemap's origins or
  the map goes blank: `img-src` and `connect-src` both need
  `https://tiles.openfreemap.org`, and MapLibre's render workers need
  `worker-src 'self' blob:`. See [Map basemap](#map-basemap).

  `Referrer-Policy: same-origin` is safe for IPMaze itself but strips the
  `Referer` on every cross-origin request, which some tile providers
  reject. `strict-origin-when-cross-origin` sends only scheme+host, never
  the path or query.
- **Network exposure.** Drop the `ports: 8000:8000` block from
  `docker-compose.yml` once the proxy is on the same docker network —
  the container shouldn't be reachable from `0.0.0.0` once the proxy
  fronts it.

### CI / releases

Every push to `main` is a release (`.github/workflows/release.yml`). The
version is computed from the latest semver tag and the commit subjects
after it — `type!:` bumps the major, `feat:` the minor, anything else the
patch — and all five images are published under it and under `latest`:

    ghcr.io/<owner>/ipmaze:<version>
    ghcr.io/<owner>/ipmaze-speedtest:<version>
    ghcr.io/<owner>/ipmaze-netbird:<version>
    ghcr.io/<owner>/ipmaze-omada:<version>
    ghcr.io/<owner>/ipmaze-mazedns:<version>

An image is rebuilt only when something that ends up in it changed since
the previous release; otherwise the previous release's image is retagged,
so the five always share a version. The git tag (`1.2.3`, no `v`) is
pushed last, once every image is published. The API image bakes the
version into `APP_VERSION` (sidebar tag, `GET /api/version`).

Test builds stay manual: "Build test image" and one workflow per
integration publish `ipmaze:dev`, `ipmaze-speedtest:dev`,
`ipmaze-netbird:dev`, `ipmaze-omada:dev` and `ipmaze-mazedns:dev` from any
branch, each with its own cache scope so the builds don't fight each other.

Every build and release workflow fans out across a matrix: one `linux/amd64` job on
`ubuntu-latest` and one `linux/arm64` job on GitHub's native
`ubuntu-24.04-arm` runner. Each job pushes by digest; a final
`merge` job uses `docker buildx imagetools create` to combine them
into a multi-arch manifest list and apply the tag.
No QEMU.

Trigger them from the Actions tab → "Run workflow". The previous
untagged digest is deleted after each run to stay within the free
storage tier. The API image carries `APP_VERSION=test-<short-sha>`
so the running container exposes the commit it was built from via
`/api/version` and in the sidebar.

## Quick start (local dev)

Use this when working on the code itself.

**Prerequisites:** [uv](https://docs.astral.sh/uv/) for Python deps and
**Node.js 22.12+ (or 20.19+)** — Vite 8 won't run on older Node.

```bash
# Backend (terminal 1)
cd backend
uv sync                                  # installs deps in .venv
cp .env.example .env                     # then fill SECRET_KEY
uv run fastapi dev main.py               # http://localhost:8000

# Frontend (terminal 2)
cd frontend
npm install                              # only the first time
npm run dev                              # http://localhost:5173
```

Other commands you'll need: `npm run build` (production bundle),
`npm run typecheck` (TS only). On the backend side `uv add <pkg>` /
`uv remove <pkg>` manage dependencies; `uv run alembic revision
--autogenerate -m "..."` produces a new migration from model changes.

To reset local state: `rm backend/database.db` and restart — Alembic
recreates the schema from `models.py`.

**Workspace data:** *Settings → Data* in the SPA exports / imports a JSON
file containing the authenticated user's entire workspace (no real IDs,
tagged `$schema: ipmaze-export-v1`). Safe to share or move between
accounts.

**API documentation:** the backend auto-generates an OpenAPI 3.x spec from
the code. Two entry points:
- Interactive UI: `http://localhost:8000/docs` (Swagger UI). When you're
  logged into the SPA in the same browser, Swagger picks up the
  same-origin cookie automatically — no manual step. For other accounts
  or scripted exploration, click *Authorize* and paste a static `ipmz_`
  token minted from *Settings → API token*.
- Raw spec for import: `http://localhost:8000/openapi.json` — importable
  into Bruno, Insomnia, Postman, Hoppscotch, or any other HTTP client.

## Configuration

All variables below are read at startup. Defaults are friendly to local
development; tighten the ones called out under *Notes* for production.

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `SECRET_KEY` | **yes** | — | HMAC secret used to sign JWTs and the OIDC state cookie. Generate with `python -c 'import secrets; print(secrets.token_hex(32))'`. The app refuses to boot when empty. |
| `ACCESS_TOKEN_EXPIRE_SECONDS` | no | `3600` | JWT lifetime in seconds. With sliding sessions enabled (default) this is an **inactivity timeout**: every authenticated request past the 50% mark of the token lifetime triggers a fresh cookie. Set to e.g. `2592000` (30 days) for long-lived sessions that only expire after real inactivity. |
| `SESSION_SLIDING_ENABLED` | no | `true` | When `true`, every cookie-authenticated request refreshes the `access_token` cookie if more than half its lifetime has elapsed. Set to `false` for fixed-lifetime sessions (re-login required at exact expiry). |
| `CORS_ALLOWED_ORIGINS` | no | `http://localhost:5173,http://localhost:3000` | Comma-separated allowlist. Leave empty when the SPA is served by FastAPI (same-origin). |
| `DATABASE_URL` | no | empty (→ SQLite) | Full SQLAlchemy database URL. Empty (default) uses SQLite at `DATABASE_FILE`. Set to a PostgreSQL URL to use Postgres instead — a bare `postgresql://` scheme is normalised to `postgresql+psycopg://` (psycopg 3). No SQLite→PG data migration is provided; a PG instance starts from an empty DB. |
| `DATABASE_FILE` | no | `database.db` (local) / `/data/database.db` (Docker) | SQLite file path. **SQLite only** — ignored when `DATABASE_URL` is set. |
| `LOG_LEVEL` | no | `INFO` | Level of the `ipmaze.*` application logger. `DEBUG` / `INFO` / `WARNING` / `ERROR`. |
| `LOG_FORMAT` | no | `text` | Output format. `text` (human-readable, one line per record) or `json` (one JSON object per record, for Loki/ELK/CloudWatch). |
| `LOG_ACCESS_ENABLED` | no | `true` | Set to `false` behind a reverse proxy that already logs HTTP traffic to silence the per-request access log line. |
| `LOG_UVICORN_LEVEL` | no | `INFO` | Level for `uvicorn` / `uvicorn.error` server logs. `uvicorn.access` is always silenced when `LOG_ACCESS_ENABLED=true` (the in-app middleware logs requests instead). |
| `LOG_THIRD_PARTY_LEVEL` | no | `WARNING` | Level cap for noisy third parties (`sqlalchemy.engine`, `httpx`, `httpcore`, `passlib`, `python_multipart`, `urllib3`). |
| `COOKIE_SECURE` | no | `false` | Sets the `Secure` flag on the auth cookie. Must be `true` on HTTPS. |
| `COOKIE_SAMESITE` | no | `strict` | `strict` / `lax` / `none`. Use `lax` only when the SPA and API live on different origins. |
| `AUTH_MODE` | no | `local` | `local` (username/password) or `oidc` (SSO). Mutually exclusive. |
| `REGISTRATION_ENABLED` | no | `true` | Gates `POST /api/register`. Set `false` to close public sign-up: the SPA replaces the form with a "contact your administrator" notice and the endpoint returns 403 regardless. **There is no other way to create a local user** — on a fresh instance leave it `true`, register the first account, then set it to `false` and restart. Always `false` in effect when `AUTH_MODE=oidc` (the IdP owns provisioning). |
| `RATE_LIMIT_ENABLED` | no | `true` | In-process throttling on login (5/min per IP and per username), register (3/min per IP) and invalid `ipmz_` tokens (20/min per IP). Over-limit requests get 429 + `Retry-After`. Buckets are per-process and reset on restart. Set `false` only when a proxy already throttles these paths. |
| `DOCS_ENABLED` | no | `true` | Serves Swagger UI at `/docs`, ReDoc at `/redoc` and the schema at `/openapi.json`. Set `false` for public exposure to remove all three endpoints entirely (not merely hide them). |
| `CSP_ENABLED` | no | `true` | Emits the baseline `Content-Security-Policy` (see *Deployment hardening*). Set `false` only to debug a policy violation or to serve extra third-party assets — the other security headers are unaffected. |
| `MAX_BODY_BYTES` | no | `2097152` (2 MB) | Request bodies above this get 413, for both declared `Content-Length` and chunked transfers. Raise it if an export with many site images fails to import. |
| `AUDIT_RETENTION_DAYS` | no | `90` | Days of audit history kept. Pruning is opportunistic — roughly 1 insert in 50 also triggers a delete — so retention is enforced without paying a DELETE on every audited request. |
| `PASSWORD_POLICY_ENABLED` | no | `true` | NIST SP 800-63B Rev 4 length-only check (min 15 chars, no composition rules). Set `false` to disable in dev/lab. |
| `PASSWORD_BREACH_CHECK_ENABLED` | no | `false` | Screen new passwords against HaveIBeenPwned (k-anonymity). Requires outbound HTTPS to api.pwnedpasswords.com. Fails open on network errors. |
| `SMTP_HOST` | no | empty | Turns on **password recovery** for local users ("Forgot password?" on the login page, `POST /api/auth/password-reset/{request,confirm}`). Unset = the feature is off and the endpoints answer 404. Local users get a 30-minute, single-use reset link by email; a reset logs out every other session; MFA stays enrolled. The request endpoint never reveals whether an account exists. |
| `SMTP_PORT` | no | `587` | SMTP port. |
| `SMTP_USERNAME` / `SMTP_PASSWORD` | no | empty | SMTP credentials, if the relay needs them. |
| `SMTP_STARTTLS` | no | `true` | Upgrade the connection with STARTTLS (the usual choice on 587). |
| `SMTP_SSL` | no | `false` | Implicit TLS from the first byte (port 465). Set `SMTP_STARTTLS=false` alongside. |
| `SMTP_FROM` | no | `IPMaze <noreply@$SMTP_HOST>` | Sender address. Most relays require one they know — set it. |
| `PUBLIC_BASE_URL` | no | request origin | Where the SPA lives, for links in emails (`https://ipmaze.example.com`). Set it when the app sits behind a proxy that doesn't forward `X-Forwarded-Host/Proto`. |
| `APP_VERSION` | no | empty | Image version returned by `GET /api/version` and shown in the sidebar under the brand. Baked in via the Dockerfile `ARG`. Empty in dev → the SPA hides the tag. |
| `UI_NAV_LINKS` | no | empty | Extra links at the bottom of the sidebar, for whatever sits next to IPMaze: entries `Label\|href[\|icon]` separated by `;`, e.g. `Grafana\|https://grafana.lan\|activity;Wiki\|/wiki\|book-open`. `href` is an absolute path on this origin or an http(s) URL (external ones open in a new tab). `icon` is optional, one of `activity`, `bar-chart-3`, `book-open`, `credit-card`, `globe`, `home`, `layout-dashboard`, `life-buoy`, `link`, `shield`, `terminal` — anything else gets a generic link icon. Max 20 links, labels cut at 40 characters. Served by `GET /api/ui/links` (authenticated). |
| `OIDC_ISSUER` | when oidc | — | IdP base URL, no trailing slash. Discovery: `${ISSUER}/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID` | when oidc | — | Client ID registered with the IdP. |
| `OIDC_CLIENT_SECRET` | when oidc | — | Client secret. Sensitive — keep out of git. |
| `OIDC_REDIRECT_URI` | when oidc | — | Full callback URL. **Must** match the IdP registration: `${HOSTNAME}/api/auth/oidc/callback`. |
| `OIDC_SCOPES` | no | `openid email profile` | Space-separated. |
| `OIDC_USERNAME_CLAIM` | no | `preferred_username` | Fallback chain: configured claim → `preferred_username` → `email` → `sub`. |
| `OIDC_BUTTON_LABEL` | no | `Sign in with SSO` | Label rendered on the SPA's SSO button. |
| `OIDC_PROFILE_EDITING_ENABLED` | no | `true` | When `true`, OIDC users may edit username, display name, email and avatar in Settings. Set `false` to make those fields read-only and managed by your organization. |
| `OIDC_ALLOWED_EMAILS` | no | empty (allow all) | Comma-separated allowlist; users whose `email` claim isn't listed get 403. |
| `OIDC_LINK_LOCAL_BY_USERNAME` | no | `false` | When `true`, an OIDC identity whose username matches an existing local account (with no `oidc_sub`) claims that account, inheriting all its sites / networks / tokens. Off by default because anyone who controls a matching username at the IdP could take the account over; the default instead provisions a fresh user with an 8-hex suffix. Every link made under this flag is written to the audit log as `oidc.account_linked`. |
| `OIDC_STATE_TTL_SECONDS` | no | `600` | TTL of the `oidc_state` cookie that carries state / nonce / PKCE verifier across the IdP round-trip. Bump it if MFA prompts at your IdP are slow. |

**Compose extras:** `docker-compose.yml` loads `.env` via `env_file`,
so every variable you set there reaches the container; the in-code
defaults (`os.getenv("X", "default")` in Python, plus the ENV block in
the Dockerfile) cover everything you leave unset. The only
compose-level check is on `SECRET_KEY` — `docker compose up` aborts
before the container starts if it's missing. Toggling configuration
is an `.env` edit + `docker compose up -d`, no rebuild. The image
also bakes `STATIC_DIR=/app/static` (SPA mount point) and
`FORWARDED_ALLOW_IPS=*` (uvicorn trusts proxy headers from any IP).

### Authentication modes

- **`local`** *(default)* — `POST /api/register` + `POST /api/login` work
  as expected. The SPA shows the standard username/password form. The
  password policy (above) gates registration and password changes, and
  `REGISTRATION_ENABLED=false` closes sign-up entirely — mind the
  bootstrap order, since registration is the only way to create the
  first account.
- **`oidc`** — `register` / `login` / change-password return 403; the SPA
  swaps the form for a single SSO button and hides the change-password
  section in Settings. Profile fields in Settings are editable by default,
  or become read-only when `OIDC_PROFILE_EDITING_ENABLED=false`. When the
  flag is false, username / display name / email are refreshed from the
  IdP on login.
  If no custom avatar is uploaded, the SPA falls back to Gravatar using the
  stored email address. On first sign-in a local `User` row is provisioned
  and tied to the IdP by the `sub` claim. A pre-existing local user with the
  same username gets claimed (its `oidc_sub` is filled in); a username
  already linked to a different OIDC identity refuses the login.

OIDC example for Authentik:

```bash
AUTH_MODE=oidc
OIDC_ISSUER=https://authentik.example.com/application/o/ipmaze
OIDC_CLIENT_ID=ipmaze
OIDC_CLIENT_SECRET=<from Authentik>
OIDC_REDIRECT_URI=https://ipmaze.example.com/api/auth/oidc/callback
OIDC_BUTTON_LABEL="Sign in with Authentik"
OIDC_PROFILE_EDITING_ENABLED=true
```

Same pattern for Keycloak (`OIDC_ISSUER=https://keycloak.example.com/realms/<realm>`)
or Google (`OIDC_ISSUER=https://accounts.google.com`) — only the issuer
URL and the credentials change. For Google, set `OIDC_ALLOWED_EMAILS`
unless you intend to accept any Google account on the planet.

### Sessions

The SPA logs in by hitting `POST /api/login`, which sets an HttpOnly
`access_token` cookie carrying a short-lived JWT. The cookie is the
**only** way to obtain a session; the login response no longer returns
the token in its body and `Authorization: Bearer <jwt>` is no longer
accepted (the endpoint returns 401 with an explanatory message). Use a
static `ipmz_` token for any non-browser client.

Sessions slide by default: every authenticated request past the 50%
mark of `ACCESS_TOKEN_EXPIRE_SECONDS` triggers a fresh `Set-Cookie`
with a new `exp`. `ACCESS_TOKEN_EXPIRE_SECONDS` therefore behaves as an
inactivity timeout — an active user is never logged out mid-session;
an idle one expires at the cookie's original `exp`. Turn this off
with `SESSION_SLIDING_ENABLED=false` for fixed-lifetime sessions.

Example: 30-day inactivity timeout for a homelab:

```bash
ACCESS_TOKEN_EXPIRE_SECONDS=2592000
SESSION_SLIDING_ENABLED=true
```

### Two-factor authentication (local mode)

Any local user can add a second sign-in step from **Settings → Account →
Two-factor authentication**: scan a QR code with an authenticator app
(Google Authenticator, Authy, 1Password, Bitwarden — anything that speaks
TOTP, RFC 6238), confirm one code, and save the ten one-time **recovery
codes** shown once. From then on `POST /api/login` answers
`{"mfa_required": true}` without a session and sets a 5-minute
`mfa_pending` cookie (HttpOnly, `Path=/api/login`); the SPA asks for the
6-digit code — or a recovery code — and completes the sign-in through
`POST /api/login/mfa`. Codes are single-use (a TOTP can't be replayed
within its window, a recovery code is consumed), the code step is limited
to 5 attempts/min per IP and per user, and every step is in the audit log
(`auth.login.mfa_pending`, `auth.login.mfa_failed`, `auth.mfa.*`).

Turning it on drops every other session of that account; turning it off
or regenerating recovery codes needs the password and/or a current code.
It is per-user and opt-in — there is no instance-wide switch and no
environment variable. Things to know:

- **Static `ipmz_` API tokens bypass MFA** by design: they're for scripts
  and the speedtest agent and never carry a session. Revoke the token in
  Settings if that isn't what you want.
- Under `AUTH_MODE=oidc` the identity provider owns MFA; IPMaze's own
  two-factor settings are disabled (403).
- The TOTP secret is stored in cleartext (same posture as the API token);
  recovery codes are stored hashed. If a user loses both the
  authenticator and the recovery codes, clear the `mfa_*` columns on their
  `user` row from a database shell.

### Static API tokens

A user can mint a personal static Bearer token from *Settings → API
token* and paste it into scripts, cron, CI, or the speedtest agent.
The token is prefixed `ipmz_` so `verify_jwt` resolves it via a
direct DB lookup instead of JWT decoding, and it has no expiry —
revoke or rotate it from the same panel. Static tokens are the
**only** form of `Authorization: Bearer` accepted; opaque JWTs in
the header are rejected with a 401. They stay valid in either
`AUTH_MODE`.

### Ansible inventory and ssh_config

The hosts carrying one label, as files built from the inventory (also
downloadable from the label's page). Only hosts with a static address
are listed, by their first one (overlay networks skipped); names follow
the MazeDNS rule, and a name that can't be used is listed in a `#`
comment. An unknown label is a 404, so `curl -f` never writes an empty
file:

```bash
curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -G \
  --data-urlencode label=ssh https://ipmaze.example.com/api/inventory/ssh-config \
  -o ~/.ssh/ipmaze.conf.new && mv ~/.ssh/ipmaze.conf.new ~/.ssh/ipmaze.conf
# ~/.ssh/config: `Include ipmaze.conf` first, then your own `Host *` (User, Port…)

curl -fsS -H "Authorization: Bearer $IPMAZE_TOKEN" -G \
  --data-urlencode label=ansible https://ipmaze.example.com/api/inventory/ansible -o inventory.yml
```

The Ansible inventory sets `ansible_host` and groups each host by
`site_*`, `cluster_*`, `label_*` (its other labels), `role_*` and
`physical` / `virtual`.

## Operations

- **Health:** `GET /health` returns `{"status":"ok","db":true}` on a
  healthy boot, `503` when SQLite is unreachable. The Docker
  `HEALTHCHECK` polls this endpoint every 30s.
- **Migrations:** the FastAPI lifespan runs `alembic upgrade head` before
  serving requests, so a `docker compose up -d` after a schema-changing
  release "just works". To generate a new migration from changes to
  `backend/models.py`:

  ```bash
  cd backend
  uv run alembic revision --autogenerate -m "<description>"
  # inspect the file in alembic/versions/ before committing
  uv run alembic upgrade head
  ```

  SQLite uses `render_as_batch=True`: Alembic rebuilds tables for every
  `ALTER`, which is expected.
- **Versioning:** the Docker image can carry a baked-in version via
  the `APP_VERSION` build ARG → ENV. The sidebar renders it under the
  brand. In local dev `APP_VERSION` is unset → `/api/version` returns
  `null` → the tag is hidden. To bake a specific version into a
  build:

  ```bash
  APP_VERSION=v1.2.3 docker compose build
  ```

  To override at runtime without rebuilding:

  ```bash
  docker run -e APP_VERSION=v1.2.3 ipmaze:latest
  ```

## Logging

Every backend channel — the application code, uvicorn, sqlalchemy,
httpx — flows through a single text formatter producing lines like:

    2026-05-17T12:34:56+0200 [INFO] ipmaze.users req=ab3f1c2d4e09: User logged in: alice

Sub-loggers are created via `get_logger("<name>")` from
`logging_config.py`. Their parent `ipmaze` logger handles formatting,
output to stdout, and isolation from the root logger.

The middleware in `main.py` emits one access log line per request and
honors an inbound `X-Request-ID` header (slugified, max 64 chars,
fallback to a random 12-hex id). The same id is echoed in the
response header and stamped on every log record produced while the
request is being handled, via a `contextvars.ContextVar`. So a single
HTTP call surfaces in the log with a consistent `req=…` across app
log, error trace, and access line.

Set `LOG_FORMAT=json` to switch the formatter to one JSON object per
record (keys: `ts`, `level`, `logger`, `request_id`, `message`, plus
`exc_type` / `exc_message` / `traceback` for tracebacks). Stdlib only,
no `python-json-logger`. Pipe directly to Loki / ELK / CloudWatch.

Tune verbosity per channel with `LOG_LEVEL` (app), `LOG_UVICORN_LEVEL`
(server), `LOG_THIRD_PARTY_LEVEL` (sqlalchemy / httpx / passlib /
multipart / urllib3). Disable the access log middleware entirely
with `LOG_ACCESS_ENABLED=false` when a reverse proxy already covers it.

## Speedtest agent

A companion Docker container (`ipmaze-speedtest`) measures Site bandwidth and
egress public IP on a schedule, then reports back to the API. Full
documentation, env reference and deployment instructions live in
[`integrations/speedtest/README.md`](integrations/speedtest/README.md).

For sites that only need their egress public IP tracked (no bandwidth
measurement), a lightweight Kubernetes CronJob example lives in
[`deploy/k8s/cronjob-public-ip.yaml`](deploy/k8s/cronjob-public-ip.yaml).

## Project layout

Backend (`backend/`):

- `main.py` — FastAPI app, lifespan with migrations, exception handlers,
  request log, SPA fallback when `STATIC_DIR` is set.
- `dependencies.py` — DB engine, JWT/cookie helpers, `auth_config`,
  password policy.
- `models.py` — SQLModel tables + Pydantic Create/Read/Update schemas.
- `routers/` — one module per resource plus `users.py` (auth + API
  token) and `auth_oidc.py` (only mounted when `AUTH_MODE=oidc`).
- `alembic/` — migration scripts; `alembic.ini` next to the package.

Frontend (`frontend/src/`):

- `api/` — fetch wrapper + per-resource endpoint modules + Zod schemas.
- `auth/` — `AuthContext`, route guard, password-policy helper.
- `pages/` — top-level routes (one file per page).
- `components/` — UI grouped by domain (`sites/`, `networks/`, …) plus
  `common/` for shared primitives and `layout/` for the shell.

## Map basemap

Site coordinates are rendered by a Leaflet `MiniMap` whose basemap comes
from [OpenFreeMap](https://openfreemap.org/) — MapLibre vector tiles,
no API key, no rate-limit signup, commercial use allowed. The theme
picks the style at render time:

| Theme | Style URL |
| --- | --- |
| light | `https://tiles.openfreemap.org/styles/positron` |
| dark  | `https://tiles.openfreemap.org/styles/dark` |

Tiles, glyphs, sprites and the Natural Earth raster underlay are all
served from `tiles.openfreemap.org`, which is why that host appears in
both `img-src` and `connect-src` of the baseline CSP. MapLibre also
spawns its render workers from `blob:` URLs, hence `worker-src 'self'
blob:`.

**Attribution is mandatory.** The map renders a static
`© OpenMapTiles © OpenStreetMap` credit in the bottom-right corner
(`MiniMap.tsx`); Leaflet's and MapLibre's own attribution controls are
disabled so it can't be panned out of view. Do not remove it — the
underlying ODbL data and the OpenMapTiles schema both require the
credit. Linking back to OpenFreeMap is optional.

Styles are pinned in `frontend/src/components/map/MiniMap.tsx`; the
Leaflet↔MapLibre bridge lives in `MapLibreTileLayer.tsx`.

## PWA / Install

IPMaze is an installable PWA. On **Android Chrome** an "Add to Home
screen" prompt appears after a few seconds; on **iOS Safari** use
Share → "Add to Home Screen"; on **desktop Chrome / Edge** the install
icon shows up in the omnibox. Once installed the app opens
full-screen with the manifest icon, no browser chrome. Icons are
regenerated from `frontend/public/logo.svg` via
`npm run generate-pwa-assets`.

## License

Personal project. No license declared yet.
