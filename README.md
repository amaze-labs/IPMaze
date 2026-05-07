# IPMaze

IPMaze is a small IPAM (IP Address Management) application that lets a user
catalogue physical sites, the networks deployed at each site (with VLAN, DHCP,
Wi-Fi metadata) and the hosts/interfaces inside those networks.

The repository contains two independent projects:

- **`backend/`** — REST API built with FastAPI + SQLModel + SQLite, JWT auth.
- **`frontend/`** — React + Vite + HeroUI single-page app (currently using mock data).

## Backend

### Requirements

- Python 3.10+
- [uv](https://docs.astral.sh/uv/) (fast Python package and project manager)

Install uv if you don't have it yet:

```bash
# Linux / macOS
curl -LsSf https://astral.sh/uv/install.sh | sh

# Windows (PowerShell)
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

### Setup

```bash
cd backend
uv sync                            # creates .venv and installs all dependencies

# Create your local environment file
cp .env.example .env
# Then edit .env and set SECRET_KEY (generation command is in the file)
```

The backend will refuse to start if `SECRET_KEY` is empty.

### Running

Development (auto-reload, debug, bound to 127.0.0.1):

```bash
cd backend
uv run fastapi dev main.py
```

Production-like (no reload, bound to 0.0.0.0):

```bash
cd backend
uv run fastapi run main.py
```

`uv run` automatically uses the project's `.venv`, so you don't need to
`source .venv/bin/activate` unless you prefer to. The `fastapi` CLI comes from
`fastapi[standard]`, which is already a dependency.

The API listens on `http://localhost:8000`. Interactive docs are available at
`http://localhost:8000/docs`.

### Useful uv commands

| Command                            | What it does                                         |
| ---------------------------------- | ---------------------------------------------------- |
| `uv sync`                          | Install/update deps from `pyproject.toml` + `uv.lock`. |
| `uv sync --group dev`              | Also install the `dev` group (pytest, httpx).        |
| `uv add <package>`                 | Add a runtime dependency.                            |
| `uv add --dev <package>`           | Add a dev dependency.                                |
| `uv remove <package>`              | Remove a dependency.                                 |
| `uv lock --upgrade`                | Refresh `uv.lock` to latest compatible versions.     |
| `uv run <command>`                 | Run a command inside the managed venv.               |

### Environment variables

| Variable                       | Required | Default                                                | Purpose                                            |
| ------------------------------ | -------- | ------------------------------------------------------ | -------------------------------------------------- |
| `SECRET_KEY`                   | yes      | —                                                      | HMAC secret used to sign JWT tokens.               |
| `ACCESS_TOKEN_EXPIRE_SECONDS`  | no       | `3600`                                                 | Lifetime of an access token.                       |
| `CORS_ALLOWED_ORIGINS`         | no       | `http://localhost:5173,http://localhost:3000`          | Comma-separated list of CORS origins.              |
| `DATABASE_FILE`                | no       | `database.db`                                          | SQLite filename (relative to the working dir).     |
| `LOG_LEVEL`                    | no       | `INFO`                                                 | Application log level (DEBUG, INFO, WARNING, ERROR).|
| `COOKIE_SECURE`                | no       | `false`                                                | Set the `Secure` flag on the auth cookie (must be `true` in HTTPS prod). |
| `COOKIE_SAMESITE`              | no       | `strict`                                               | SameSite policy for the auth cookie (`strict` / `lax` / `none`). |

### Project layout

```
backend/
├── main.py              # FastAPI app, CORS, lifespan, request log, exception handlers, /health
├── dependencies.py      # DB session, password hashing, JWT
├── models.py            # SQLModel tables + Pydantic Create/Read/Update schemas
├── logging_config.py    # Application logger configuration
├── routers/
│   ├── users.py         # /api/register, /api/login, /api/users/{id}, /api/users/me, password change, delete account
│   ├── sites.py         # CRUD on Site (delete cascades to networks + interfaces)
│   ├── wifis.py         # CRUD on Wifi (delete blocked if referenced by a network)
│   ├── networks.py      # CRUD on Network (delete cascades to interfaces)
│   ├── interfaces.py    # CRUD on Interface (IP must be inside the network subnet)
│   ├── hosts.py         # CRUD on Host (delete cascades to interfaces)
│   └── labels.py        # CRUD on Label (delete blocked if referenced by a host)
├── pyproject.toml       # uv project + dependencies
├── uv.lock              # generated by `uv sync`, commit this
└── .env.example
```

### Authentication flow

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
- `POST /api/users/me/password` — change your password (requires the old one).
- `DELETE /api/users/me` — delete your account; **cascades** to every site,
  network, interface, host, wifi and label you own. Cannot be undone.

### Health check

`GET /health` returns `{"status": "ok", "db": true}` (200) when the API is up
and the database is reachable. Returns `{"status": "degraded", "db": false}`
(503) if the DB is unreachable. No authentication required.

## Frontend

The frontend currently runs entirely on hard-coded mock data and is not yet
wired to the backend API. See `frontend/README.md` for the Vite/HeroUI setup.
