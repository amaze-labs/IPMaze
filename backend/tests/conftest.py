"""Shared pytest fixtures for the IPMaze backend.

Design:
  * Environment is pinned BEFORE `main` / `dependencies` are imported —
    both build their engine / auth config at import time from env, and
    `load_dotenv()` in dependencies.py would otherwise let a developer's
    backend/.env leak into the test run.
  * One temp SQLite file per test session. The app lifespan runs once
    (session-scoped `TestClient`) so the REAL Alembic chain is applied —
    every test therefore also exercises the migrations.
  * Isolation is by truncation: an autouse fixture empties every SQLModel
    table after each test (reverse dependency order, FK pragma on).
  * Every process has its own database, so the suite also runs in several
    (`pytest -n auto`, pytest-xdist): a test's name must be the same in each
    of them — nothing random in a `parametrize`.
  * `TestClient(app)` WITHOUT the context manager gives a fresh cookie jar
    per test (no lifespan re-run).
"""

from __future__ import annotations

import os
import pathlib
import tempfile
from typing import Any, Callable

import pytest

from env_secrets import SECRET_VARIABLES

# Every status a test sees must be declared in /openapi.json (#419).
pytest_plugins = ["tests.contract_guard"]

# ---------------------------------------------------------------------
# Environment — must precede any app import (see module docstring).
# ---------------------------------------------------------------------
_TMP_DIR = tempfile.mkdtemp(prefix="ipmaze-tests-")
os.environ["DATABASE_FILE"] = str(pathlib.Path(_TMP_DIR) / "test.db")
os.environ.pop("DATABASE_URL", None)
os.environ["SECRET_KEY"] = "ipmaze-test-secret-key-" + "0123456789abcdef" * 3
os.environ["AUTH_MODE"] = "local"
os.environ["COOKIE_SECURE"] = "false"
os.environ["COOKIE_SAMESITE"] = "lax"
os.environ["REGISTRATION_ENABLED"] = "true"
os.environ["EMAIL_REQUIRED"] = "false"
os.environ["ACCOUNT_DELETION_GRACE_DAYS"] = "0"
os.environ["PASSWORD_POLICY_ENABLED"] = "true"
os.environ["PASSWORD_BREACH_CHECK_ENABLED"] = "false"
# Tests log in many times per second; per-test opt-in via monkeypatch.
os.environ["RATE_LIMIT_ENABLED"] = "false"
os.environ["MFA_ENCRYPTION_KEYS"] = ""
os.environ["PASSKEY_DISABLED_ALGORITHMS"] = ""
for _name in SECRET_VARIABLES:
    os.environ[f"{_name}_FILE"] = ""
os.environ["LOG_ACCESS_ENABLED"] = "false"
os.environ["LOG_LEVEL"] = "WARNING"

from fastapi.testclient import TestClient  # noqa: E402

from dependencies import pwd_context  # noqa: E402

# Nearly every test signs in, and a hash at the real cost takes about 0.1 s
# (#673). Same algorithm, the least work; set before `routers.users` hashes
# its dummy password.
pwd_context.update(
    argon2__memory_cost=1024, argon2__time_cost=1, argon2__parallelism=1
)

# 28 chars — clears the NIST length-only policy (15) with room to spare.
PASSWORD = "correct horse battery staple"


@pytest.fixture(scope="session")
def app():
    from main import app as _app

    return _app


@pytest.fixture(scope="session")
def _server(app):
    """Runs the lifespan once: `alembic upgrade head` on the temp DB."""
    with TestClient(app) as c:
        yield c


@pytest.fixture(autouse=True)
def _clean_db(_server):
    """Empty every table after each test (schema + alembic_version stay)."""
    yield
    from sqlmodel import SQLModel

    from dependencies import engine

    with engine.begin() as conn:
        for table in reversed(SQLModel.metadata.sorted_tables):
            conn.execute(table.delete())


@pytest.fixture
def make_client(app, _server) -> Callable[[], TestClient]:
    """Factory: a client with its own cookie jar (no lifespan re-run)."""

    def _make() -> TestClient:
        return TestClient(app)

    return _make


@pytest.fixture
def client(make_client) -> TestClient:
    return make_client()


def register(client: TestClient, username: str, password: str = PASSWORD) -> None:
    r = client.post(
        "/api/register", json={"username": username, "password": password}
    )
    assert r.status_code == 200, r.text


def give_email(username: str, email: str, confirmed: bool = True) -> None:
    """Put an address on an account without the mail that confirms it (#614)."""
    from datetime import datetime, timezone

    from sqlmodel import Session, select

    from dependencies import engine
    from models import User

    with Session(engine) as s:
        user = s.exec(select(User).where(User.username == username)).one()
        user.email = email
        user.email_verified_at = datetime.now(timezone.utc) if confirmed else None
        s.add(user)
        s.commit()


def login(client: TestClient, username: str, password: str = PASSWORD) -> dict:
    r = client.post(
        "/api/login", json={"username": username, "password": password}
    )
    assert r.status_code == 200, r.text
    return r.json()


def prove_deletion(client: TestClient, password: str = PASSWORD) -> None:
    """Confirm the deletion of an account that has only a password (#681)."""
    r = client.post("/api/users/me/deletion/proof", json={"password": password})
    assert r.status_code == 200 and r.json()["next"] is None, r.text


def delete_account(client: TestClient, workspace_ids=(), password: str = PASSWORD):
    """Delete an account that has only a password, and with it the workspaces
    where nobody else is an owner: `workspace_ids` names them."""
    prove_deletion(client, password)
    return client.request(
        "DELETE", "/api/users/me", json={"workspace_ids": [str(i) for i in workspace_ids]}
    )


@pytest.fixture
def user_client(client) -> TestClient:
    """A client registered + logged in as `alice` (cookie session)."""
    register(client, "alice")
    login(client, "alice")
    return client


class Api:
    """Thin factory helpers over the public API. Every method asserts the
    create succeeded and returns the response JSON."""

    def __init__(self, client: TestClient):
        self.c = client

    def _post(self, path: str, json: dict[str, Any]) -> dict:
        r = self.c.post(path, json=json)
        # Creates answer 201, actions 200 — both are a successful POST here.
        assert r.status_code in (200, 201), f"{path}: {r.status_code} {r.text}"
        return r.json()

    def site(self, name: str = "Home", **kw) -> dict:
        return self._post(
            "/api/sites",
            {"name": name, "latitude": 45.0, "longitude": 9.0, **kw},
        )

    def network(self, site_id: str, subnet: str = "10.0.0.0/24", **kw) -> dict:
        return self._post(
            "/api/networks", {"site_id": site_id, "subnet": subnet, **kw}
        )

    def host(self, hostname: str = "pve1", **kw) -> dict:
        return self._post("/api/hosts", {"hostname": hostname, **kw})

    def interface(self, host_id: str, name: str, **kw) -> dict:
        return self._post("/api/interfaces", {"host_id": host_id, "name": name, **kw})

    def appliance(
        self, site_id: str, name: str = "sw1", kind: str = "switch",
        ports: int | None = 4,
    ) -> dict:
        body = {"site_id": site_id, "name": name, "kind": kind}
        if ports is not None:
            body["port_count"] = ports
        return self._post("/api/appliances", body)

    def bond(self, **kw) -> dict:
        return self._post("/api/bonds", kw)


@pytest.fixture
def api(user_client) -> Api:
    return Api(user_client)


def invite(admin_client: TestClient, tenant_id: str, identifier: str, role: str) -> dict:
    """Invite `identifier` into a workspace as its admin; asserts the 201."""
    r = admin_client.post(
        f"/api/tenants/{tenant_id}/invitations",
        json={"identifier": identifier, "role": role},
    )
    assert r.status_code == 201, r.text
    return r.json()


def join(
    admin_client: TestClient,
    member_client: TestClient,
    tenant_id: str,
    username: str,
    role: str,
) -> None:
    """Invite `username` as the workspace admin and accept in the app as
    the (logged-in) member. The role "owner" is an admin an owner then names
    (#738): no invitation makes one."""
    invite(admin_client, tenant_id, username, "admin" if role == "owner" else role)
    rows = member_client.get("/api/invitations").json()
    row = next(r for r in rows if r["tenant_id"] == tenant_id)
    r = member_client.post(f"/api/invitations/{row['id']}/accept")
    assert r.status_code == 200, r.text
    if role == "owner":
        me = member_client.get("/api/users/me").json()["id"]
        r = admin_client.put(f"/api/tenants/{tenant_id}/owners/{me}")
        assert r.status_code == 200, r.text
