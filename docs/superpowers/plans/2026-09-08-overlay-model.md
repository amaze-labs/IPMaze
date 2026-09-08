# Overlay Model (core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a provider-agnostic overlay model to the IPMaze backend — three tables, a CRUD router, topology edges and export/import — so that mesh/hub-and-spoke networks and their site-to-site flow can be recorded by hand or by any integration.

**Architecture:** Three new tables (`overlay`, `overlay_member`, `overlay_route`) sit as a thin graph over existing rows: a member points at a `Host`, an exactly-matched advertised subnet points at a `Network`. Everything interesting — redundancy state, subnet containment, site-to-site edges — is derived at read time in `topology.py`, never stored. Core validates invariants and stores resolved facts; it never knows a vendor's names, API or conventions.

**Tech Stack:** Python 3.10+, FastAPI, SQLModel/SQLAlchemy, Alembic (SQLite batch mode), pytest via `backend/tests/conftest.py`, uv.

**Spec:** `docs/superpowers/specs/2026-09-08-overlay-model-design.md`

## Global Constraints

These apply to every task. Violating one is a review rejection regardless of whether the task's own tests pass.

- **Provider-agnostic (spec D8).** No `if provider == "..."` anywhere in `backend/`. `provider` is a free string with no allowlist. No vendor name (`netbird`, `tailscale`, `wt0`, …) appears in any code path — only in comments and test fixtures as examples.
- **Every protected query filters by scope.** Use `scope_list(...)` for collections and `scoped_get(...)` for single rows and every cross-resource reference. Out-of-scope UUIDs answer **404**, never 403.
- **Ownership columns come from `owner_fields(ctx)`** plus `tenant_id=ctx.tenant_id`. Never set `user_id` by hand.
- **`require_write(ctx)` on every mutating endpoint.** Never on a GET.
- **Creates answer `201`** (`status_code=201` on the `@router.post`); everything else answers `200`. `backend/tests/test_status_codes.py` pins the exact set — update it in the same task that adds a create.
- **Never change `verify_jwt`'s return shape** (`{"user_id", "username"}`).
- **Migration rules:** SQLite batch mode; FK constraints named `fk_<table>_<col>_<reftable>`; `import db_types` at the top of the revision (the template omits it and every new table here has `UtcDateTime` columns); partial indexes need both `sqlite_where` and `postgresql_where`. `uv run alembic check` must report "No new upgrade operations detected" when done.
- **Commit style:** conventional commits, ending with the trailer
  `Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>`.
  Work on the current branch. **Never push.**
- **Run tests with:** `cd backend && uv run pytest` (add `--group dev` to `uv sync` first if the venv is fresh).

## File Structure

| File | Responsibility |
|---|---|
| `backend/models.py` (modify) | The three tables + their `Base`/`Create`/`Read`/`Update` schemas and value constants. Appended as one new section after the `SiteVpn` block. |
| `backend/alembic/versions/<rev>_add_overlay_tables.py` (create) | One revision creating the three tables. |
| `backend/routers/overlays.py` (create) | CRUD for all three resources. The only file that writes overlay rows. |
| `backend/main.py` (modify) | Mount the router. |
| `backend/routers/topology.py` (modify) | Overlay node, three edge kinds, and the host-site derivation fix. |
| `backend/routers/transfer.py` (modify) | Export/import of the three collections. |
| `backend/tests/test_overlays.py` (create) | Everything about overlays: model validation, CRUD, scope, topology, round-trip. |
| `backend/tests/test_status_codes.py` (modify) | Add the three new creates. |

---

### Task 1: Models and migration

**Files:**
- Modify: `backend/models.py` — add constants near `ALLOWED_HOST_KINDS` (line ~55) and a new section after the `SiteVpnUpdate` class (ends line ~1778, immediately before the `NETWORK APPLIANCE` banner comment)
- Create: `backend/alembic/versions/<generated>_add_overlay_tables.py`
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: existing `NAME_MAX=120`, `DESCRIPTION_MAX=500`, `IP_MAX=45`, `SUBNET_MAX=49`, `_now_utc`, `UtcDateTime`, `_normalize_ipv4`, `_normalize_ipv4_subnet`.
- Produces: `Overlay`, `OverlayBase`, `OverlayCreate`, `OverlayRead`, `OverlayUpdate`, `OverlayMember`, `OverlayMemberBase`, `OverlayMemberCreate`, `OverlayMemberRead`, `OverlayMemberUpdate`, `OverlayRoute`, `OverlayRouteBase`, `OverlayRouteCreate`, `OverlayRouteRead`, `OverlayRouteUpdate`, and the constants `ALLOWED_OVERLAY_TOPOLOGIES`, `OVERLAY_TOPOLOGY_DEFAULT`, `ALLOWED_OVERLAY_MEMBER_KINDS`, `OVERLAY_MEMBER_KIND_DEFAULT`.

- [ ] **Step 1: Write the failing model-validation tests**

Create `backend/tests/test_overlays.py`:

```python
"""Overlay model, CRUD, topology and transfer.

The overlay tables are provider-agnostic on purpose (spec D8): the tests
below use `netbird` / `wireguard` as *fixture data only*. Any test that
would only pass for a particular provider string is a bug in the design.
"""

import pytest
from pydantic import ValidationError

from models import OverlayBase, OverlayMemberBase, OverlayRouteBase


# ---------------------------------------------------------------------
# Model-level validation (no HTTP, no database)
# ---------------------------------------------------------------------

def test_overlay_topology_must_be_known():
    assert OverlayBase(name="m", provider="netbird", topology="mesh").topology == "mesh"
    assert OverlayBase(name="m", provider="ipsec", topology="hub_spoke").topology == "hub_spoke"
    with pytest.raises(ValidationError):
        OverlayBase(name="m", provider="netbird", topology="star")


def test_overlay_topology_defaults_to_mesh():
    assert OverlayBase(name="m", provider="wireguard").topology == "mesh"


def test_overlay_provider_is_free_form():
    """D8: a provider nobody has written an integration for is still valid."""
    o = OverlayBase(name="m", provider="something-nobody-planned-for")
    assert o.provider == "something-nobody-planned-for"


def test_overlay_subnet_is_normalised_when_present():
    assert OverlayBase(name="m", provider="p", subnet="100.64.0.5/10").subnet == "100.64.0.0/10"
    assert OverlayBase(name="m", provider="p").subnet is None
    with pytest.raises(ValidationError):
        OverlayBase(name="m", provider="p", subnet="not-a-cidr")


def test_member_kind_must_be_known_and_defaults_to_unknown():
    assert OverlayMemberBase(name="nas").kind == "unknown"
    assert OverlayMemberBase(name="nas", kind="server").kind == "server"
    assert OverlayMemberBase(name="phone", kind="user_device").kind == "user_device"
    with pytest.raises(ValidationError):
        OverlayMemberBase(name="phone", kind="handset")


def test_member_overlay_ip_is_normalised():
    assert OverlayMemberBase(name="nas", overlay_ip="100.64.0.1").overlay_ip == "100.64.0.1"
    with pytest.raises(ValidationError):
        OverlayMemberBase(name="nas", overlay_ip="999.1.1.1")


def test_route_subnet_is_normalised():
    r = OverlayRouteBase(subnet="10.10.5.7/16")
    assert r.subnet == "10.10.0.0/16"
    with pytest.raises(ValidationError):
        OverlayRouteBase(subnet="nonsense")


def test_route_metric_bounds():
    assert OverlayRouteBase(subnet="10.10.0.0/16").metric == 9999
    assert OverlayRouteBase(subnet="10.10.0.0/16", metric=1).metric == 1
    with pytest.raises(ValidationError):
        OverlayRouteBase(subnet="10.10.0.0/16", metric=0)
    with pytest.raises(ValidationError):
        OverlayRouteBase(subnet="10.10.0.0/16", metric=10000)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_overlays.py -v`
Expected: FAIL — `ImportError: cannot import name 'OverlayBase' from 'models'`

- [ ] **Step 3: Add the constants to `backend/models.py`**

Immediately after the `ALLOWED_HOST_KINDS` / `HOST_KIND_DEFAULT` block (line ~55-56):

```python
# Overlay shape. `mesh` = any-to-any (every WireGuard-derived overlay);
# `hub_spoke` = members reach each other only through a router (classic
# IPsec branch networks). It is a CLOSED set because topology.py branches
# on it when deriving site-to-site edges.
OVERLAY_TOPOLOGY_MESH = "mesh"
OVERLAY_TOPOLOGY_HUB_SPOKE = "hub_spoke"
ALLOWED_OVERLAY_TOPOLOGIES = {OVERLAY_TOPOLOGY_MESH, OVERLAY_TOPOLOGY_HUB_SPOKE}
OVERLAY_TOPOLOGY_DEFAULT = OVERLAY_TOPOLOGY_MESH

# What a node in an overlay IS, so servers and personal devices can be told
# apart. `server` = infrastructure, normally already a Host; `user_device` =
# a laptop/phone that joins the overlay without entering the inventory;
# `unknown` = the control plane cannot tell, or nobody said. NOT a vendor
# taxonomy — an integration maps its own notion onto these three.
OVERLAY_MEMBER_KIND_SERVER = "server"
OVERLAY_MEMBER_KIND_USER_DEVICE = "user_device"
OVERLAY_MEMBER_KIND_UNKNOWN = "unknown"
ALLOWED_OVERLAY_MEMBER_KINDS = {
    OVERLAY_MEMBER_KIND_SERVER,
    OVERLAY_MEMBER_KIND_USER_DEVICE,
    OVERLAY_MEMBER_KIND_UNKNOWN,
}
OVERLAY_MEMBER_KIND_DEFAULT = OVERLAY_MEMBER_KIND_UNKNOWN
```

- [ ] **Step 4: Add the three tables to `backend/models.py`**

Insert after the `SiteVpnUpdate` class and before the `NETWORK APPLIANCE` banner comment:

```python
# =====================================================================
# OVERLAY — a virtual network laid over the physical one (WireGuard,
# Tailscale, NetBird, ZeroTier, an IPsec hub-and-spoke, an SD-WAN...).
#
# Deliberately provider-agnostic: `provider` is a free string and NOTHING
# in the backend branches on it. An overlay records three things — the
# overlay itself, the nodes in it (members), and which nodes advertise
# which subnets for which Site (routes). Everything derived from those
# (redundancy state, subnet containment, site-to-site edges) is computed
# at read time in routers/topology.py and never stored.
#
# Design: docs/superpowers/specs/2026-09-08-overlay-model-design.md
# =====================================================================

class OverlayBase(SQLModel):
    name: str = Field(max_length=NAME_MAX)
    # Free string by design (D8). An allowlist here would have to be
    # extended in core for every new technology — exactly the coupling
    # this model exists to avoid.
    provider: str = Field(max_length=32)
    # CLOSED set, unlike `provider`: topology.py branches on it.
    topology: str = Field(default=OVERLAY_TOPOLOGY_DEFAULT, max_length=16)
    description: Optional[str] = Field(default=None, max_length=DESCRIPTION_MAX)
    # The overlay's own address range. Informational — it exists so the UI
    # can label the overlay; it is not required to match anything.
    subnet: Optional[str] = Field(default=None, max_length=SUBNET_MAX)
    external_source: Optional[str] = Field(
        default=None, max_length=32, index=True
    )
    external_id: Optional[str] = Field(default=None, max_length=128)

    @field_validator("topology")
    @classmethod
    def _validate_topology(cls, v):
        if v not in ALLOWED_OVERLAY_TOPOLOGIES:
            raise ValueError(
                f"topology must be one of {sorted(ALLOWED_OVERLAY_TOPOLOGIES)}"
            )
        return v

    @field_validator("subnet")
    @classmethod
    def _validate_subnet(cls, v):
        if v is None or (isinstance(v, str) and not v.strip()):
            return None
        try:
            return _normalize_ipv4_subnet(v)
        except ValueError:
            raise ValueError("Must be a valid IPv4 CIDR")


class Overlay(OverlayBase, table=True):
    __table_args__ = (
        Index(
            "uq_overlay_personal_name", "user_id", "name",
            unique=True, sqlite_where=text("tenant_id IS NULL"),
            postgresql_where=text("tenant_id IS NULL"),
        ),
        Index(
            "uq_overlay_tenant_name", "tenant_id", "name",
            unique=True, sqlite_where=text("tenant_id IS NOT NULL"),
            postgresql_where=text("tenant_id IS NOT NULL"),
        ),
        Index("ix_overlay_external", "external_source", "external_id"),
    )
    id: UUID = Field(default_factory=uuid4, primary_key=True)
    # The Network carrying member addresses, when the operator models the
    # overlay's range at all. SET NULL: deleting that Network must not take
    # the overlay with it. topology.py also reads this to keep an overlay
    # Network out of a host's Site derivation (D11).
    network_id: Optional[UUID] = Field(
        default=None, foreign_key="network.id", index=True, ondelete="SET NULL"
    )
    user_id: Optional[UUID] = Field(
        default=None, foreign_key="user.id", index=True, ondelete="CASCADE"
    )
    tenant_id: Optional[UUID] = Field(
        default=None, foreign_key="tenant.id", index=True, ondelete="CASCADE"
    )
    created_by_token_id: Optional[UUID] = Field(
        default=None, foreign_key="tenant_token.id", index=True, ondelete="SET NULL"
    )
    created_at: datetime = Field(default_factory=_now_utc, nullable=False, sa_type=UtcDateTime)
    updated_at: datetime = Field(default_factory=_now_utc, nullable=False, sa_type=UtcDateTime)


class OverlayCreate(OverlayBase):
    network_id: Optional[UUID] = None


class OverlayRead(OverlayBase):
    id: UUID
    network_id: Optional[UUID] = None
    user_id: Optional[UUID] = None
    tenant_id: Optional[UUID] = None
    created_by_token_id: Optional[UUID] = None
    created_at: datetime
    updated_at: datetime


class OverlayUpdate(SQLModel):
    name: Optional[str] = Field(default=None, max_length=NAME_MAX)
    provider: Optional[str] = Field(default=None, max_length=32)
    topology: Optional[str] = Field(default=None, max_length=16)
    description: Optional[str] = Field(default=None, max_length=DESCRIPTION_MAX)
    subnet: Optional[str] = Field(default=None, max_length=SUBNET_MAX)
    network_id: Optional[UUID] = None
    external_source: Optional[str] = Field(default=None, max_length=32)
    external_id: Optional[str] = Field(default=None, max_length=128)

    @field_validator("topology")
    @classmethod
    def _validate_topology(cls, v):
        if v is None:
            return v
        if v not in ALLOWED_OVERLAY_TOPOLOGIES:
            raise ValueError(
                f"topology must be one of {sorted(ALLOWED_OVERLAY_TOPOLOGIES)}"
            )
        return v

    @field_validator("subnet")
    @classmethod
    def _validate_subnet(cls, v):
        if v is None or (isinstance(v, str) and not v.strip()):
            return None
        try:
            return _normalize_ipv4_subnet(v)
        except ValueError:
            raise ValueError("Must be a valid IPv4 CIDR")


class OverlayMemberBase(SQLModel):
    name: str = Field(max_length=NAME_MAX)
    kind: str = Field(default=OVERLAY_MEMBER_KIND_DEFAULT, max_length=16)
    # The node's address IN the overlay. Only legal when the overlay owns no
    # Network — when it does, the address lives on a normal Interface there
    # and this stays NULL (enforced in routers/overlays.py). Informational
    # either way: never unique-checked, never feeds next-ip.
    overlay_ip: Optional[str] = Field(default=None, max_length=IP_MAX)
    is_router: bool = False
    connected: bool = False
    last_seen: Optional[datetime] = Field(default=None, sa_type=UtcDateTime)
    client_version: Optional[str] = Field(default=None, max_length=32)
    external_source: Optional[str] = Field(
        default=None, max_length=32, index=True
    )
    external_id: Optional[str] = Field(default=None, max_length=128)

    @field_validator("kind")
    @classmethod
    def _validate_kind(cls, v):
        if v not in ALLOWED_OVERLAY_MEMBER_KINDS:
            raise ValueError(
                f"kind must be one of {sorted(ALLOWED_OVERLAY_MEMBER_KINDS)}"
            )
        return v

    @field_validator("overlay_ip")
    @classmethod
    def _validate_overlay_ip(cls, v):
        if v is None or (isinstance(v, str) and not v.strip()):
            return None
        try:
            return _normalize_ipv4(v)
        except ValueError:
            raise ValueError("Must be a valid IPv4 address")


class OverlayMember(OverlayMemberBase, table=True):
    __tablename__ = "overlay_member"
    __table_args__ = (
        # PARTIAL: a Host joins a given overlay once, while any number of
        # hostless members (personal devices) coexist in it.
        Index(
            "uq_overlay_member_host", "overlay_id", "host_id",
            unique=True, sqlite_where=text("host_id IS NOT NULL"),
            postgresql_where=text("host_id IS NOT NULL"),
        ),
        Index("ix_overlay_member_external", "external_source", "external_id"),
    )
    id: UUID = Field(default_factory=uuid4, primary_key=True)
    overlay_id: UUID = Field(
        foreign_key="overlay.id", index=True, ondelete="CASCADE"
    )
    # NULLABLE (D12): a laptop or phone is a node in the overlay without
    # being infrastructure. A member WITH a host inherits its Site.
    host_id: Optional[UUID] = Field(
        default=None, foreign_key="host.id", index=True, ondelete="CASCADE"
    )
    user_id: Optional[UUID] = Field(
        default=None, foreign_key="user.id", index=True, ondelete="CASCADE"
    )
    tenant_id: Optional[UUID] = Field(
        default=None, foreign_key="tenant.id", index=True, ondelete="CASCADE"
    )
    created_by_token_id: Optional[UUID] = Field(
        default=None, foreign_key="tenant_token.id", index=True, ondelete="SET NULL"
    )
    created_at: datetime = Field(default_factory=_now_utc, nullable=False, sa_type=UtcDateTime)
    updated_at: datetime = Field(default_factory=_now_utc, nullable=False, sa_type=UtcDateTime)


class OverlayMemberCreate(OverlayMemberBase):
    host_id: Optional[UUID] = None


class OverlayMemberRead(OverlayMemberBase):
    id: UUID
    overlay_id: UUID
    host_id: Optional[UUID] = None
    user_id: Optional[UUID] = None
    tenant_id: Optional[UUID] = None
    created_by_token_id: Optional[UUID] = None
    created_at: datetime
    updated_at: datetime


class OverlayMemberUpdate(SQLModel):
    name: Optional[str] = Field(default=None, max_length=NAME_MAX)
    kind: Optional[str] = Field(default=None, max_length=16)
    host_id: Optional[UUID] = None
    overlay_ip: Optional[str] = Field(default=None, max_length=IP_MAX)
    is_router: Optional[bool] = None
    connected: Optional[bool] = None
    last_seen: Optional[datetime] = None
    client_version: Optional[str] = Field(default=None, max_length=32)
    external_source: Optional[str] = Field(default=None, max_length=32)
    external_id: Optional[str] = Field(default=None, max_length=128)

    @field_validator("kind")
    @classmethod
    def _validate_kind(cls, v):
        if v is None:
            return v
        if v not in ALLOWED_OVERLAY_MEMBER_KINDS:
            raise ValueError(
                f"kind must be one of {sorted(ALLOWED_OVERLAY_MEMBER_KINDS)}"
            )
        return v

    @field_validator("overlay_ip")
    @classmethod
    def _validate_overlay_ip(cls, v):
        if v is None or (isinstance(v, str) and not v.strip()):
            return None
        try:
            return _normalize_ipv4(v)
        except ValueError:
            raise ValueError("Must be a valid IPv4 address")


class OverlayRouteBase(SQLModel):
    # The advertised CIDR. Usually a SITE SUPERNET (10.10.0.0/16) that
    # contains several IPMaze Networks rather than equalling one — which is
    # why this is a string and `network_id` is optional (D5).
    subnet: str = Field(max_length=SUBNET_MAX)
    metric: int = Field(default=9999)
    masquerade: bool = True
    enabled: bool = True
    external_source: Optional[str] = Field(
        default=None, max_length=32, index=True
    )
    external_id: Optional[str] = Field(default=None, max_length=128)

    @field_validator("subnet")
    @classmethod
    def _validate_subnet(cls, v: str) -> str:
        try:
            return _normalize_ipv4_subnet(v)
        except ValueError:
            raise ValueError("Must be a valid IPv4 CIDR")

    @field_validator("metric")
    @classmethod
    def _validate_metric(cls, v: int) -> int:
        if not 1 <= v <= 9999:
            raise ValueError("metric must be between 1 and 9999")
        return v


class OverlayRoute(OverlayRouteBase, table=True):
    __tablename__ = "overlay_route"
    __table_args__ = (
        # One row per (subnet, advertising member). Several members
        # advertising the SAME subnet is not a conflict — it is redundancy,
        # and the set of such rows is what topology.py collapses into one
        # edge with an up/degraded/down state (D7).
        UniqueConstraint(
            "overlay_id", "subnet", "router_member_id",
            name="uq_overlay_route",
        ),
        Index("ix_overlay_route_external", "external_source", "external_id"),
    )
    id: UUID = Field(default_factory=uuid4, primary_key=True)
    overlay_id: UUID = Field(
        foreign_key="overlay.id", index=True, ondelete="CASCADE"
    )
    # Where the advertised subnet physically lives. Required: it is what
    # makes the site-to-site view possible. Resolving a control plane's
    # location label to this UUID is the integration's job, never core's.
    site_id: UUID = Field(
        foreign_key="site.id", index=True, ondelete="CASCADE"
    )
    # Set ONLY when an in-scope Network at `site_id` has exactly this CIDR.
    # A supernet leaves it NULL and is matched to real networks by
    # containment at read time.
    network_id: Optional[UUID] = Field(
        default=None, foreign_key="network.id", index=True, ondelete="SET NULL"
    )
    router_member_id: UUID = Field(
        foreign_key="overlay_member.id", index=True, ondelete="CASCADE"
    )
    user_id: Optional[UUID] = Field(
        default=None, foreign_key="user.id", index=True, ondelete="CASCADE"
    )
    tenant_id: Optional[UUID] = Field(
        default=None, foreign_key="tenant.id", index=True, ondelete="CASCADE"
    )
    created_by_token_id: Optional[UUID] = Field(
        default=None, foreign_key="tenant_token.id", index=True, ondelete="SET NULL"
    )
    created_at: datetime = Field(default_factory=_now_utc, nullable=False, sa_type=UtcDateTime)
    updated_at: datetime = Field(default_factory=_now_utc, nullable=False, sa_type=UtcDateTime)


class OverlayRouteCreate(OverlayRouteBase):
    site_id: UUID
    router_member_id: UUID
    network_id: Optional[UUID] = None


class OverlayRouteRead(OverlayRouteBase):
    id: UUID
    overlay_id: UUID
    site_id: UUID
    network_id: Optional[UUID] = None
    router_member_id: UUID
    user_id: Optional[UUID] = None
    tenant_id: Optional[UUID] = None
    created_by_token_id: Optional[UUID] = None
    created_at: datetime
    updated_at: datetime


class OverlayRouteUpdate(SQLModel):
    subnet: Optional[str] = Field(default=None, max_length=SUBNET_MAX)
    site_id: Optional[UUID] = None
    network_id: Optional[UUID] = None
    router_member_id: Optional[UUID] = None
    metric: Optional[int] = None
    masquerade: Optional[bool] = None
    enabled: Optional[bool] = None
    external_source: Optional[str] = Field(default=None, max_length=32)
    external_id: Optional[str] = Field(default=None, max_length=128)

    @field_validator("subnet")
    @classmethod
    def _validate_subnet(cls, v):
        if v is None:
            return v
        try:
            return _normalize_ipv4_subnet(v)
        except ValueError:
            raise ValueError("Must be a valid IPv4 CIDR")

    @field_validator("metric")
    @classmethod
    def _validate_metric(cls, v):
        if v is None:
            return v
        if not 1 <= v <= 9999:
            raise ValueError("metric must be between 1 and 9999")
        return v
```

- [ ] **Step 5: Run the model tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_overlays.py -v`
Expected: PASS (11 tests)

- [ ] **Step 6: Generate the migration**

```bash
cd backend
rm -f /tmp/overlay-scratch.db
DATABASE_FILE=/tmp/overlay-scratch.db SECRET_KEY=0123456789abcdef0123456789abcdef \
  uv run alembic upgrade head
DATABASE_FILE=/tmp/overlay-scratch.db SECRET_KEY=0123456789abcdef0123456789abcdef \
  uv run alembic revision --autogenerate -m "add overlay tables"
```

- [ ] **Step 7: Review and fix the generated revision by hand**

Open the new file in `backend/alembic/versions/` and confirm all of:

1. `import db_types` is present near the top (the template does not add it, and `created_at` / `updated_at` / `last_seen` are `db_types.UtcDateTime`).
2. Every `sa.ForeignKeyConstraint` has an explicit `name=` following `fk_<table>_<col>_<reftable>`, e.g.:

```python
sa.ForeignKeyConstraint(
    ["router_member_id"], ["overlay_member.id"],
    name="fk_overlay_route_router_member_id_overlay_member",
    ondelete="CASCADE",
),
```

3. `uq_overlay_member_host` carries `sqlite_where=sa.text("host_id IS NOT NULL")` and `postgresql_where=sa.text("host_id IS NOT NULL")`. Autogenerate frequently drops partial predicates — add them if missing.
4. `downgrade()` drops the three tables in reverse dependency order: `overlay_route`, `overlay_member`, `overlay`.

- [ ] **Step 8: Verify the migration is complete**

```bash
cd backend
rm -f /tmp/overlay-scratch.db
DATABASE_FILE=/tmp/overlay-scratch.db SECRET_KEY=0123456789abcdef0123456789abcdef \
  uv run alembic upgrade head
DATABASE_FILE=/tmp/overlay-scratch.db SECRET_KEY=0123456789abcdef0123456789abcdef \
  uv run alembic check
```
Expected: `No new upgrade operations detected.`

- [ ] **Step 9: Run the whole suite**

Run: `cd backend && uv run pytest`
Expected: PASS. The harness migrates a temp DB through the real Alembic chain, so a broken revision fails every test, not just the new ones.

- [ ] **Step 10: Commit**

```bash
git add backend/models.py backend/alembic/versions backend/tests/test_overlays.py
git commit -m "$(cat <<'MSG'
feat(overlays): add the overlay, member and route tables

Three tables for a virtual network laid over the physical one, with no
knowledge of any particular product: provider is a free string nothing
branches on. A member optionally points at a Host, so a laptop can join
an overlay without being filed as infrastructure; a route stores the
advertised CIDR plus the Site it serves, and only links a Network when
one matches the CIDR exactly.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 2: Overlay CRUD endpoints

**Files:**
- Create: `backend/routers/overlays.py`
- Modify: `backend/main.py:25-47` (router import tuple) and `:552-571` (include_router block)
- Modify: `backend/tests/test_status_codes.py:6-25` (`CREATES` set)
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: `Overlay`, `OverlayCreate`, `OverlayRead`, `OverlayUpdate`, `Network` from Task 1; `owner_fields`, `scope_list`, `scoped_get` from `routers/_scope.py`; `get_session`, `get_context`, `require_write`, `RequestContext` from `dependencies`.
- Produces: `router` in `routers/overlays.py`; the endpoints `POST/GET/PUT/DELETE /api/overlays[/{overlay_id}]`. Later tasks add member and route endpoints to this same file and reuse the private helper `_overlay(session, overlay_id, ctx)`.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# Overlay CRUD
# ---------------------------------------------------------------------

def _overlay(api, **kw):
    body = {"name": "mesh", "provider": "netbird", **kw}
    r = api.c.post("/api/overlays", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_create_overlay_returns_201_and_defaults(api):
    o = _overlay(api, name="home-mesh", provider="wireguard")
    assert o["name"] == "home-mesh"
    assert o["provider"] == "wireguard"
    assert o["topology"] == "mesh"
    assert o["network_id"] is None
    assert o["external_source"] is None


def test_overlay_accepts_an_unknown_provider(api):
    """D8: core must not gatekeep which technologies exist."""
    o = _overlay(api, provider="a-vpn-invented-tomorrow")
    assert o["provider"] == "a-vpn-invented-tomorrow"


def test_overlay_rejects_unknown_topology(api):
    r = api.c.post(
        "/api/overlays",
        json={"name": "m", "provider": "p", "topology": "star"},
    )
    assert r.status_code == 422, r.text


def test_overlay_links_a_network(api):
    site = api.site()
    net = api.network(site["id"], subnet="100.64.0.0/10")
    o = _overlay(api, network_id=net["id"], subnet="100.64.0.0/10")
    assert o["network_id"] == net["id"]


def test_overlay_list_update_delete(api):
    o = _overlay(api, name="m1")
    _overlay(api, name="m2", provider="tailscale")

    r = api.c.get("/api/overlays")
    assert r.status_code == 200
    assert {x["name"] for x in r.json()} == {"m1", "m2"}

    r = api.c.get("/api/overlays?provider=tailscale")
    assert [x["name"] for x in r.json()] == ["m2"]

    r = api.c.put(f"/api/overlays/{o['id']}", json={"description": "lab"})
    assert r.status_code == 200
    assert r.json()["description"] == "lab"
    assert r.json()["name"] == "m1"

    r = api.c.delete(f"/api/overlays/{o['id']}")
    assert r.status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}").status_code == 404


def test_overlay_name_is_unique_per_owner(api):
    _overlay(api, name="dup")
    r = api.c.post("/api/overlays", json={"name": "dup", "provider": "p"})
    assert r.status_code == 409, r.text


def test_overlay_is_invisible_to_another_user(make_client, api):
    from tests.conftest import login, register

    o = _overlay(api, name="alices-mesh")

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")

    assert bob.get("/api/overlays").json() == []
    # 404, never 403 — a 403 would confirm the UUID exists.
    assert bob.get(f"/api/overlays/{o['id']}").status_code == 404
    assert bob.put(f"/api/overlays/{o['id']}", json={"name": "x"}).status_code == 404
    assert bob.delete(f"/api/overlays/{o['id']}").status_code == 404


def test_overlay_cannot_link_another_users_network(make_client, api):
    from tests.conftest import login, register

    site = api.site()
    net = api.network(site["id"], subnet="10.9.0.0/24")

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    r = bob.post(
        "/api/overlays",
        json={"name": "m", "provider": "p", "network_id": net["id"]},
    )
    assert r.status_code == 404, r.text


def test_deleting_an_overlay_leaves_its_network(api):
    site = api.site()
    net = api.network(site["id"], subnet="100.64.0.0/10")
    o = _overlay(api, network_id=net["id"])

    assert api.c.delete(f"/api/overlays/{o['id']}").status_code == 200
    assert api.c.get(f"/api/networks/{net['id']}").status_code == 200
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_overlays.py -k "overlay and not Base" -v`
Expected: FAIL — every request 404s because `/api/overlays` is not mounted.

- [ ] **Step 3: Create `backend/routers/overlays.py`**

```python
"""CRUD on overlays — virtual networks laid over the physical topology.

An overlay is any network where nodes reach each other independently of
the underlying wiring, and some nodes route a whole Site's address space
for everyone else: WireGuard, Tailscale, NetBird, ZeroTier, an IPsec
hub-and-spoke, an SD-WAN.

This module is PROVIDER-AGNOSTIC and must stay that way (spec D8). It
never branches on `provider`, never knows a vendor's object names, and
never calls a control plane. It stores resolved facts — the caller (an
operator through the SPA, or an integration) has already decided which
Site a subnet belongs to and which Host a node is.

Design: docs/superpowers/specs/2026-09-08-overlay-model-design.md
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from dependencies import get_session, get_context, require_write, RequestContext
from models import (
    Network,
    Overlay,
    OverlayCreate,
    OverlayRead,
    OverlayUpdate,
)
from routers._scope import owner_fields, scope_list, scoped_get

router = APIRouter(dependencies=[Depends(get_context)])


# ---------------------------------------------------------------------
#  Helpers
# ---------------------------------------------------------------------

def _overlay(session: Session, overlay_id: UUID, ctx: RequestContext) -> Overlay:
    return scoped_get(session, Overlay, overlay_id, ctx, "Overlay not found")


def _check_network(session: Session, network_id: Optional[UUID], ctx: RequestContext):
    """Resolve an optional Network reference in the caller's scope."""
    if network_id is None:
        return None
    return scoped_get(
        session, Network, network_id, ctx, f"Network {network_id} not found"
    )


def _commit(session: Session, row, conflict: str):
    """Commit, turning a unique-index violation into a 409.

    Overlay names are unique per scope through partial indexes, so a
    duplicate surfaces from the database rather than a pre-check — which
    also closes the race between two concurrent creates."""
    session.add(row)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(status_code=409, detail=conflict)
    session.refresh(row)
    return row


# ---------------------------------------------------------------------
#  Overlays
# ---------------------------------------------------------------------

@router.post(
    "/api/overlays", status_code=201, response_model=OverlayRead, tags=["overlays"]
)
def create_overlay(
    overlay: OverlayCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    _check_network(session, overlay.network_id, ctx)

    row = Overlay(
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
        **overlay.model_dump(),
    )
    return _commit(session, row, f"An overlay named '{overlay.name}' already exists")


@router.get("/api/overlays", response_model=list[OverlayRead], tags=["overlays"])
def read_overlays(
    provider: Optional[str] = None,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """List overlays. `provider` filters by the free-form provider string —
    a convenience for callers, NOT a switch: no behaviour differs by it."""
    stmt = scope_list(select(Overlay), Overlay, ctx)
    if provider is not None:
        stmt = stmt.where(Overlay.provider == provider)
    return session.exec(stmt).all()


@router.get(
    "/api/overlays/{overlay_id}", response_model=OverlayRead, tags=["overlays"]
)
def read_overlay(
    overlay_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    return _overlay(session, overlay_id, ctx)


@router.put(
    "/api/overlays/{overlay_id}", response_model=OverlayRead, tags=["overlays"]
)
def update_overlay(
    overlay_id: UUID,
    overlay: OverlayUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = _overlay(session, overlay_id, ctx)

    data = overlay.model_dump(exclude_unset=True)
    if "network_id" in data:
        _check_network(session, data["network_id"], ctx)

    for key, value in data.items():
        setattr(row, key, value)

    return _commit(session, row, f"An overlay named '{row.name}' already exists")


@router.delete("/api/overlays/{overlay_id}", tags=["overlays"])
def delete_overlay(
    overlay_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Delete an overlay. Members and routes cascade with it; its Network
    does NOT — that is an ordinary Network the operator may still use."""
    require_write(ctx)
    row = _overlay(session, overlay_id, ctx)
    session.delete(row)
    session.commit()
    return {"message": "Overlay deleted"}
```

- [ ] **Step 4: Mount the router in `backend/main.py`**

Add `overlays,` to the `from routers import (...)` tuple, in alphabetical position between `networks,` and `password_reset,`:

```python
    networks,
    overlays,
    password_reset,
```

And add the include, between `networks` and `site_vpns` in the `include_router` block:

```python
app.include_router(networks.router)
app.include_router(overlays.router)
app.include_router(site_vpns.router)
```

- [ ] **Step 5: Add the create to `backend/tests/test_status_codes.py`**

Add one entry to the `CREATES` set:

```python
    ("post", "/api/overlays"),
```

- [ ] **Step 6: Run the tests**

Run: `cd backend && uv run pytest tests/test_overlays.py tests/test_status_codes.py -v`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add backend/routers/overlays.py backend/main.py backend/tests/
git commit -m "$(cat <<'MSG'
feat(overlays): add overlay CRUD endpoints

Scope rules follow every other resource: scope_list for collections,
scoped_get for single rows and for the optional Network reference, so an
out-of-scope UUID answers 404 rather than confirming it exists. The
provider filter on the list is a convenience, not a switch — nothing in
the router behaves differently for any provider string.

Deleting an overlay cascades to members and routes but leaves its
Network alone: that is an ordinary Network with its own uses.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 3: Member CRUD endpoints

**Files:**
- Modify: `backend/routers/overlays.py` (append the member section)
- Modify: `backend/tests/test_status_codes.py` (`CREATES`)
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: `_overlay(session, overlay_id, ctx)` and `_commit(session, row, conflict)` from Task 2; `OverlayMember`, `OverlayMemberCreate`, `OverlayMemberRead`, `OverlayMemberUpdate`, `Host` from Task 1.
- Produces: `POST/GET /api/overlays/{overlay_id}/members`, `PUT/DELETE /api/overlays/{overlay_id}/members/{member_id}`, and the private helper `_member(session, overlay_id, member_id, ctx)` used by Task 4.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# Members
# ---------------------------------------------------------------------

def _member(api, overlay_id, **kw):
    body = {"name": "nas", **kw}
    r = api.c.post(f"/api/overlays/{overlay_id}/members", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_member_with_a_host(api):
    o = _overlay(api)
    host = api.host("nas")
    m = _member(api, o["id"], name="nas", kind="server", host_id=host["id"])
    assert m["host_id"] == host["id"]
    assert m["kind"] == "server"
    assert m["connected"] is False
    assert m["is_router"] is False


def test_member_without_a_host_is_allowed(api):
    """D12: a personal device joins the overlay without entering inventory."""
    o = _overlay(api)
    m = _member(api, o["id"], name="andrea-iphone", kind="user_device")
    assert m["host_id"] is None
    assert m["kind"] == "user_device"


def test_several_hostless_members_coexist(api):
    """The uniqueness index is partial — it must not collapse them."""
    o = _overlay(api)
    _member(api, o["id"], name="laptop", kind="user_device")
    _member(api, o["id"], name="phone", kind="user_device")
    r = api.c.get(f"/api/overlays/{o['id']}/members")
    assert len(r.json()) == 2


def test_a_host_joins_an_overlay_once(api):
    o = _overlay(api)
    host = api.host("nas")
    _member(api, o["id"], host_id=host["id"])
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "nas-again", "host_id": host["id"]},
    )
    assert r.status_code == 409, r.text


def test_member_kind_is_validated(api):
    o = _overlay(api)
    r = api.c.post(
        f"/api/overlays/{o['id']}/members", json={"name": "x", "kind": "handset"}
    )
    assert r.status_code == 422, r.text


def test_router_member_requires_a_host(api):
    """A router advertises a Site's subnets, so it is infrastructure."""
    o = _overlay(api)
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "roaming", "is_router": True},
    )
    assert r.status_code == 422, r.text
    assert "host" in r.json()["detail"].lower()


def test_overlay_ip_rejected_when_the_overlay_owns_a_network(api):
    """D6: with a Network, the address belongs on an Interface there."""
    site = api.site()
    net = api.network(site["id"], subnet="100.64.0.0/10")
    o = _overlay(api, network_id=net["id"])
    r = api.c.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "nas", "overlay_ip": "100.64.0.1"},
    )
    assert r.status_code == 422, r.text

    o2 = _overlay(api, name="no-network")
    m = _member(api, o2["id"], overlay_ip="100.64.0.1")
    assert m["overlay_ip"] == "100.64.0.1"


def test_member_list_filters_by_kind(api):
    o = _overlay(api)
    host = api.host("nas")
    _member(api, o["id"], name="nas", kind="server", host_id=host["id"])
    _member(api, o["id"], name="phone", kind="user_device")

    r = api.c.get(f"/api/overlays/{o['id']}/members?kind=user_device")
    assert [m["name"] for m in r.json()] == ["phone"]


def test_member_update_and_delete(api):
    o = _overlay(api)
    m = _member(api, o["id"], name="nas")
    r = api.c.put(
        f"/api/overlays/{o['id']}/members/{m['id']}",
        json={"connected": True, "client_version": "0.30.1"},
    )
    assert r.status_code == 200
    assert r.json()["connected"] is True
    assert r.json()["client_version"] == "0.30.1"

    assert api.c.delete(f"/api/overlays/{o['id']}/members/{m['id']}").status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}/members").json() == []


def test_member_cannot_reference_another_users_host(make_client, api):
    from tests.conftest import login, register

    host = api.host("alices-nas")

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    r = bob.post("/api/overlays", json={"name": "bobs", "provider": "p"})
    bob_overlay = r.json()

    r = bob.post(
        f"/api/overlays/{bob_overlay['id']}/members",
        json={"name": "x", "host_id": host["id"]},
    )
    assert r.status_code == 404, r.text


def test_members_of_another_users_overlay_are_404(make_client, api):
    from tests.conftest import login, register

    o = _overlay(api)
    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    assert bob.get(f"/api/overlays/{o['id']}/members").status_code == 404


def test_deleting_the_host_removes_the_member(api):
    o = _overlay(api)
    host = api.host("nas")
    _member(api, o["id"], host_id=host["id"])

    assert api.c.delete(f"/api/hosts/{host['id']}").status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}/members").json() == []
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_overlays.py -k member -v`
Expected: FAIL — 404 on `/api/overlays/{id}/members`

- [ ] **Step 3: Append the member section to `backend/routers/overlays.py`**

Extend the `models` import with `Host`, `OverlayMember`, `OverlayMemberCreate`, `OverlayMemberRead`, `OverlayMemberUpdate`, then append:

```python
# ---------------------------------------------------------------------
#  Members
# ---------------------------------------------------------------------

def _member(
    session: Session, overlay_id: UUID, member_id: UUID, ctx: RequestContext
) -> OverlayMember:
    """A member of THIS overlay, in the caller's scope. A member id that
    belongs to another overlay is a 404 like any other miss — the path
    says which overlay the caller means."""
    _overlay(session, overlay_id, ctx)
    row = scoped_get(session, OverlayMember, member_id, ctx, "Member not found")
    if row.overlay_id != overlay_id:
        raise HTTPException(status_code=404, detail="Member not found")
    return row


def _validate_member(
    session: Session,
    overlay: Overlay,
    host_id: Optional[UUID],
    is_router: bool,
    overlay_ip: Optional[str],
    ctx: RequestContext,
):
    """Invariants shared by member create and update.

    - a router must have a Host: it advertises a Site's subnets, so it is
      infrastructure the operator has on file, not a roaming device.
    - `overlay_ip` is only legal when the overlay owns no Network. With a
      Network, the address lives on an Interface there and having it in
      two places would let them drift (D6).
    """
    if host_id is not None:
        scoped_get(session, Host, host_id, ctx, f"Host {host_id} not found")
    if is_router and host_id is None:
        raise HTTPException(
            status_code=422,
            detail="A router member must reference a host",
        )
    if overlay_ip is not None and overlay.network_id is not None:
        raise HTTPException(
            status_code=422,
            detail=(
                "This overlay owns a network; put the address on the "
                "member's interface on that network, not on overlay_ip"
            ),
        )


@router.post(
    "/api/overlays/{overlay_id}/members",
    status_code=201,
    response_model=OverlayMemberRead,
    tags=["overlays"],
)
def create_member(
    overlay_id: UUID,
    member: OverlayMemberCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    overlay = _overlay(session, overlay_id, ctx)
    _validate_member(
        session, overlay, member.host_id, member.is_router, member.overlay_ip, ctx
    )

    row = OverlayMember(
        overlay_id=overlay_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
        **member.model_dump(),
    )
    return _commit(session, row, "That host is already a member of this overlay")


@router.get(
    "/api/overlays/{overlay_id}/members",
    response_model=list[OverlayMemberRead],
    tags=["overlays"],
)
def read_members(
    overlay_id: UUID,
    kind: Optional[str] = None,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """List members. `kind` is what lets a UI show servers and user
    devices as two lists."""
    _overlay(session, overlay_id, ctx)
    stmt = scope_list(select(OverlayMember), OverlayMember, ctx).where(
        OverlayMember.overlay_id == overlay_id
    )
    if kind is not None:
        stmt = stmt.where(OverlayMember.kind == kind)
    return session.exec(stmt).all()


@router.put(
    "/api/overlays/{overlay_id}/members/{member_id}",
    response_model=OverlayMemberRead,
    tags=["overlays"],
)
def update_member(
    overlay_id: UUID,
    member_id: UUID,
    member: OverlayMemberUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    overlay = _overlay(session, overlay_id, ctx)
    row = _member(session, overlay_id, member_id, ctx)

    data = member.model_dump(exclude_unset=True)
    _validate_member(
        session,
        overlay,
        data.get("host_id", row.host_id),
        data.get("is_router", row.is_router),
        data.get("overlay_ip", row.overlay_ip),
        ctx,
    )

    for key, value in data.items():
        setattr(row, key, value)

    return _commit(session, row, "That host is already a member of this overlay")


@router.delete(
    "/api/overlays/{overlay_id}/members/{member_id}", tags=["overlays"]
)
def delete_member(
    overlay_id: UUID,
    member_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    """Delete a member. Routes it advertises cascade with it — losing the
    advertising node means losing the path."""
    require_write(ctx)
    row = _member(session, overlay_id, member_id, ctx)
    session.delete(row)
    session.commit()
    return {"message": "Member deleted"}
```

- [ ] **Step 4: Add the create to `backend/tests/test_status_codes.py`**

```python
    ("post", "/api/overlays/{overlay_id}/members"),
```

- [ ] **Step 5: Run the tests**

Run: `cd backend && uv run pytest tests/test_overlays.py tests/test_status_codes.py -v`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add backend/routers/overlays.py backend/tests/
git commit -m "$(cat <<'MSG'
feat(overlays): add member CRUD endpoints

host_id is optional, so a laptop or phone joins an overlay without being
filed as infrastructure — the uniqueness index is partial so any number
of hostless members coexist while a Host still joins only once. Two
invariants are enforced: a router member must have a Host (it advertises
a site's subnets, so it is not a roaming device), and overlay_ip is
refused when the overlay owns a Network, where the address belongs on an
interface instead.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 4: Route CRUD endpoints

**Files:**
- Modify: `backend/routers/overlays.py` (append the route section)
- Modify: `backend/tests/test_status_codes.py` (`CREATES`)
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: `_overlay`, `_commit`, `_member` from Tasks 2-3; `OverlayRoute`, `OverlayRouteCreate`, `OverlayRouteRead`, `OverlayRouteUpdate`, `Site` from Task 1.
- Produces: `POST/GET /api/overlays/{overlay_id}/routes`, `PUT/DELETE /api/overlays/{overlay_id}/routes/{route_id}`.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------

def _router_member(api, overlay_id, hostname="gw", name=None):
    host = api.host(hostname)
    return _member(
        api, overlay_id, name=name or hostname, kind="server",
        host_id=host["id"], is_router=True,
    )


def _route(api, overlay_id, site_id, member_id, subnet="10.10.0.0/16", **kw):
    body = {
        "subnet": subnet,
        "site_id": site_id,
        "router_member_id": member_id,
        **kw,
    }
    r = api.c.post(f"/api/overlays/{overlay_id}/routes", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_route_for_a_supernet_has_no_network(api):
    """The azzate case: /16 advertised, only /24s modelled in IPMaze."""
    site = api.site("azzate")
    api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])

    route = _route(api, o["id"], site["id"], m["id"], subnet="10.10.0.0/16")
    assert route["subnet"] == "10.10.0.0/16"
    assert route["network_id"] is None
    assert route["metric"] == 9999
    assert route["enabled"] is True


def test_route_links_an_exactly_matching_network(api):
    site = api.site("azzate")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])

    route = _route(
        api, o["id"], site["id"], m["id"],
        subnet="10.10.100.0/24", network_id=net["id"],
    )
    assert route["network_id"] == net["id"]


def test_route_rejects_a_network_whose_subnet_differs(api):
    site = api.site("azzate")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])

    r = api.c.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": m["id"],
            "network_id": net["id"],
        },
    )
    assert r.status_code == 422, r.text


def test_route_rejects_a_network_at_another_site(api):
    site_a = api.site("azzate")
    site_b = api.site("cerro")
    net_b = api.network(site_b["id"], subnet="10.20.0.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])

    r = api.c.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.20.0.0/24",
            "site_id": site_a["id"],
            "router_member_id": m["id"],
            "network_id": net_b["id"],
        },
    )
    assert r.status_code == 422, r.text


def test_route_requires_a_router_member(api):
    site = api.site()
    o = _overlay(api)
    host = api.host("nas")
    plain = _member(api, o["id"], name="nas", host_id=host["id"])

    r = api.c.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": plain["id"],
        },
    )
    assert r.status_code == 422, r.text


def test_route_rejects_a_member_from_another_overlay(api):
    site = api.site()
    o1 = _overlay(api, name="o1")
    o2 = _overlay(api, name="o2")
    m2 = _router_member(api, o2["id"])

    r = api.c.post(
        f"/api/overlays/{o1['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": m2["id"],
        },
    )
    assert r.status_code == 422, r.text


def test_two_routers_may_advertise_the_same_subnet(api):
    """Redundancy is N rows, not a flag (D7)."""
    site = api.site("azzate")
    o = _overlay(api)
    m1 = _router_member(api, o["id"], hostname="gw1")
    m2 = _router_member(api, o["id"], hostname="gw2")

    _route(api, o["id"], site["id"], m1["id"], metric=100)
    _route(api, o["id"], site["id"], m2["id"], metric=200)

    r = api.c.get(f"/api/overlays/{o['id']}/routes")
    assert len(r.json()) == 2


def test_the_same_router_cannot_advertise_a_subnet_twice(api):
    site = api.site()
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"])

    r = api.c.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": m["id"],
        },
    )
    assert r.status_code == 409, r.text


def test_route_list_filters_by_site(api):
    site_a = api.site("azzate")
    site_b = api.site("cerro")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site_a["id"], m["id"], subnet="10.10.0.0/16")
    _route(api, o["id"], site_b["id"], m["id"], subnet="10.20.0.0/16")

    r = api.c.get(f"/api/overlays/{o['id']}/routes?site_id={site_a['id']}")
    assert [x["subnet"] for x in r.json()] == ["10.10.0.0/16"]


def test_route_update_and_delete(api):
    site = api.site()
    o = _overlay(api)
    m = _router_member(api, o["id"])
    route = _route(api, o["id"], site["id"], m["id"])

    r = api.c.put(
        f"/api/overlays/{o['id']}/routes/{route['id']}",
        json={"metric": 50, "enabled": False},
    )
    assert r.status_code == 200
    assert r.json()["metric"] == 50
    assert r.json()["enabled"] is False

    assert api.c.delete(
        f"/api/overlays/{o['id']}/routes/{route['id']}"
    ).status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}/routes").json() == []


def test_deleting_the_router_member_removes_its_routes(api):
    site = api.site()
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"])

    assert api.c.delete(
        f"/api/overlays/{o['id']}/members/{m['id']}"
    ).status_code == 200
    assert api.c.get(f"/api/overlays/{o['id']}/routes").json() == []


def test_deleting_the_linked_network_keeps_the_route(api):
    site = api.site()
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    route = _route(
        api, o["id"], site["id"], m["id"],
        subnet="10.10.100.0/24", network_id=net["id"],
    )

    assert api.c.delete(f"/api/networks/{net['id']}").status_code == 200
    r = api.c.get(f"/api/overlays/{o['id']}/routes")
    assert len(r.json()) == 1
    assert r.json()[0]["network_id"] is None


def test_route_cannot_reference_another_users_site(make_client, api):
    from tests.conftest import login, register

    site = api.site("alices-site")

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    o = bob.post("/api/overlays", json={"name": "bobs", "provider": "p"}).json()
    host = bob.post("/api/hosts", json={"hostname": "bobs-gw"}).json()
    m = bob.post(
        f"/api/overlays/{o['id']}/members",
        json={"name": "gw", "host_id": host["id"], "is_router": True},
    ).json()

    r = bob.post(
        f"/api/overlays/{o['id']}/routes",
        json={
            "subnet": "10.10.0.0/16",
            "site_id": site["id"],
            "router_member_id": m["id"],
        },
    )
    assert r.status_code == 404, r.text
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_overlays.py -k route -v`
Expected: FAIL — 404 on `/api/overlays/{id}/routes`

- [ ] **Step 3: Append the route section to `backend/routers/overlays.py`**

Extend the `models` import with `Site`, `OverlayRoute`, `OverlayRouteCreate`, `OverlayRouteRead`, `OverlayRouteUpdate`, then append:

```python
# ---------------------------------------------------------------------
#  Routes
# ---------------------------------------------------------------------

def _route(
    session: Session, overlay_id: UUID, route_id: UUID, ctx: RequestContext
) -> OverlayRoute:
    _overlay(session, overlay_id, ctx)
    row = scoped_get(session, OverlayRoute, route_id, ctx, "Route not found")
    if row.overlay_id != overlay_id:
        raise HTTPException(status_code=404, detail="Route not found")
    return row


def _validate_route(
    session: Session,
    overlay_id: UUID,
    subnet: str,
    site_id: UUID,
    network_id: Optional[UUID],
    router_member_id: UUID,
    ctx: RequestContext,
):
    """Invariants shared by route create and update.

    `network_id` is optional and means ONE thing: an in-scope Network at
    this Site whose CIDR is exactly the advertised one. An advertised
    supernet (the common case — routers summarise) leaves it NULL and is
    matched to real networks by containment at read time. Enforcing the
    exact match here is what keeps that meaning true in the database
    rather than by convention."""
    scoped_get(session, Site, site_id, ctx, f"Site {site_id} not found")

    member = scoped_get(
        session, OverlayMember, router_member_id, ctx,
        f"Member {router_member_id} not found",
    )
    if member.overlay_id != overlay_id:
        raise HTTPException(
            status_code=422,
            detail="router_member_id must be a member of this overlay",
        )
    if not member.is_router:
        raise HTTPException(
            status_code=422,
            detail="router_member_id must reference a member with is_router set",
        )

    if network_id is not None:
        network = scoped_get(
            session, Network, network_id, ctx, f"Network {network_id} not found"
        )
        if network.subnet != subnet:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"network_id must be a network whose subnet is exactly "
                    f"{subnet}; leave it null for a summary route"
                ),
            )
        if network.site_id != site_id:
            raise HTTPException(
                status_code=422,
                detail="network_id must be a network at the route's site",
            )


@router.post(
    "/api/overlays/{overlay_id}/routes",
    status_code=201,
    response_model=OverlayRouteRead,
    tags=["overlays"],
)
def create_route(
    overlay_id: UUID,
    route: OverlayRouteCreate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    _overlay(session, overlay_id, ctx)
    _validate_route(
        session, overlay_id, route.subnet, route.site_id,
        route.network_id, route.router_member_id, ctx,
    )

    row = OverlayRoute(
        overlay_id=overlay_id,
        tenant_id=ctx.tenant_id,
        **owner_fields(ctx),
        **route.model_dump(),
    )
    return _commit(
        session, row, "That member already advertises this subnet in this overlay"
    )


@router.get(
    "/api/overlays/{overlay_id}/routes",
    response_model=list[OverlayRouteRead],
    tags=["overlays"],
)
def read_routes(
    overlay_id: UUID,
    site_id: Optional[UUID] = None,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    _overlay(session, overlay_id, ctx)
    stmt = scope_list(select(OverlayRoute), OverlayRoute, ctx).where(
        OverlayRoute.overlay_id == overlay_id
    )
    if site_id is not None:
        stmt = stmt.where(OverlayRoute.site_id == site_id)
    return session.exec(stmt).all()


@router.put(
    "/api/overlays/{overlay_id}/routes/{route_id}",
    response_model=OverlayRouteRead,
    tags=["overlays"],
)
def update_route(
    overlay_id: UUID,
    route_id: UUID,
    route: OverlayRouteUpdate,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = _route(session, overlay_id, route_id, ctx)

    data = route.model_dump(exclude_unset=True)
    _validate_route(
        session,
        overlay_id,
        data.get("subnet", row.subnet),
        data.get("site_id", row.site_id),
        data.get("network_id", row.network_id),
        data.get("router_member_id", row.router_member_id),
        ctx,
    )

    for key, value in data.items():
        setattr(row, key, value)

    return _commit(
        session, row, "That member already advertises this subnet in this overlay"
    )


@router.delete(
    "/api/overlays/{overlay_id}/routes/{route_id}", tags=["overlays"]
)
def delete_route(
    overlay_id: UUID,
    route_id: UUID,
    session: Session = Depends(get_session),
    ctx: RequestContext = Depends(get_context),
):
    require_write(ctx)
    row = _route(session, overlay_id, route_id, ctx)
    session.delete(row)
    session.commit()
    return {"message": "Route deleted"}
```

- [ ] **Step 4: Add the create to `backend/tests/test_status_codes.py`**

```python
    ("post", "/api/overlays/{overlay_id}/routes"),
```

- [ ] **Step 5: Run the whole suite**

Run: `cd backend && uv run pytest`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add backend/routers/overlays.py backend/tests/
git commit -m "$(cat <<'MSG'
feat(overlays): add route CRUD endpoints

A route stores the advertised CIDR plus the Site it serves, and links a
Network only when one at that Site matches the CIDR exactly — enforced
here so "exact match" stays true in the database and a summary route
(the common case, since routers summarise) simply leaves it null.

The same subnet advertised by two members is accepted: that is
redundancy, and the pair is what topology collapses into one edge.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 5: Keep an overlay network out of a host's site derivation

**Files:**
- Modify: `backend/routers/topology.py:41-56` (imports), `:136` region (batched reads), `:272-278` (`_host_site`), `:291-300` (network node build)
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: `Overlay` from Task 1.
- Produces: the local name `overlay_network_ids: set[UUID]` inside `get_topology`, used by Tasks 6-8.

**Why this task exists:** `_host_site()` returns a Site only when a host's interfaces agree on exactly one. An overlay Network lives at one arbitrary Site, so the moment a server at site A gets an interface on it, that host's interfaces span two Sites and its Site becomes `None` — everywhere. This is the only existing behaviour the spec changes, and without it the overlay makes the topology worse.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# Host site derivation (D11)
# ---------------------------------------------------------------------

def _topo(api, **params):
    r = api.c.get("/api/topology", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _node(topo, node_id):
    return next(n for n in topo["nodes"] if n["id"] == node_id)


def test_an_overlay_network_does_not_blank_a_hosts_site(api):
    """The regression this fix exists for: a server keeps its Site after
    joining an overlay whose Network lives somewhere else."""
    azzate = api.site("azzate")
    lan = api.network(azzate["id"], subnet="10.10.100.0/24")
    hub = api.site("overlay-site")
    mesh_net = api.network(hub["id"], subnet="100.64.0.0/10")

    host = api.host("nas")
    api.interface(host["id"], "eth0", network_id=lan["id"], ip="10.10.100.5")
    api.interface(host["id"], "wt0", network_id=mesh_net["id"], ip="100.64.0.1")

    _overlay(api, network_id=mesh_net["id"], subnet="100.64.0.0/10")

    topo = _topo(api)
    assert _node(topo, f"host:{host['id']}")["site_id"] == azzate["id"]


def test_two_real_site_networks_still_make_the_site_ambiguous(api):
    """The existing ambiguity rule is untouched — only overlay networks
    are excused."""
    a = api.site("azzate")
    b = api.site("cerro")
    net_a = api.network(a["id"], subnet="10.10.100.0/24")
    net_b = api.network(b["id"], subnet="10.20.100.0/24")

    host = api.host("nas")
    api.interface(host["id"], "eth0", network_id=net_a["id"], ip="10.10.100.5")
    api.interface(host["id"], "eth1", network_id=net_b["id"], ip="10.20.100.5")

    topo = _topo(api)
    assert _node(topo, f"host:{host['id']}")["site_id"] is None


def test_the_overlay_network_node_is_flagged(api):
    site = api.site()
    mesh_net = api.network(site["id"], subnet="100.64.0.0/10")
    lan = api.network(site["id"], subnet="10.10.100.0/24")
    _overlay(api, network_id=mesh_net["id"])

    topo = _topo(api)
    assert _node(topo, f"network:{mesh_net['id']}")["data"]["overlay"] is True
    assert _node(topo, f"network:{lan['id']}")["data"]["overlay"] is False
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_overlays.py -k "site_derivation or blank or ambiguous or flagged" -v`
Expected: FAIL — the first test reports `site_id is None`, the third `KeyError: 'overlay'`

- [ ] **Step 3: Import the overlay models in `backend/routers/topology.py`**

Add to the `from models import (...)` block, keeping it alphabetical:

```python
    Network,
    NetworkAppliance,
    Overlay,
    OverlayMember,
    OverlayRoute,
    Site,
```

(`OverlayMember` and `OverlayRoute` are unused until Task 6; importing them now keeps the import block from churning in three consecutive commits.)

- [ ] **Step 4: Read the overlay rows alongside the others**

In `get_topology`, after `bonds = _all(session, Bond, ctx)`:

```python
    overlays = _all(session, Overlay, ctx)
    overlay_members = _all(session, OverlayMember, ctx)
    overlay_routes = _all(session, OverlayRoute, ctx)

    # Networks that ARE an overlay's address range. They are a virtual
    # address space, not a location, so they must not vote on where a
    # host is (see _host_site below).
    overlay_network_ids = {
        o.network_id for o in overlays if o.network_id is not None
    }
```

- [ ] **Step 5: Fix `_host_site`**

Replace the existing helper (`topology.py:272-278`):

```python
    def _host_site(host_id: UUID) -> Optional[str]:
        """The host's Site, when its interfaces agree on exactly one.

        Interfaces on an overlay's own network are skipped: that network
        exists at one arbitrary Site for schema reasons, and letting it
        count would make EVERY host that joins an overlay ambiguous and
        so site-less."""
        site_ids = {
            networks_by_id[i.network_id].site_id
            for i in ifaces_by_host.get(host_id, [])
            if i.network_id in networks_by_id
            and i.network_id not in overlay_network_ids
        }
        return str(next(iter(site_ids))) if len(site_ids) == 1 else None
```

- [ ] **Step 6: Flag the network node**

In the network node build loop (`topology.py:291-300`), add the key to `data`. The loop currently builds `data` with the network's own fields; add:

```python
                "overlay": n.id in overlay_network_ids,
```

- [ ] **Step 7: Run the tests**

Run: `cd backend && uv run pytest tests/test_overlays.py tests/test_transfer.py -v`
Expected: PASS

- [ ] **Step 8: Run the whole suite**

Run: `cd backend && uv run pytest`
Expected: PASS — no existing topology test regresses (with no overlays, `overlay_network_ids` is empty and the behaviour is byte-identical).

- [ ] **Step 9: Commit**

```bash
git add backend/routers/topology.py backend/tests/test_overlays.py
git commit -m "$(cat <<'MSG'
fix(topology): keep an overlay network out of a host's site derivation

_host_site() returns a Site only when a host's interfaces agree on
exactly one, so a server that gains an interface on an overlay's network
— which lives at one arbitrary Site for schema reasons — would silently
become site-less everywhere in the graph. Interfaces on a network that
is some overlay's own range are now skipped: an overlay is an address
space, not a location. The ambiguity rule is otherwise untouched, and a
host on two real site networks still reports no site.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 6: Overlay node and member edges

**Files:**
- Modify: `backend/routers/topology.py` — `TopoNode`/`TopoEdge` docstrings, focus-mode inclusion sets, node build, edge build
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: `overlays`, `overlay_members`, `overlay_network_ids` from Task 5.
- Produces: node type `overlay` (`overlay:<uuid>`), edge kind `overlay-member`, and the helper `_member_address(member)` used by nothing else but kept local.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# Topology: overlay node + member edges
# ---------------------------------------------------------------------

def _edges(topo, kind):
    return [e for e in topo["edges"] if e["kind"] == kind]


def test_overlay_node_and_member_edge(api):
    site = api.site("azzate")
    lan = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api, name="mesh", provider="netbird")
    host = api.host("nas")
    api.interface(host["id"], "eth0", network_id=lan["id"], ip="10.10.100.5")
    m = _member(
        api, o["id"], name="nas", kind="server",
        host_id=host["id"], overlay_ip="100.64.0.1", connected=True,
    )

    topo = _topo(api)
    node = _node(topo, f"overlay:{o['id']}")
    assert node["type"] == "overlay"
    assert node["label"] == "mesh"
    assert node["site_id"] is None
    assert node["data"]["provider"] == "netbird"
    assert node["data"]["topology"] == "mesh"
    assert node["data"]["member_count"] == 1

    edges = _edges(topo, "overlay-member")
    assert len(edges) == 1
    assert edges[0]["source"] == f"host:{host['id']}"
    assert edges[0]["target"] == f"overlay:{o['id']}"
    assert edges[0]["layer"] == "logical"
    assert edges[0]["data"]["name"] == "nas"
    assert edges[0]["data"]["kind"] == "server"
    assert edges[0]["data"]["overlay_ip"] == "100.64.0.1"
    assert edges[0]["data"]["connected"] is True
    assert edges[0]["data"]["is_router"] is False
    assert m["id"] == edges[0]["data"]["member_id"]


def test_hostless_member_produces_no_host_node(api):
    """D12: a phone is a node in the mesh, not a phantom host."""
    o = _overlay(api)
    _member(api, o["id"], name="andrea-iphone", kind="user_device")

    topo = _topo(api)
    assert [n for n in topo["nodes"] if n["type"] == "host"] == []
    edges = _edges(topo, "overlay-member")
    assert len(edges) == 1
    assert edges[0]["source"] == f"overlay:{o['id']}"
    assert edges[0]["data"]["kind"] == "user_device"
    assert edges[0]["data"]["name"] == "andrea-iphone"


def test_member_address_comes_from_the_interface_when_there_is_a_network(api):
    """D6: one field in the graph, whichever way the address is stored."""
    site = api.site()
    mesh_net = api.network(site["id"], subnet="100.64.0.0/10")
    o = _overlay(api, network_id=mesh_net["id"])
    host = api.host("nas")
    api.interface(host["id"], "wt0", network_id=mesh_net["id"], ip="100.64.0.7")
    _member(api, o["id"], name="nas", host_id=host["id"])

    topo = _topo(api)
    assert _edges(topo, "overlay-member")[0]["data"]["overlay_ip"] == "100.64.0.7"
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_overlays.py -k "overlay_node or hostless or member_address" -v`
Expected: FAIL — `StopIteration` looking for the overlay node

- [ ] **Step 3: Widen the response-model docstrings**

In `topology.py`, update the two comment lines so the documented vocabulary matches reality:

```python
class TopoNode(BaseModel):
    id: str  # "<type>:<uuid>" — globally unique across tables
    type: str  # "site" | "network" | "appliance" | "host" | "vip" | "overlay"
```

```python
class TopoEdge(BaseModel):
    ...
    layer: str  # "physical" | "logical" | "site"
    kind: str  # "cable" | "membership" | "containment" | "vpn"
               # | "overlay-member" | "overlay-route" | "overlay"
```

- [ ] **Step 4: Decide which overlays are in focus**

After the existing focus-mode block computes `inc_hosts` / `inc_networks`, add:

```python
    # An overlay is in focus when any of its members or routes is. In the
    # unfocused ("all") mode every in-scope overlay is included.
    if site_id is not None or network_id is not None:
        inc_overlays = {
            m.overlay_id for m in overlay_members
            if m.host_id in inc_hosts
        } | {
            r.overlay_id for r in overlay_routes
            if r.site_id in inc_sites or r.network_id in inc_networks
        }
    else:
        inc_overlays = {o.id for o in overlays}
```

Place it immediately before the `# ---- build nodes ----` banner so both focus branches have run.

- [ ] **Step 5: Build the overlay nodes**

After the host node loop, add:

```python
    overlays_by_id = {o.id: o for o in overlays}
    members_by_id = {m.id: m for m in overlay_members}

    inc_members = [
        m for m in overlay_members if m.overlay_id in inc_overlays
    ]
    inc_routes = [
        r for r in overlay_routes if r.overlay_id in inc_overlays
    ]

    member_counts: dict[UUID, int] = {}
    for m in inc_members:
        member_counts[m.overlay_id] = member_counts.get(m.overlay_id, 0) + 1
    route_counts: dict[UUID, int] = {}
    for r in inc_routes:
        route_counts[r.overlay_id] = route_counts.get(r.overlay_id, 0) + 1

    for oid in inc_overlays:
        o = overlays_by_id[oid]
        nid = _nid("overlay", o.id)
        nodes[nid] = TopoNode(
            id=nid,
            type="overlay",
            label=o.name,
            # An overlay spans sites by definition; it is at none of them.
            site_id=None,
            data={
                "name": o.name,
                "provider": o.provider,
                "topology": o.topology,
                "subnet": o.subnet,
                "member_count": member_counts.get(o.id, 0),
                "route_count": route_counts.get(o.id, 0),
            },
        )
```

- [ ] **Step 6: Build the member edges**

In the edge-building section, after the VPN edges, add:

```python
    # ---- overlay membership ----
    # A member's address: from its interface on the overlay's own network
    # when the overlay has one, else from the member row. Exactly one of
    # the two is ever populated, so this is a lookup, not a precedence
    # rule with a tie to break.
    def _member_address(m: OverlayMember) -> Optional[str]:
        if m.overlay_ip is not None:
            return m.overlay_ip
        o = overlays_by_id.get(m.overlay_id)
        if o is None or o.network_id is None or m.host_id is None:
            return None
        for i in ifaces_by_host.get(m.host_id, []):
            if i.network_id == o.network_id and i.ip:
                return i.ip
        return None

    for m in inc_members:
        onid = _nid("overlay", m.overlay_id)
        if onid not in nodes:
            continue
        # A member with no host has no node of its own — it rides on the
        # edge, so a phone shows in the overlay's member list without
        # becoming a phantom host in the graph.
        src = (
            _nid("host", m.host_id)
            if m.host_id is not None and _nid("host", m.host_id) in nodes
            else onid
        )
        edges.append(
            TopoEdge(
                id=f"overlay-member:{m.id}",
                source=src,
                target=onid,
                layer="logical",
                kind="overlay-member",
                data={
                    "member_id": str(m.id),
                    "name": m.name,
                    "kind": m.kind,
                    "overlay_ip": _member_address(m),
                    "is_router": m.is_router,
                    "connected": m.connected,
                    "last_seen": m.last_seen.isoformat() if m.last_seen else None,
                    "client_version": m.client_version,
                },
            )
        )
```

- [ ] **Step 7: Run the tests**

Run: `cd backend && uv run pytest tests/test_overlays.py -v`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add backend/routers/topology.py backend/tests/test_overlays.py
git commit -m "$(cat <<'MSG'
feat(topology): add the overlay node and member edges

An overlay is a node with no site — it spans them by definition — and
each member is a logical edge into it. A member with no host has no node
of its own and rides on the edge instead, so a phone appears in the
overlay's member list without becoming a phantom host in the graph.

The edge reports one address whichever way it is stored: from the
member's interface on the overlay's network when the overlay has one,
from the member row when it does not.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 7: Route edges — redundancy sets and containment fan-out

**Files:**
- Modify: `backend/routers/topology.py` (edge build)
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: `inc_routes`, `members_by_id`, `overlays_by_id`, `networks_by_id`, `inc_networks` from Tasks 5-6.
- Produces: edge kind `overlay-route`, and `route_sets: dict[tuple[UUID, str, UUID], list[OverlayRoute]]` plus `_set_state(rows)`, both reused by Task 8.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# Topology: route edges, containment and redundancy
# ---------------------------------------------------------------------

def test_a_supernet_route_fans_out_to_the_networks_inside_it(api):
    """The azzate case end to end: /16 advertised, /24s drawn."""
    site = api.site("azzate")
    n1 = api.network(site["id"], subnet="10.10.100.0/24")
    n2 = api.network(site["id"], subnet="10.10.200.0/24")
    api.network(site["id"], subnet="192.168.5.0/24")  # outside the /16
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"], subnet="10.10.0.0/16")

    topo = _topo(api)
    edges = _edges(topo, "overlay-route")
    assert {e["target"] for e in edges} == {
        f"network:{n1['id']}", f"network:{n2['id']}"
    }
    assert all(e["source"] == f"overlay:{o['id']}" for e in edges)
    assert all(e["data"]["exact"] is False for e in edges)
    assert all(e["data"]["subnet"] == "10.10.0.0/16" for e in edges)


def test_an_exact_route_is_marked_exact(api):
    site = api.site("azzate")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(
        api, o["id"], site["id"], m["id"],
        subnet="10.10.100.0/24", network_id=net["id"],
    )

    topo = _topo(api)
    edges = _edges(topo, "overlay-route")
    assert len(edges) == 1
    assert edges[0]["data"]["exact"] is True
    assert edges[0]["data"]["redundant"] is False


def test_two_routers_collapse_into_one_edge(api):
    """D7: redundancy is one edge carrying both routers, not two edges."""
    site = api.site("azzate")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m1 = _router_member(api, o["id"], hostname="gw1")
    m2 = _router_member(api, o["id"], hostname="gw2")
    api.c.put(
        f"/api/overlays/{o['id']}/members/{m1['id']}", json={"connected": True}
    )
    api.c.put(
        f"/api/overlays/{o['id']}/members/{m2['id']}", json={"connected": True}
    )
    _route(api, o["id"], site["id"], m1["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=100)
    _route(api, o["id"], site["id"], m2["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=200)

    topo = _topo(api)
    edges = _edges(topo, "overlay-route")
    assert len(edges) == 1
    data = edges[0]["data"]
    assert data["redundant"] is True
    assert data["state"] == "up"
    assert [r["metric"] for r in data["routers"]] == [100, 200]
    assert data["active_router_member_id"] == m1["id"]


def test_a_disconnected_router_degrades_the_set(api):
    site = api.site("azzate")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m1 = _router_member(api, o["id"], hostname="gw1")
    m2 = _router_member(api, o["id"], hostname="gw2")
    api.c.put(
        f"/api/overlays/{o['id']}/members/{m2['id']}", json={"connected": True}
    )
    _route(api, o["id"], site["id"], m1["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=100)
    _route(api, o["id"], site["id"], m2["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=200)

    data = _edges(_topo(api), "overlay-route")[0]["data"]
    assert data["state"] == "degraded"
    # m1 has the better metric but is disconnected — m2 carries the traffic.
    assert data["active_router_member_id"] == m2["id"]


def test_a_set_with_nothing_usable_is_down(api):
    site = api.site("azzate")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"], subnet="10.10.100.0/24",
           network_id=net["id"])

    data = _edges(_topo(api), "overlay-route")[0]["data"]
    assert data["state"] == "down"
    assert data["active_router_member_id"] is None


def test_the_same_cidr_at_two_sites_stays_two_sets(api):
    a = api.site("azzate")
    b = api.site("cerro")
    net_a = api.network(a["id"], subnet="192.168.1.0/24")
    net_b = api.network(b["id"], subnet="192.168.1.0/24")
    o = _overlay(api)
    m1 = _router_member(api, o["id"], hostname="gw-a")
    m2 = _router_member(api, o["id"], hostname="gw-b")
    _route(api, o["id"], a["id"], m1["id"], subnet="192.168.1.0/24",
           network_id=net_a["id"])
    _route(api, o["id"], b["id"], m2["id"], subnet="192.168.1.0/24",
           network_id=net_b["id"])

    edges = _edges(_topo(api), "overlay-route")
    assert len(edges) == 2
    assert all(e["data"]["redundant"] is False for e in edges)


def test_a_route_matching_nothing_draws_no_network_edge(api):
    site = api.site("azzate")
    api.network(site["id"], subnet="192.168.5.0/24")
    o = _overlay(api)
    m = _router_member(api, o["id"])
    _route(api, o["id"], site["id"], m["id"], subnet="172.16.0.0/12")

    assert _edges(_topo(api), "overlay-route") == []
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_overlays.py -k "fans_out or exact or collapse or degrad or down or two_sites or matching_nothing" -v`
Expected: FAIL — `_edges(topo, "overlay-route")` is empty

- [ ] **Step 3: Add the imports `topology.py` needs for containment**

At the top of `topology.py`, next to the existing imports:

```python
from ipaddress import ip_network
```

- [ ] **Step 4: Group the routes and derive each set's state**

In the edge-building section, after the member edges:

```python
    # ---- overlay routes ----
    # Rows are grouped by (overlay, subnet, site): several members
    # advertising the same subnet at the same site is redundancy, and the
    # group is what the operator thinks of as "the route". Nothing about
    # the group is stored — a failover only moves a member's `connected`
    # flag, and every answer below follows from that.
    route_sets: dict[tuple, list] = {}
    for r in inc_routes:
        route_sets.setdefault((r.overlay_id, r.subnet, r.site_id), []).append(r)

    def _usable(r) -> bool:
        m = members_by_id.get(r.router_member_id)
        return bool(r.enabled and m is not None and m.connected)

    def _set_state(rows: list) -> str:
        usable = [r for r in rows if _usable(r)]
        if not usable:
            return "down"
        return "up" if len(usable) == len(rows) else "degraded"

    def _set_payload(rows: list) -> dict:
        # Deterministic order: metric first, then member id, so two
        # readers of the same data always agree on the representative.
        ordered = sorted(rows, key=lambda r: (r.metric, str(r.router_member_id)))
        usable = [r for r in ordered if _usable(r)]
        return {
            "redundant": len(rows) > 1,
            "state": _set_state(rows),
            "active_router_member_id": (
                str(usable[0].router_member_id) if usable else None
            ),
            "routers": [
                {
                    "member_id": str(r.router_member_id),
                    "host_id": (
                        str(members_by_id[r.router_member_id].host_id)
                        if members_by_id.get(r.router_member_id)
                        and members_by_id[r.router_member_id].host_id
                        else None
                    ),
                    "metric": r.metric,
                    "masquerade": r.masquerade,
                    "enabled": r.enabled,
                    "connected": bool(
                        members_by_id.get(r.router_member_id)
                        and members_by_id[r.router_member_id].connected
                    ),
                }
                for r in ordered
            ],
        }
```

- [ ] **Step 5: Emit one edge per (set × network)**

Immediately after:

```python
    for (oid, subnet, rsite_id), rows in route_sets.items():
        onid = _nid("overlay", oid)
        if onid not in nodes:
            continue
        payload = _set_payload(rows)
        advertised = ip_network(subnet, strict=False)

        # An exactly-matched Network when one of the rows names it, plus
        # every in-scope Network at this Site that falls INSIDE the
        # advertised range. Containment is recomputed here rather than
        # stored, so a /24 added tomorrow appears under its /16 with no
        # resync.
        exact_ids = {r.network_id for r in rows if r.network_id is not None}
        targets: dict[UUID, bool] = {nid_: True for nid_ in exact_ids}
        for nid_ in inc_networks:
            net = networks_by_id[nid_]
            if net.site_id != rsite_id or nid_ in targets:
                continue
            if ip_network(net.subnet, strict=False).subnet_of(advertised):
                targets[nid_] = False

        for target_id, is_exact in targets.items():
            tgt = _nid("network", target_id)
            if tgt not in nodes:
                continue
            edges.append(
                TopoEdge(
                    id=f"overlay-route:{oid}:{subnet}:{rsite_id}:{target_id}",
                    source=onid,
                    target=tgt,
                    layer="logical",
                    kind="overlay-route",
                    data={
                        "subnet": subnet,
                        "site_id": str(rsite_id),
                        "exact": is_exact,
                        **payload,
                    },
                )
            )
```

- [ ] **Step 6: Run the tests**

Run: `cd backend && uv run pytest tests/test_overlays.py -v`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add backend/routers/topology.py backend/tests/test_overlays.py
git commit -m "$(cat <<'MSG'
feat(topology): add overlay route edges with redundancy and containment

Routes are grouped by (overlay, subnet, site), so two members
advertising the same subnet produce one edge carrying both routers with
an up/degraded/down state and the active path derived from metric and
the members' connected flags — never two parallel edges, and never a
stored "which router is active" that a reconnect would falsify.

An advertised supernet fans out to every network inside it at that site,
recomputed on read, so the /16 a router summarises visibly reaches the
/24s the operator actually models.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 8: Site-to-site edges

**Files:**
- Modify: `backend/routers/topology.py` (edge build), plus the focus-mode block so a peer site survives `?site_id=`
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: `route_sets`, `_set_state`, `inc_members`, `inc_routes`, `overlays_by_id`, `_host_site` from Tasks 5-7.
- Produces: edge kind `overlay` on layer `site` — the deliverable the whole spec exists for.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# Topology: the site-to-site flow
# ---------------------------------------------------------------------

def _site_pairs(topo):
    return {
        frozenset((e["source"], e["target"]))
        for e in topo["edges"] if e["kind"] == "overlay"
    }


def _mesh_at(api, overlay_id, site_name, subnet, hostname):
    """A site with a LAN, a router member on it, and a route for it."""
    site = api.site(site_name)
    net = api.network(site["id"], subnet=subnet)
    host = api.host(hostname)
    api.interface(
        host["id"], "eth0", network_id=net["id"],
        ip=str(list(__import__("ipaddress").ip_network(subnet).hosts())[0]),
    )
    m = _member(
        api, overlay_id, name=hostname, kind="server",
        host_id=host["id"], is_router=True, connected=True,
    )
    _route(api, overlay_id, site["id"], m["id"], subnet=subnet,
           network_id=net["id"])
    return site, m


def test_mesh_joins_every_pair_of_participating_sites(api):
    o = _overlay(api, topology="mesh")
    a, _ = _mesh_at(api, o["id"], "azzate", "10.10.0.0/24", "gw-a")
    b, _ = _mesh_at(api, o["id"], "cerro", "10.20.0.0/24", "gw-b")
    c, _ = _mesh_at(api, o["id"], "habanera", "10.30.0.0/24", "gw-c")

    pairs = _site_pairs(_topo(api))
    assert len(pairs) == 3
    assert frozenset((f"site:{a['id']}", f"site:{b['id']}")) in pairs
    assert frozenset((f"site:{b['id']}", f"site:{c['id']}")) in pairs
    assert frozenset((f"site:{a['id']}", f"site:{c['id']}")) in pairs


def test_hub_spoke_does_not_join_two_spokes(api):
    o = _overlay(api, topology="hub_spoke")
    hub, _ = _mesh_at(api, o["id"], "hq", "10.10.0.0/24", "hub-gw")

    # Two spokes: members with a host at their site, but not routers.
    spokes = []
    for name, subnet, hostname in (
        ("branch-a", "10.20.0.0/24", "pc-a"),
        ("branch-b", "10.30.0.0/24", "pc-b"),
    ):
        site = api.site(name)
        net = api.network(site["id"], subnet=subnet)
        host = api.host(hostname)
        api.interface(host["id"], "eth0", network_id=net["id"])
        _member(
            api, o["id"], name=hostname, kind="server",
            host_id=host["id"], connected=True,
        )
        spokes.append(site)

    pairs = _site_pairs(_topo(api))
    assert frozenset((f"site:{hub['id']}", f"site:{spokes[0]['id']}")) in pairs
    assert frozenset((f"site:{hub['id']}", f"site:{spokes[1]['id']}")) in pairs
    assert (
        frozenset((f"site:{spokes[0]['id']}", f"site:{spokes[1]['id']}"))
        not in pairs
    )
    assert len(pairs) == 2


def test_hub_spoke_with_no_router_has_no_site_edges(api):
    o = _overlay(api, topology="hub_spoke")
    for name, subnet, hostname in (
        ("a", "10.10.0.0/24", "pc-a"),
        ("b", "10.20.0.0/24", "pc-b"),
    ):
        site = api.site(name)
        net = api.network(site["id"], subnet=subnet)
        host = api.host(hostname)
        api.interface(host["id"], "eth0", network_id=net["id"])
        _member(api, o["id"], name=hostname, host_id=host["id"])

    assert _site_pairs(_topo(api)) == set()


def test_site_edge_carries_each_end_subnets(api):
    o = _overlay(api, topology="mesh")
    a, _ = _mesh_at(api, o["id"], "azzate", "10.10.0.0/24", "gw-a")
    b, _ = _mesh_at(api, o["id"], "cerro", "10.20.0.0/24", "gw-b")

    edge = [e for e in _topo(api)["edges"] if e["kind"] == "overlay"][0]
    assert edge["layer"] == "site"
    assert edge["data"]["overlay_name"] == "mesh"
    assert edge["data"]["topology"] == "mesh"
    by_site = {
        edge["source"]: edge["data"]["subnets_at_source"],
        edge["target"]: edge["data"]["subnets_at_target"],
    }
    assert by_site[f"site:{a['id']}"][0]["subnet"] == "10.10.0.0/24"
    assert by_site[f"site:{a['id']}"][0]["state"] == "up"
    assert by_site[f"site:{a['id']}"][0]["router_count"] == 1
    assert by_site[f"site:{b['id']}"][0]["subnet"] == "10.20.0.0/24"


def test_a_hostless_member_contributes_no_site(api):
    o = _overlay(api, topology="mesh")
    a, _ = _mesh_at(api, o["id"], "azzate", "10.10.0.0/24", "gw-a")
    _member(api, o["id"], name="andrea-iphone", kind="user_device")

    assert _site_pairs(_topo(api)) == set()


def test_site_focus_keeps_the_peer_site(api):
    o = _overlay(api, topology="mesh")
    a, _ = _mesh_at(api, o["id"], "azzate", "10.10.0.0/24", "gw-a")
    b, _ = _mesh_at(api, o["id"], "cerro", "10.20.0.0/24", "gw-b")

    topo = _topo(api, site_id=a["id"])
    assert _site_pairs(topo) == {
        frozenset((f"site:{a['id']}", f"site:{b['id']}"))
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_overlays.py -k "mesh_joins or hub_spoke or site_edge or hostless_member_contributes or site_focus" -v`
Expected: FAIL — no edges of kind `overlay`

- [ ] **Step 3: Emit the site-to-site edges**

After the route-edge loop in `topology.py`:

```python
    # ---- overlay site-to-site flow ----
    # The deliverable: which sites an overlay actually joins. Derived, so
    # it can never disagree with the members and routes it is derived
    # from. A member with no host contributes no site — a roaming laptop
    # is not a location.
    for oid in inc_overlays:
        o = overlays_by_id[oid]

        member_sites: dict[str, bool] = {}   # site id -> holds a router
        for m in inc_members:
            if m.overlay_id != oid or m.host_id is None:
                continue
            s = _host_site(m.host_id)
            if s is None:
                continue
            member_sites[s] = member_sites.get(s, False) or m.is_router

        # A route places a subnet at a site even when the advertising
        # member's own host has no resolvable site.
        subnets_by_site: dict[str, list] = {}
        for (roid, subnet, rsite_id), rows in route_sets.items():
            if roid != oid:
                continue
            s = str(rsite_id)
            member_sites.setdefault(s, False)
            subnets_by_site.setdefault(s, []).append(
                {
                    "subnet": subnet,
                    "redundant": len(rows) > 1,
                    "state": _set_state(rows),
                    "router_count": len(rows),
                }
            )
        for m in inc_members:
            if m.overlay_id == oid and m.is_router and m.host_id is not None:
                s = _host_site(m.host_id)
                if s is not None:
                    member_sites[s] = True

        participating = sorted(member_sites)
        if o.topology == OVERLAY_TOPOLOGY_HUB_SPOKE:
            hubs = [s for s in participating if member_sites[s]]
            pairs = [
                (h, s) for h in hubs for s in participating
                if not member_sites[s]
            ] + [
                (hubs[i], hubs[j])
                for i in range(len(hubs)) for j in range(i + 1, len(hubs))
            ]
        else:
            pairs = [
                (participating[i], participating[j])
                for i in range(len(participating))
                for j in range(i + 1, len(participating))
            ]

        for a_site, b_site in pairs:
            src = _nid("site", a_site)
            tgt = _nid("site", b_site)
            if src not in nodes or tgt not in nodes:
                continue
            edges.append(
                TopoEdge(
                    id=f"overlay:{oid}:{a_site}:{b_site}",
                    source=src,
                    target=tgt,
                    layer="site",
                    kind="overlay",
                    data={
                        "overlay_id": str(oid),
                        "overlay_name": o.name,
                        "provider": o.provider,
                        "topology": o.topology,
                        "subnets_at_source": subnets_by_site.get(a_site, []),
                        "subnets_at_target": subnets_by_site.get(b_site, []),
                    },
                )
            )
```

Import the constant at the top of `topology.py`:

```python
from models import (
    ...
    OVERLAY_TOPOLOGY_HUB_SPOKE,
)
```

- [ ] **Step 4: Keep the peer site in `?site_id=` focus**

In the `site_id` focus branch, after `inc_vpns` is computed and the VPN peer sites are pulled in, add the same treatment for overlays:

```python
        # Same reasoning as the VPN branch above: a site edge needs BOTH
        # endpoint sites present as nodes, so pull in the peers of every
        # overlay that touches the focused site.
        focus_overlay_ids = {
            m.overlay_id for m in overlay_members
            if m.host_id in inc_hosts
        } | {
            r.overlay_id for r in overlay_routes if r.site_id == focus_site.id
        }
        for r in overlay_routes:
            if r.overlay_id in focus_overlay_ids:
                inc_sites.add(r.site_id)
        for m in overlay_members:
            if m.overlay_id in focus_overlay_ids and m.host_id is not None:
                inc_hosts.add(m.host_id)
                for i in interfaces:
                    if i.host_id == m.host_id and i.network_id is not None:
                        inc_interfaces.add(i.id)
                        inc_networks.add(i.network_id)
                        net = networks_by_id.get(i.network_id)
                        if net is not None:
                            inc_sites.add(net.site_id)
```

- [ ] **Step 5: Run the tests**

Run: `cd backend && uv run pytest tests/test_overlays.py -v`
Expected: PASS

- [ ] **Step 6: Run the whole suite**

Run: `cd backend && uv run pytest`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add backend/routers/topology.py backend/tests/test_overlays.py
git commit -m "$(cat <<'MSG'
feat(topology): derive the overlay site-to-site flow

The view this model exists for: which sites an overlay joins, with each
end's advertised subnets and their up/degraded/down state on the edge so
a UI can show that a site is reachable but running on its last router.

A mesh joins every pair of participating sites; hub_spoke joins each hub
to the spokes and the hubs to each other, and leaves two spokes
unconnected — which is the whole reason the field exists. Members
without a host contribute no site, since a roaming laptop is not a
location.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 9: Export

**Files:**
- Modify: `backend/routers/transfer.py` — imports, the export query block (`:383` region), the ref maps (`:414-419` region), the payload dict (`:600` region)
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: `Overlay`, `OverlayMember`, `OverlayRoute` from Task 1.
- Produces: the export keys `overlays`, `overlay_members`, `overlay_routes` and the ref prefixes `o_`, `om_`.

- [ ] **Step 1: Write the failing test**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# Export / import
# ---------------------------------------------------------------------

def _populated_overlay(api):
    """An overlay worth round-tripping: a linked network, a redundancy
    set, a hostless user device."""
    site = api.site("azzate")
    net = api.network(site["id"], subnet="10.10.100.0/24")
    o = _overlay(api, name="mesh", provider="netbird", subnet="100.64.0.0/10")
    m1 = _router_member(api, o["id"], hostname="gw1")
    m2 = _router_member(api, o["id"], hostname="gw2")
    _member(api, o["id"], name="andrea-iphone", kind="user_device")
    _route(api, o["id"], site["id"], m1["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=100)
    _route(api, o["id"], site["id"], m2["id"], subnet="10.10.100.0/24",
           network_id=net["id"], metric=200)
    return o


def test_export_includes_overlays_with_refs_not_uuids(api):
    _populated_overlay(api)

    doc = api.c.get("/api/export").json()
    assert len(doc["overlays"]) == 1
    ov = doc["overlays"][0]
    assert ov["_ref"] == "o_0"
    assert ov["name"] == "mesh"
    assert ov["provider"] == "netbird"
    assert ov["topology"] == "mesh"
    assert ov["network_ref"] is None
    assert "id" not in ov and "user_id" not in ov

    members = doc["overlay_members"]
    assert len(members) == 3
    assert {m["_ref"] for m in members} == {"om_0", "om_1", "om_2"}
    phone = next(m for m in members if m["kind"] == "user_device")
    assert phone["host_ref"] is None
    assert phone["name"] == "andrea-iphone"

    routes = doc["overlay_routes"]
    assert len(routes) == 2
    assert {r["metric"] for r in routes} == {100, 200}
    assert all(r["overlay_ref"] == "o_0" for r in routes)
    assert all(r["site_ref"] == "s_0" for r in routes)
    assert all(r["network_ref"] is not None for r in routes)
    assert {r["router_member_ref"] for r in routes} <= {"om_0", "om_1", "om_2"}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd backend && uv run pytest tests/test_overlays.py -k export_includes -v`
Expected: FAIL — `KeyError: 'overlays'`

- [ ] **Step 3: Import the models in `backend/routers/transfer.py`**

Add to the `from models import (...)` block:

```python
    Overlay,
    OverlayBase,
    OverlayMember,
    OverlayMemberBase,
    OverlayRoute,
    OverlayRouteBase,
```

- [ ] **Step 4: Read the rows in the export**

Alongside the other export queries (near `site_vpns = session.exec(...)`):

```python
    overlays = session.exec(
        scope_list(select(Overlay), Overlay, ctx).order_by(Overlay.created_at)
    ).all()
    overlay_members = session.exec(
        scope_list(select(OverlayMember), OverlayMember, ctx).order_by(
            OverlayMember.created_at
        )
    ).all()
    overlay_routes = session.exec(
        scope_list(select(OverlayRoute), OverlayRoute, ctx).order_by(
            OverlayRoute.created_at
        )
    ).all()
```

- [ ] **Step 5: Build the ref maps**

Next to `site_ref` / `network_ref` / `host_ref`:

```python
    overlay_ref = {o.id: f"o_{i}" for i, o in enumerate(overlays)}
    overlay_member_ref = {
        m.id: f"om_{i}" for i, m in enumerate(overlay_members)
    }
```

- [ ] **Step 6: Add the three collections to the payload**

In the returned dict, after `"site_vpns": [...]`:

```python
        "overlays": [
            {
                "_ref": overlay_ref[o.id],
                "name": o.name,
                "provider": o.provider,
                "topology": o.topology,
                "description": o.description,
                "subnet": o.subnet,
                "network_ref": network_ref.get(o.network_id)
                if o.network_id
                else None,
            }
            for o in overlays
        ],
        "overlay_members": [
            {
                "_ref": overlay_member_ref[m.id],
                "overlay_ref": overlay_ref[m.overlay_id],
                "host_ref": host_ref.get(m.host_id) if m.host_id else None,
                "name": m.name,
                "kind": m.kind,
                "overlay_ip": m.overlay_ip,
                "is_router": m.is_router,
                "connected": m.connected,
                "last_seen": m.last_seen.isoformat() if m.last_seen else None,
                "client_version": m.client_version,
            }
            for m in overlay_members
        ],
        "overlay_routes": [
            {
                "overlay_ref": overlay_ref[r.overlay_id],
                "subnet": r.subnet,
                "site_ref": site_ref.get(r.site_id),
                "network_ref": network_ref.get(r.network_id)
                if r.network_id
                else None,
                "router_member_ref": overlay_member_ref[r.router_member_id],
                "metric": r.metric,
                "masquerade": r.masquerade,
                "enabled": r.enabled,
            }
            for r in overlay_routes
        ],
```

- [ ] **Step 7: Run the tests**

Run: `cd backend && uv run pytest tests/test_overlays.py tests/test_transfer.py -v`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add backend/routers/transfer.py backend/tests/test_overlays.py
git commit -m "$(cat <<'MSG'
feat(transfer): export overlays, members and routes

Serialised with local _ref strings like every other resource, so a
backup carries no UUIDs. external_source is deliberately not exported:
an import creates rows owned by the importing user, and a re-imported
overlay is a manual copy no integration will claim or delete.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 10: Import

**Files:**
- Modify: `backend/routers/transfer.py` — the `*In` models (`:221` region), `ImportPayload` (`:306-325`), the validation pass (`:831-880` region), the ref-integrity pass (`:934-955` region), the insert pass (`:1596-1640` region)
- Test: `backend/tests/test_overlays.py`

**Interfaces:**
- Consumes: the export shape from Task 9.
- Produces: `OverlayIn`, `OverlayMemberIn`, `OverlayRouteIn`, and the `ImportPayload` fields `overlays`, `overlay_members`, `overlay_routes`.

- [ ] **Step 1: Write the failing test**

Append to `backend/tests/test_overlays.py`:

```python
def test_overlay_round_trips_through_import(make_client, api):
    from tests.conftest import login, register

    _populated_overlay(api)
    doc = api.c.get("/api/export").json()

    bob = make_client()
    register(bob, "bob")
    login(bob, "bob")
    r = bob.post("/api/import", json=doc)
    assert r.status_code == 200, r.text

    overlays = bob.get("/api/overlays").json()
    assert len(overlays) == 1
    o = overlays[0]
    assert o["name"] == "mesh"
    assert o["provider"] == "netbird"
    assert o["subnet"] == "100.64.0.0/10"
    # Not exported, so not restored: the copy is the importer's own.
    assert o["external_source"] is None

    members = bob.get(f"/api/overlays/{o['id']}/members").json()
    assert len(members) == 3
    assert sum(1 for m in members if m["host_id"] is None) == 1
    assert sum(1 for m in members if m["is_router"]) == 2

    routes = bob.get(f"/api/overlays/{o['id']}/routes").json()
    assert len(routes) == 2
    assert {r["metric"] for r in routes} == {100, 200}
    assert all(r["network_id"] is not None for r in routes)

    # The redundancy set survived as a set: still one collapsed edge.
    topo = bob.get("/api/topology").json()
    route_edges = [e for e in topo["edges"] if e["kind"] == "overlay-route"]
    assert len(route_edges) == 1
    assert route_edges[0]["data"]["redundant"] is True


def test_import_rejects_a_dangling_overlay_ref(user_client):
    doc = {
        "$schema": "ipmaze/export/v1",
        "overlays": [
            {"_ref": "o_0", "name": "m", "provider": "p", "topology": "mesh"}
        ],
        "overlay_members": [
            {
                "_ref": "om_0",
                "overlay_ref": "o_NOPE",
                "name": "x",
                "kind": "unknown",
            }
        ],
    }
    r = user_client.post("/api/import", json=doc)
    assert r.status_code == 422, r.text
    assert "o_NOPE" in r.json()["detail"]
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_overlays.py -k "round_trips or dangling_overlay" -v`
Expected: FAIL — the import silently ignores the unknown keys, so `bob.get("/api/overlays")` returns `[]`

- [ ] **Step 3: Add the `*In` models to `backend/routers/transfer.py`**

After `SiteVpnIn`:

```python
class OverlayIn(BaseModel):
    model_config = _COMMON_CFG
    ref: str = Field(alias="_ref")
    name: str
    provider: str
    # Defaults so a document written before the field existed still
    # imports cleanly, exactly as HostIn.kind does.
    topology: str = "mesh"
    description: Optional[str] = None
    subnet: Optional[str] = None
    network_ref: Optional[str] = None


class OverlayMemberIn(BaseModel):
    model_config = _COMMON_CFG
    ref: str = Field(alias="_ref")
    overlay_ref: str
    host_ref: Optional[str] = None
    name: str
    kind: str = "unknown"
    overlay_ip: Optional[str] = None
    is_router: bool = False
    connected: bool = False
    last_seen: Optional[str] = None
    client_version: Optional[str] = None


class OverlayRouteIn(BaseModel):
    model_config = _COMMON_CFG
    overlay_ref: str
    subnet: str
    site_ref: str
    network_ref: Optional[str] = None
    router_member_ref: str
    metric: int = 9999
    masquerade: bool = True
    enabled: bool = True
```

- [ ] **Step 4: Add them to `ImportPayload`**

After `bonds`:

```python
    overlays: List[OverlayIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX)
    overlay_members: List[OverlayMemberIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX)
    overlay_routes: List[OverlayRouteIn] = Field(default_factory=list, max_length=_IMPORT_LIST_MAX)
```

- [ ] **Step 5: Validate the values through the model classes**

In the `_crud_validate` pass, after the `site_vpns` loop:

```python
    for o in payload.overlays:
        _crud_validate(
            OverlayBase, o,
            {
                "name": o.name, "provider": o.provider,
                "topology": o.topology, "description": o.description,
                "subnet": o.subnet,
            },
            f"Overlay '{o.name}'",
        )
    for m in payload.overlay_members:
        _crud_validate(
            OverlayMemberBase, m,
            {
                "name": m.name, "kind": m.kind,
                "overlay_ip": m.overlay_ip, "is_router": m.is_router,
                "connected": m.connected, "client_version": m.client_version,
            },
            f"Overlay member '{m.name}'",
        )
    for idx, r in enumerate(payload.overlay_routes):
        _crud_validate(
            OverlayRouteBase, r,
            {
                "subnet": r.subnet, "metric": r.metric,
                "masquerade": r.masquerade, "enabled": r.enabled,
            },
            f"Overlay route #{idx} ({r.subnet})",
        )
```

- [ ] **Step 6: Check ref integrity**

In the ref-integrity pass, after the network checks:

```python
    _check_unique([o.ref for o in payload.overlays], "overlay")
    _check_unique([m.ref for m in payload.overlay_members], "overlay member")
    overlay_refs = {o.ref for o in payload.overlays}
    overlay_member_refs = {m.ref for m in payload.overlay_members}

    for o in payload.overlays:
        if o.network_ref is not None and o.network_ref not in network_refs:
            raise HTTPException(
                status_code=422,
                detail=f"Overlay '{o.name}': network_ref '{o.network_ref}' does not match any network",
            )
    for m in payload.overlay_members:
        if m.overlay_ref not in overlay_refs:
            raise HTTPException(
                status_code=422,
                detail=f"Overlay member '{m.name}': overlay_ref '{m.overlay_ref}' does not match any overlay",
            )
        if m.host_ref is not None and m.host_ref not in host_refs:
            raise HTTPException(
                status_code=422,
                detail=f"Overlay member '{m.name}': host_ref '{m.host_ref}' does not match any host",
            )
    for idx, r in enumerate(payload.overlay_routes):
        label = f"Overlay route #{idx} ({r.subnet})"
        if r.overlay_ref not in overlay_refs:
            raise HTTPException(
                status_code=422,
                detail=f"{label}: overlay_ref '{r.overlay_ref}' does not match any overlay",
            )
        if r.site_ref not in site_refs:
            raise HTTPException(
                status_code=422,
                detail=f"{label}: site_ref '{r.site_ref}' does not match any site",
            )
        if r.network_ref is not None and r.network_ref not in network_refs:
            raise HTTPException(
                status_code=422,
                detail=f"{label}: network_ref '{r.network_ref}' does not match any network",
            )
        if r.router_member_ref not in overlay_member_refs:
            raise HTTPException(
                status_code=422,
                detail=f"{label}: router_member_ref '{r.router_member_ref}' does not match any overlay member",
            )
```

- [ ] **Step 7: Insert the rows**

At the end of the insert pass (after every host, network and interface exists, so all FK targets are present):

```python
    from datetime import datetime as _dt

    overlay_uuid: dict[str, UUID] = {}
    for o in payload.overlays:
        row = Overlay(
            tenant_id=tenant_id,
            **owner,
            name=o.name,
            provider=o.provider,
            topology=o.topology,
            description=o.description,
            subnet=o.subnet,
            network_id=network_uuid[o.network_ref] if o.network_ref else None,
        )
        session.add(row)
        session.flush()
        overlay_uuid[o.ref] = row.id

    overlay_member_uuid: dict[str, UUID] = {}
    for m in payload.overlay_members:
        row = OverlayMember(
            tenant_id=tenant_id,
            **owner,
            overlay_id=overlay_uuid[m.overlay_ref],
            host_id=host_uuid[m.host_ref] if m.host_ref else None,
            name=m.name,
            kind=m.kind,
            overlay_ip=m.overlay_ip,
            is_router=m.is_router,
            connected=m.connected,
            last_seen=_dt.fromisoformat(m.last_seen) if m.last_seen else None,
            client_version=m.client_version,
        )
        session.add(row)
        session.flush()
        overlay_member_uuid[m.ref] = row.id

    for r in payload.overlay_routes:
        row = OverlayRoute(
            tenant_id=tenant_id,
            **owner,
            overlay_id=overlay_uuid[r.overlay_ref],
            subnet=r.subnet,
            site_id=site_uuid[r.site_ref],
            network_id=network_uuid[r.network_ref] if r.network_ref else None,
            router_member_id=overlay_member_uuid[r.router_member_ref],
            metric=r.metric,
            masquerade=r.masquerade,
            enabled=r.enabled,
        )
        session.add(row)
```

Move `from datetime import datetime as _dt` to the module's import block if `transfer.py` does not already import `datetime`.

- [ ] **Step 8: Run the tests**

Run: `cd backend && uv run pytest tests/test_overlays.py tests/test_transfer.py -v`
Expected: PASS

- [ ] **Step 9: Run the whole suite**

Run: `cd backend && uv run pytest`
Expected: PASS

- [ ] **Step 10: Commit**

```bash
git add backend/routers/transfer.py backend/tests/test_overlays.py
git commit -m "$(cat <<'MSG'
feat(transfer): import overlays, members and routes

Inserted after hosts and networks so every FK target exists, with the
same ref-integrity checks the rest of the importer uses — a dangling ref
is a 422 naming it, not a silent drop. A member with no host_ref and a
route with no network_ref both import cleanly, since both are ordinary
states rather than missing data.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

### Task 11: Tenant scope and the hand-built overlay path

**Files:**
- Test: `backend/tests/test_overlays.py`
- Modify: `CLAUDE.md` (Repository layout / Gotchas)

**Interfaces:**
- Consumes: everything from Tasks 1-10.
- Produces: no new code — two end-to-end gates (tenant/service-account scoping, and an overlay with no integration behind it) plus the project documentation that keeps the invariants from being undone later.

Note: no existing test in `backend/tests/` exercises tenants or `ipmzt_` tokens, so the setup below is written from the API directly — `POST /api/tenants` takes `{name}`, `POST /api/tenants/{id}/tokens` takes `{name, role}` with role `manager` or `viewer` (never `admin`) and returns the cleartext token in `token`. A user token selects tenant scope with the `X-Tenant-ID` header; a service token is already bound to its tenant and must not send it.

- [ ] **Step 1: Write the tenant-scope test**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# Tenant scope and service-account ownership
# ---------------------------------------------------------------------

def test_tenant_scope_and_service_account_ownership(api, make_client):
    tenant = api.c.post("/api/tenants", json={"name": "acme"}).json()
    hdrs = {"X-Tenant-ID": tenant["id"]}

    # A tenant-scope overlay created by the human admin.
    r = api.c.post(
        "/api/overlays", json={"name": "human-mesh", "provider": "p"}, headers=hdrs
    )
    assert r.status_code == 201, r.text
    assert r.json()["tenant_id"] == tenant["id"]
    assert r.json()["user_id"] is not None

    # A service account creates rows attributed to the TOKEN, not a user.
    tok = api.c.post(
        f"/api/tenants/{tenant['id']}/tokens",
        json={"name": "agent", "role": "manager"},
    ).json()
    svc = make_client()
    auth = {"Authorization": f"Bearer {tok['token']}"}

    r = svc.post(
        "/api/overlays", json={"name": "agent-mesh", "provider": "p"}, headers=auth
    )
    assert r.status_code == 201, r.text
    row = r.json()
    assert row["tenant_id"] == tenant["id"]
    assert row["user_id"] is None
    assert row["created_by_token_id"] == tok["id"]

    # Every member of the tenant sees every row in it, whoever made it.
    assert {o["name"] for o in api.c.get("/api/overlays", headers=hdrs).json()} == {
        "human-mesh", "agent-mesh"
    }
    assert {o["name"] for o in svc.get("/api/overlays", headers=auth).json()} == {
        "human-mesh", "agent-mesh"
    }

    # Personal scope never mixes with tenant scope.
    assert api.c.get("/api/overlays").json() == []


def test_a_viewer_token_cannot_write_overlays(api, make_client):
    tenant = api.c.post("/api/tenants", json={"name": "acme"}).json()
    tok = api.c.post(
        f"/api/tenants/{tenant['id']}/tokens",
        json={"name": "ro", "role": "viewer"},
    ).json()
    svc = make_client()
    auth = {"Authorization": f"Bearer {tok['token']}"}

    r = svc.post("/api/overlays", json={"name": "m", "provider": "p"}, headers=auth)
    assert r.status_code == 403, r.text
    assert svc.get("/api/overlays", headers=auth).status_code == 200
```

- [ ] **Step 2: Run the tenant tests**

Run: `cd backend && uv run pytest tests/test_overlays.py -k "tenant_scope or viewer_token" -v`
Expected: PASS. These exercise `owner_fields()` and `scope_list()` — no overlay-specific code is involved, so a failure means an earlier task set `user_id` by hand or skipped `require_write`.

- [ ] **Step 3: Write the hand-built overlay test**

Append to `backend/tests/test_overlays.py`:

```python
# ---------------------------------------------------------------------
# The hand-built overlay (D10): no integration, no Network, no liveness
# ---------------------------------------------------------------------

def test_a_hand_built_overlay_produces_the_whole_view(api):
    """An operator running WireGuard from hand-written configs gets the
    same site-to-site view an integration would produce."""
    a = api.site("azzate")
    b = api.site("cerro")
    lan_a = api.network(a["id"], subnet="10.10.100.0/24")
    lan_b = api.network(b["id"], subnet="10.20.100.0/24")

    gw_a = api.host("gw-a")
    gw_b = api.host("gw-b")
    api.interface(gw_a["id"], "eth0", network_id=lan_a["id"], ip="10.10.100.1")
    api.interface(gw_b["id"], "eth0", network_id=lan_b["id"], ip="10.20.100.1")

    o = _overlay(api, name="wg", provider="wireguard")
    assert o["network_id"] is None
    assert o["external_source"] is None

    m_a = _member(
        api, o["id"], name="gw-a", kind="server",
        host_id=gw_a["id"], is_router=True, overlay_ip="10.99.0.1",
    )
    m_b = _member(
        api, o["id"], name="gw-b", kind="server",
        host_id=gw_b["id"], is_router=True, overlay_ip="10.99.0.2",
    )
    _member(api, o["id"], name="thinkpad", kind="user_device")

    _route(api, o["id"], a["id"], m_a["id"], subnet="10.10.100.0/24",
           network_id=lan_a["id"])
    _route(api, o["id"], b["id"], m_b["id"], subnet="10.20.100.0/24",
           network_id=lan_b["id"])

    topo = _topo(api)

    # Member edges exist, with the addresses the operator typed.
    member_edges = _edges(topo, "overlay-member")
    assert len(member_edges) == 3
    assert {e["data"]["overlay_ip"] for e in member_edges} == {
        "10.99.0.1", "10.99.0.2", None
    }

    # Nobody maintains `connected`, so every path reads as down — and the
    # routes and site edges are there all the same.
    route_edges = _edges(topo, "overlay-route")
    assert len(route_edges) == 2
    assert all(e["data"]["state"] == "down" for e in route_edges)

    assert _site_pairs(topo) == {
        frozenset((f"site:{a['id']}", f"site:{b['id']}"))
    }

    # Both gateways keep their real Site — no overlay Network to confuse
    # the derivation.
    assert _node(topo, f"host:{gw_a['id']}")["site_id"] == a["id"]
    assert _node(topo, f"host:{gw_b['id']}")["site_id"] == b["id"]
```

- [ ] **Step 4: Run the test**

Run: `cd backend && uv run pytest tests/test_overlays.py::test_a_hand_built_overlay_produces_the_whole_view -v`
Expected: PASS (no new implementation — this is a coverage gate, and a failure here means an earlier task took an integration-only shortcut)

- [ ] **Step 5: Run the whole suite**

Run: `cd backend && uv run pytest`
Expected: PASS

- [ ] **Step 6: Document the model in `CLAUDE.md`**

In the **Database / migrations** section, extend the resource list sentence to mention the new tables:

```
- The DB has a single user model (`User`) plus per-user-owned resources (sites, networks, hosts, vips, clusters, wifis, labels, interfaces, site_vpns, overlays + overlay_members + overlay_routes). Every protected query MUST filter by `user_id == user_data["user_id"]`.
```

And add three entries to **Gotchas / explicit "don'ts"**:

```
- Overlays (`overlay` / `overlay_member` / `overlay_route`) are PROVIDER-AGNOSTIC. `provider` is a free string and nothing in `backend/` may branch on it — no vendor names, no vendor API calls, no vendor naming conventions in core. Site resolution, host matching and subnet policy all belong to the integration that fills the tables. Spec: `docs/superpowers/specs/2026-09-08-overlay-model-design.md`.
- Nothing about an overlay's *state* is stored: redundancy, the active router, up/degraded/down and subnet containment are all derived in `topology.py` from the members' `connected` flag and the routes' metrics. Don't add a `is_primary`, an `active_router_id` or a stored site-pair table — a failover would falsify it immediately.
- `_host_site()` in `backend/routers/topology.py` MUST keep skipping interfaces on a network that is some overlay's `network_id`. An overlay network lives at one arbitrary Site for schema reasons; letting it vote makes every host that joins an overlay ambiguous and therefore site-less across the whole graph.
```

- [ ] **Step 7: Commit**

```bash
git add backend/tests/test_overlays.py CLAUDE.md
git commit -m "$(cat <<'MSG'
test(overlays): pin tenant scope and the hand-built overlay path

An overlay with no integration behind it — no external_source, no
Network, nobody maintaining `connected` — must still produce member
edges, routes and the site-to-site flow. This is the WireGuard-by-hand
case, and a failure here means something took an integration-only
shortcut. Tenant scope is pinned alongside it: a service-account token
creates rows with no owning user, attributed to the token, and every
member of the tenant sees them while personal scope never does.

Also records the three invariants in CLAUDE.md: core stays
provider-agnostic, overlay state is derived rather than stored, and
_host_site() must keep excluding overlay networks.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
MSG
)"
```

---

## Verification checklist

After Task 11, all of these must hold:

- [ ] `cd backend && uv run pytest` — full suite green.
- [ ] `cd backend && DATABASE_FILE=/tmp/x.db SECRET_KEY=0123456789abcdef0123456789abcdef uv run alembic upgrade head && DATABASE_FILE=/tmp/x.db SECRET_KEY=0123456789abcdef0123456789abcdef uv run alembic check` — "No new upgrade operations detected".
- [ ] `grep -rn "netbird\|tailscale\|wireguard\|wt0" backend/ --include="*.py" | grep -v tests/` returns **nothing**. Any hit is a D8 violation.
- [ ] `grep -rn "if .*provider" backend/ --include="*.py" | grep -v tests/` returns nothing. (Do NOT grep for `provider ==` — the `?provider=` list filter is a legitimate SQL comparison, not a behavioural branch, so that pattern only produces false positives.)
- [ ] `git log --oneline` shows 11 commits, each with a passing suite.
