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

### Project layout

```
backend/
├── main.py              # FastAPI app, CORS middleware, lifespan, router wiring
├── dependencies.py      # DB session, password hashing, JWT
├── models.py            # SQLModel tables + Pydantic Create/Read/Update schemas
├── routers/
│   ├── users.py         # /api/register, /api/login, /api/users/{id}, /api/users/me
│   ├── sites.py         # CRUD on Site
│   ├── wifis.py         # CRUD on Wifi
│   ├── networks.py      # CRUD on Network
│   ├── interfaces.py    # CRUD on Interface
│   ├── hosts.py         # CRUD on Host
│   └── labels.py        # CRUD on Label
├── requirements.txt
└── .env.example
```

### Authentication flow

1. `POST /api/register` with `{username, password, full_name?}`.
2. `POST /api/login` returns `{access_token, token_type: "bearer"}`.
3. Send the token as `Authorization: Bearer <token>` on every other endpoint.

## Frontend

The frontend currently runs entirely on hard-coded mock data and is not yet
wired to the backend API. See `frontend/README.md` for the Vite/HeroUI setup.
