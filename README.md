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
- The packages listed in `backend/requirements.txt`

### Setup

```bash
cd backend
python -m venv .venv
source .venv/bin/activate          # on Windows: .venv\Scripts\activate
pip install -r requirements.txt

# Create your local environment file
cp .env.example .env
# Then edit .env and set SECRET_KEY (generation command is in the file)
```

The backend will refuse to start if `SECRET_KEY` is empty.

### Running

```bash
cd backend
uvicorn main:app --reload
```

The API listens on `http://localhost:8000`. Interactive docs are available at
`http://localhost:8000/docs`.

### Environment variables

| Variable                       | Required | Default                                                | Purpose                                            |
| ------------------------------ | -------- | ------------------------------------------------------ | -------------------------------------------------- |
| `SECRET_KEY`                   | yes      | —                                                      | HMAC secret used to sign JWT tokens.               |
| `ACCESS_TOKEN_EXPIRE_SECONDS`  | no       | `3600`                                                 | Lifetime of an access token.                       |
| `CORS_ALLOWED_ORIGINS`         | no       | `http://localhost:5173,http://localhost:3000`          | Comma-separated list of CORS origins.              |
| `DATABASE_FILE`                | no       | `database.db`                                          | SQLite filename (relative to the working dir).     |
| `LOG_LEVEL`                    | no       | `INFO`                                                 | Application log level (DEBUG, INFO, WARNING, ERROR).|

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
├── requirements.txt
└── .env.example
```

### Authentication flow

1. `POST /api/register` with `{username, password, full_name?}`.
2. `POST /api/login` returns `{access_token, token_type: "bearer"}`.
3. Send the token as `Authorization: Bearer <token>` on every other endpoint.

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
