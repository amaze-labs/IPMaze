# IPMaze

IPMaze is a small **IPAM** (IP Address Management) application for homelabs and
small networks. It lets you catalogue:

- **Sites** — physical locations (with coordinates, public bandwidth, image)
- **Networks** — subnets (CIDR, gateway, DHCP scope, DNS list, VLAN)
- **Wi-Fi** — SSIDs (band, security, password) attachable to networks
- **Hosts** — physical or virtual machines (with multiple labels, description)
- **Interfaces** — IP/MAC addresses on a host inside a network (tagged or not)
- **VIPs** — virtual / floating IPs (one IP each: kube LoadBalancer,
  keepalived VRRP, Proxmox HA endpoint, anycast service…)
- **Clusters** — logical groupings of hosts and/or VIPs (Proxmox HA cluster,
  k8s nodes, VRRP pair, DB replica set). Independent of site/network: a
  cluster's members can live anywhere in the topology.
- **Labels** — reusable categories you attach to hosts

The repository contains two independent projects:

- **`backend/`** — REST API (FastAPI + SQLModel + SQLite, JWT/HttpOnly-cookie auth).
- **`frontend/`** — Single Page App (React + Vite + HeroUI + TanStack Query),
  PWA-ready.

A multi-stage `Dockerfile` and `docker-compose.yml` ship the whole stack as a
single image: the SPA is served by FastAPI on port 8000 (same-origin, no CORS
needed).

## Quick start (Docker)

The fastest way to get IPMaze running. The image bundles the backend and the
built SPA together, so you only need to expose port 8000.

### Prerequisites

- **Docker** 20.10+ with the **Compose plugin** (`docker compose`, not the
  legacy `docker-compose`).

### 1. Clone & enter the repo

```bash
git clone https://github.com/<your-account>/IPMaze.git
cd IPMaze
```

### 2. Create a `.env` with a secret

```bash
echo "SECRET_KEY=$(python -c 'import secrets; print(secrets.token_hex(32))')" > .env
```

If you don't have Python on the host, any 64-char hex string works — e.g.
`openssl rand -hex 32`.

### 3. Build & start

```bash
docker compose up -d --build
```

The first build takes a couple of minutes (npm install + uv sync + vite
build). Subsequent rebuilds are cached.

The app is now on `http://localhost:8000` — open it in a browser, register the
first user, and you're in. The interactive API docs live at
`http://localhost:8000/docs`.

### Where the data lives

The SQLite database is persisted in the named volume `ipmaze-data` (mounted at
`/data` inside the container). Inspect it with:

```bash
docker volume inspect ipmaze-data
```

To put the DB on a specific host path instead (e.g. a backed-up directory),
swap the volume declaration in `docker-compose.yml` for a bind mount — see
the comment at the bottom of that file.

### Updating

```bash
git pull
docker compose up -d --build
```

The volume is preserved across rebuilds, so your data stays put.

### Going behind a reverse proxy

If you front IPMaze with Caddy / Traefik / nginx on a real hostname:

1. Drop the `ports:` block from `docker-compose.yml` and attach the service to
   the reverse-proxy network instead.
2. Set `COOKIE_SECURE=true` in `.env` so the auth cookie is only sent over
   HTTPS.
3. If the frontend ends up on a different origin than the API, set
   `CORS_ALLOWED_ORIGINS` accordingly (not needed for same-origin deployments).

The container already trusts `X-Forwarded-*` headers
(`FORWARDED_ALLOW_IPS=*`), so the app sees real client IPs and the right
scheme out of the box.

## Quick start (local dev)

For working on the code itself. You need three terminals: one for the backend,
one for the frontend, and a free one for git. The setup runs entirely on
`localhost`, no Docker required.

### Prerequisites

- **Python 3.10+**
- **[uv](https://docs.astral.sh/uv/)** (fast Python package manager)
- **Node.js 22.12+** (or 20.19+) and **npm** — Vite 8 needs a recent Node

Install uv if you don't have it:

```bash
# Linux / macOS
curl -LsSf https://astral.sh/uv/install.sh | sh

# Windows (PowerShell)
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

### 1. Clone & enter the repo

```bash
git clone https://github.com/<your-account>/IPMaze.git
cd IPMaze
```

### 2. Start the backend

```bash
cd backend
uv sync                            # creates .venv and installs all dependencies
cp .env.example .env               # then edit .env and set SECRET_KEY
uv run fastapi dev main.py         # auto-reload, bound to 127.0.0.1:8000
```

The API listens on `http://localhost:8000`. Interactive docs at
`http://localhost:8000/docs`.

### 3. Start the frontend

In another terminal:

```bash
cd frontend
./start-dev.sh                     # checks Node/npm, probes the backend, installs deps
```

The script:

1. Verifies `node` / `npm` are on the `PATH`.
2. Probes `http://localhost:8000/health` and warns if the backend isn't up yet
   (the dev server still starts; API calls will fail until you launch it).
3. Runs `npm install` on first run.
4. Starts Vite on `http://localhost:5173`.

If you prefer the manual flow:

```bash
cd frontend
npm install                        # only the first time
npm run dev                        # Vite on http://localhost:5173
```

Open `http://localhost:5173` in your browser, register a user, log in, and
you're in.

## Backend reference

### Setup

```bash
cd backend
uv sync                            # uses pyproject.toml + uv.lock
cp .env.example .env               # then set SECRET_KEY
```

The backend refuses to start if `SECRET_KEY` is empty. Generate one with:

```bash
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

### Running

| Mode             | Command                              | Notes                                       |
| ---------------- | ------------------------------------ | ------------------------------------------- |
| Dev (auto-reload)| `uv run fastapi dev main.py`         | Bound to `127.0.0.1:8000`, debug logging.   |
| Production-like  | `uv run fastapi run main.py`         | No reload, bound to `0.0.0.0:8000`.         |

`uv run` automatically uses the project's `.venv`, so you don't need to
`source .venv/bin/activate` unless you prefer to.

### Useful uv commands

| Command                  | What it does                                           |
| ------------------------ | ------------------------------------------------------ |
| `uv sync`                | Install/update deps from `pyproject.toml` + `uv.lock`. |
| `uv sync --group dev`    | Also install the `dev` group (pytest, httpx).          |
| `uv add <package>`       | Add a runtime dependency.                              |
| `uv add --dev <package>` | Add a dev dependency.                                  |
| `uv remove <package>`    | Remove a dependency.                                   |
| `uv lock --upgrade`      | Refresh `uv.lock` to latest compatible versions.       |
| `uv run <command>`       | Run a command inside the managed venv.                 |

### Environment variables

| Variable                       | Required | Default                                        | Purpose                                                                       |
| ------------------------------ | -------- | ---------------------------------------------- | ----------------------------------------------------------------------------- |
| `SECRET_KEY`                   | yes      | —                                              | HMAC secret used to sign JWT tokens.                                          |
| `ACCESS_TOKEN_EXPIRE_SECONDS`  | no       | `3600`                                         | Lifetime of an access token.                                                  |
| `CORS_ALLOWED_ORIGINS`         | no       | `http://localhost:5173,http://localhost:3000`  | Comma-separated list of CORS origins.                                         |
| `DATABASE_FILE`                | no       | `database.db`                                  | SQLite filename (relative to the working dir).                                |
| `LOG_LEVEL`                    | no       | `INFO`                                         | Application log level (`DEBUG` / `INFO` / `WARNING` / `ERROR`).               |
| `COOKIE_SECURE`                | no       | `false`                                        | Set the `Secure` flag on the auth cookie (must be `true` in HTTPS prod).      |
| `COOKIE_SAMESITE`              | no       | `strict`                                       | SameSite policy for the auth cookie (`strict` / `lax` / `none`).              |
| `AUTH_MODE`                    | no       | `local`                                        | `local` for username/password, `oidc` for SSO. See [Authentication](#authentication). |

### Project layout

```
backend/
├── main.py              # FastAPI app, CORS, lifespan, request log, exception handlers, /health
├── dependencies.py      # DB session, password hashing, JWT (cookie + header dual auth)
├── models.py            # SQLModel tables + Pydantic Create/Read/Update schemas
├── logging_config.py    # Application logger configuration
├── routers/
│   ├── users.py         # /api/register, /api/login, /api/logout, /api/users/{id}, /api/users/me, password change, delete account, /api/auth/config
│   ├── auth_oidc.py     # /api/auth/oidc/login, /api/auth/oidc/callback (only mounted when AUTH_MODE=oidc)
│   ├── sites.py         # CRUD on Site (+ download_mbps / upload_mbps fields)
│   ├── wifis.py         # CRUD on Wifi (delete sets network.wifi_id to NULL)
│   ├── networks.py      # CRUD on Network (delete cascades to interfaces)
│   ├── interfaces.py    # CRUD on Interface (IP must be inside the network subnet)
│   ├── vips.py          # CRUD on Vip (one floating IP per record; same network-uniqueness as interfaces)
│   ├── hosts.py         # CRUD on Host (label_ids many-to-many; delete cascades to interfaces)
│   ├── clusters.py      # CRUD on Cluster (delete sets Host.cluster_id / Vip.cluster_id to NULL)
│   └── labels.py        # CRUD on Label (delete clears HostLabel rows)
├── pyproject.toml       # uv project + dependencies
├── uv.lock              # generated by `uv sync`, commit this
├── .env.example
└── ipmaze.postman_collection.json  # ready-to-import Postman collection
```

### Authentication flow

The auth subsystem has two top-level modes (`AUTH_MODE=local` or
`AUTH_MODE=oidc`); see [Authentication](#authentication) for the full
configuration. The rest of this section describes the local-mode flow.

The backend supports **two parallel auth channels**:

- **HttpOnly cookie** (primary, used by the SPA frontend):
  `POST /api/login` sets an `access_token` cookie on the response. The browser
  sends it automatically on every same-origin request. JavaScript cannot read
  it (immune to XSS). `POST /api/logout` clears it.
- **`Authorization: Bearer <token>` header** (kept for CLI users and the
  Swagger "Authorize" button): `POST /api/login` also returns the JWT in the
  response body, which can be pasted into the Authorize popup.

Both channels are accepted on every protected endpoint. The cookie takes
precedence when both are present.

Steps:

1. `POST /api/register` with `{username, password, full_name?}`.
2. `POST /api/login` with `{username, password}` — sets the cookie AND returns
   `{access_token, token_type: "bearer", username, detail}` in the body.
3. SPA: do nothing, the browser sends the cookie. CLI: send
   `Authorization: Bearer <token>` on every other endpoint.
4. `POST /api/logout` to clear the cookie.

### Account management endpoints

- `GET /api/users/me` — read your own profile.
- `PUT /api/users/{user_id}` — update profile (username, full_name, avatar).
- `POST /api/users/me/password` — change password (requires the old one).
- `DELETE /api/users/me` — delete your account; **cascades** to every site,
  network, interface, host, wifi and label you own. Cannot be undone.

### Export & Import (workspace backup)

`GET /api/export` returns a JSON document with every site, network, Wi-Fi,
host, interface and label the authenticated user owns. The document is tagged
`$schema: ipmaze-export-v1` and uses local references (`s_0`, `w_0`, `n_0`,
`l_0`, `h_0`) for relationships — **no real database UUIDs are exposed**. The
document can be saved as a backup file or moved between accounts.

`POST /api/import?replace=true` (default) wipes everything the user owns and
recreates it from the payload. Any `id`, `user_id`, `created_at` or
`updated_at` field present in the payload is silently ignored — identity
always comes from the JWT — so a file exported from one account cannot inject
records into another account when imported.

`POST /api/import?replace=false` only succeeds when the workspace is empty,
returning 409 otherwise.

Everything runs in a single transaction: validation errors (schema mismatch,
unresolved `_ref`, subnet violations, etc.) roll back without partial state.

In the SPA the feature lives under **Settings → Data**.

### Health check

`GET /health` returns `{"status": "ok", "db": true}` (200) when the API is up
and the database is reachable. Returns `{"status": "degraded", "db": false}`
(503) if the DB is unreachable. No authentication required.

### Postman / API testing

The backend folder ships with `ipmaze.postman_collection.json`. Import it into
Postman or Insomnia, then:

1. Run **Auth → Register** (or skip if the user already exists).
2. Run **Auth → Login** and copy the `access_token` from the response into the
   `token` collection variable.
3. Every other request will use `Authorization: Bearer {{token}}` automatically.

Path parameters (`siteId`, `networkId`, `hostId`, `labelId`, `wifiId`,
`interfaceId`) are also collection variables — set them once after a `Create`
and reuse them across requests.

## Authentication

IPMaze supports two mutually-exclusive authentication modes, selected at
startup via the `AUTH_MODE` environment variable:

- **`local`** *(default)* — username + password stored in the local SQLite
  DB. Anyone can register; nothing else is needed.
- **`oidc`** — federation to an external OpenID Connect provider
  (Authentik, Keycloak, Google, etc.) using the Authorization Code flow
  with PKCE.

The SPA hits `GET /api/auth/config` once on mount to discover which mode is
active and renders the matching login UI.

### Local mode (default)

Nothing to configure beyond `SECRET_KEY`. `POST /api/register` and
`POST /api/login` work as documented under
[Authentication flow](#authentication-flow), and the SPA shows the standard
username/password form.

### OIDC mode

Set `AUTH_MODE=oidc` and provide the four required variables. The backend
refuses to start with a clear error if any are missing.

| Variable                | Required | Default                  | Purpose                                                           |
| ----------------------- | -------- | ------------------------ | ----------------------------------------------------------------- |
| `OIDC_ISSUER`           | yes      | —                        | IdP base URL, no trailing slash. Discovery: `${ISSUER}/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID`        | yes      | —                        | Client ID registered with the IdP.                                |
| `OIDC_CLIENT_SECRET`    | yes      | —                        | Client secret. Treat as sensitive.                                |
| `OIDC_REDIRECT_URI`     | yes      | —                        | Full callback URL; **must** match the IdP registration exactly.   |
| `OIDC_SCOPES`           | no       | `openid email profile`   | Space-separated OAuth scopes.                                     |
| `OIDC_USERNAME_CLAIM`   | no       | `preferred_username`     | Claim used to derive `User.username`. Falls back to `preferred_username` → `email` → `sub`. |
| `OIDC_BUTTON_LABEL`     | no       | `Sign in with SSO`       | Text shown on the SPA's SSO button.                               |
| `OIDC_ALLOWED_EMAILS`   | no       | (empty = allow all)      | Comma-separated allowlist; users whose `email` claim isn't listed get a 403. |

When OIDC is on:

- `POST /api/register`, `POST /api/login`, `POST /api/users/me/password`
  return **403** with a "managed by your identity provider" message.
- `POST /api/logout` still works (just clears the cookie).
- The SPA hides the registration page and the change-password section in
  Settings, and the login page shows a single "Sign in with SSO" button.
- On first sign-in, a local `User` row is provisioned and tied to the IdP
  by the `sub` claim. A pre-existing local user with the same username is
  claimed (its `oidc_sub` is filled in); a username already linked to a
  **different** OIDC identity refuses the login.

The callback URL the IdP must point back to is:

```
${YOUR_HOSTNAME}/api/auth/oidc/callback
```

#### Example: Authentik

In Authentik, create an **OAuth2/OpenID Provider** + **Application** pointing
at `https://ipmaze.example.com/api/auth/oidc/callback`, then on the IPMaze
side:

```bash
AUTH_MODE=oidc
OIDC_ISSUER=https://authentik.example.com/application/o/ipmaze
OIDC_CLIENT_ID=ipmaze
OIDC_CLIENT_SECRET=<copied from Authentik>
OIDC_REDIRECT_URI=https://ipmaze.example.com/api/auth/oidc/callback
OIDC_BUTTON_LABEL="Sign in with Authentik"
```

#### Example: Keycloak

Register a confidential client in a realm:

```bash
AUTH_MODE=oidc
OIDC_ISSUER=https://keycloak.example.com/realms/homelab
OIDC_CLIENT_ID=ipmaze
OIDC_CLIENT_SECRET=<copied from Keycloak credentials tab>
OIDC_REDIRECT_URI=https://ipmaze.example.com/api/auth/oidc/callback
OIDC_BUTTON_LABEL="Sign in with Keycloak"
```

#### Example: Google

```bash
AUTH_MODE=oidc
OIDC_ISSUER=https://accounts.google.com
OIDC_CLIENT_ID=<from Google Cloud Console>
OIDC_CLIENT_SECRET=<from Google Cloud Console>
OIDC_REDIRECT_URI=https://ipmaze.example.com/api/auth/oidc/callback
OIDC_BUTTON_LABEL="Sign in with Google"
# Recommended unless you really want any Google account on the planet:
OIDC_ALLOWED_EMAILS=you@example.com,teammate@example.com
```

#### Notes

- State, nonce, and the PKCE `code_verifier` travel together in a single
  signed HttpOnly cookie (`oidc_state`, 10-min TTL). No server-side session
  store is needed.
- The IdP's JWKS is fetched once and cached for the process lifetime. A
  signing key rotation requires a backend restart (rotation cadence is
  measured in months, so this is fine for v1).
- Behind a reverse proxy, set `COOKIE_SECURE=true` so cookies are only sent
  over HTTPS.
- RP-initiated logout (`end_session_endpoint`) is **not** implemented —
  `POST /api/logout` only clears the local cookie, not the IdP session.

## Frontend reference

The SPA is built with **React 18 + Vite + TypeScript + HeroUI + Tailwind**.
State management uses **TanStack Query** for server state (no Redux).
Forms use **React Hook Form + Zod**. Maps use **Leaflet + react-leaflet**.

### Setup

```bash
cd frontend
npm install                        # only the first time
```

### Available scripts

| Script              | What it does                                                          |
| ------------------- | --------------------------------------------------------------------- |
| `npm run dev`       | Vite dev server on `http://localhost:5173`, with HMR.                 |
| `npm run build`     | Type-check (`tsc -b`) and produce a production bundle in `dist/`.     |
| `npm run preview`   | Serve the built bundle locally (sanity check before deploying).       |
| `npm run typecheck` | Run `tsc -b --noEmit` (no emit, just types).                          |
| `./start-dev.sh`    | Convenience launcher (probes backend, installs deps, runs `npm dev`). |

### Pointing the frontend at a non-default backend

By default the SPA expects the backend on `http://localhost:8000`. To override
this, create `frontend/.env` (already gitignored):

```bash
VITE_API_BASE_URL=http://192.168.1.50:8000
```

Restart `npm run dev` after changing it.

### Project layout (high level)

```
frontend/
├── src/
│   ├── api/              # API client (fetch wrapper) + Zod schemas + per-resource endpoints
│   ├── auth/             # AuthContext (login, logout, refresh)
│   ├── components/       # UI components grouped by domain (sites, networks, hosts, …)
│   ├── lib/              # Pure helpers (subnet parsing, formatters, clipboard)
│   ├── pages/            # Top-level pages (one per route)
│   ├── theme/            # ThemeContext (light/dark + persistence)
│   ├── styles/globals.css
│   ├── App.tsx           # Router + layout
│   └── main.tsx          # Bootstrap (HeroUIProvider, QueryClientProvider, AuthProvider, ThemeProvider)
├── public/               # Static assets served as-is
├── index.html
├── package.json
├── tailwind.config.js
├── tsconfig.json
└── vite.config.ts
```

### Resetting local dev state

The SQLite database lives at `backend/database.db`. To wipe everything (e.g.
after a schema change while there are no migrations yet):

```bash
rm backend/database.db
# next backend boot will recreate the schema from scratch
```

The frontend persists only the chosen theme (`localStorage` key `ipmaze.theme`).
Auth state lives entirely in the HttpOnly cookie set by the backend.

## Docker reference

### Image layout

The `Dockerfile` is a 3-stage build:

1. **`frontend-builder`** (`node:22-alpine`) — runs `npm ci` + `vite build` and
   produces the static SPA bundle in `/build/dist`.
2. **`backend-builder`** (`python:3.12-slim`) — installs `uv` and materialises
   the Python dependencies into `/opt/venv` using `uv sync --frozen --no-dev`.
3. **`runtime`** (`python:3.12-slim`) — copies the venv and the built SPA,
   runs as an unprivileged `app` user (uid 1000), exposes port 8000, and
   launches `fastapi run` with `--proxy-headers`.

The SPA is served by FastAPI itself via `StaticFiles` when `STATIC_DIR` is set
(the runtime stage sets it to `/app/static`). That means no nginx in front, no
CORS to configure, and a single image to ship.

`--workers 1` is pinned because the app uses SQLite — multiple workers would
contend on the single-writer DB lock. Switch to Postgres if you need to scale
horizontally.

### Compose environment variables

| Variable                       | Required | Default                       | Notes                                                            |
| ------------------------------ | -------- | ----------------------------- | ---------------------------------------------------------------- |
| `SECRET_KEY`                   | yes      | —                             | Compose refuses to start without it.                             |
| `ACCESS_TOKEN_EXPIRE_SECONDS`  | no       | `3600`                        | JWT lifetime.                                                    |
| `COOKIE_SECURE`                | no       | `false`                       | Flip to `true` once you're on HTTPS.                             |
| `COOKIE_SAMESITE`              | no       | `strict`                      | Use `lax` only if SPA and API live on different origins.         |
| `LOG_LEVEL`                    | no       | `INFO`                        | `DEBUG` / `INFO` / `WARNING` / `ERROR`.                          |
| `CORS_ALLOWED_ORIGINS`         | no       | (empty)                       | Empty is correct for same-origin. Set only when fronting off-host.|

The image bakes in two extras you can't override via compose without editing
the file:

- `DATABASE_FILE=/data/database.db` — point a volume at `/data` to persist.
- `FORWARDED_ALLOW_IPS=*` — trust `X-Forwarded-*` headers from any IP. Tighten
  to a CIDR list if your reverse proxy is on a known address.

### Building or running manually

If you want to skip Compose:

```bash
docker build -t ipmaze .

docker run -d --name ipmaze -p 8000:8000 \
  -e SECRET_KEY="$(python -c 'import secrets; print(secrets.token_hex(32))')" \
  -v $PWD/ipmaze-data:/data \
  ipmaze
```

The bind-mount path must be writable by uid 1000 (the `app` user inside the
container). If you hit a permission error on first boot, `chown -R 1000:1000
ipmaze-data` on the host.

### Health check

The container ships a `HEALTHCHECK` that hits `/health` every 30s. Use
`docker ps` to see status, or `docker inspect ipmaze` for the full log.

## License

Personal project. No license declared yet.
