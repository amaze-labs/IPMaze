"""per-scope uniqueness partial indexes

Revision ID: 1dd7d9a1f356
Revises: b5e7b0174f8a
Create Date: 2026-06-04 10:12:17.187554

Replaces the per-user UniqueConstraints with per-OWNING-SCOPE partial unique
indexes: per-user for personal rows (tenant_id IS NULL) and per-tenant for
tenant rows (tenant_id IS NOT NULL). This lets a user keep an independent
personal and tenant namespace, while preventing two members of one tenant
from creating internal duplicates.

Network gets the personal index only — a CIDR can't be safely auto-renamed,
so tenant subnet uniqueness is enforced in the router, not the DB.

Ordering note: we DROP the old (user_id, field) constraints BEFORE the data
dedup. The dedup renames in-tenant duplicates, and a generated name could
otherwise collide with the SAME user's row elsewhere under the legacy
(user_id, field) constraint. Dropping first removes that interference; the
tenant partial indexes are only created AFTER the dedup, as required.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy import text
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '1dd7d9a1f356'
down_revision: Union[str, Sequence[str], None] = 'b5e7b0174f8a'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# (table, field, old_constraint_name)
_NAMED = [
    ("site", "name", "uq_site_user_name"),
    ("host", "hostname", "uq_host_user_hostname"),
    ("vip", "hostname", "uq_vip_user_hostname"),
    ("label", "name", "uq_label_user_name"),
    ("cluster", "name", "uq_cluster_user_name"),
]
# Tables whose in-tenant duplicates can be auto-renamed (everything but
# network, whose value is a CIDR).
_DEDUP = _NAMED

# Personal partial unique indexes (one per table, incl. network).
_PERSONAL = [
    ("uq_site_personal_name", "site", ["user_id", "name"]),
    ("uq_host_personal_hostname", "host", ["user_id", "hostname"]),
    ("uq_vip_personal_hostname", "vip", ["user_id", "hostname"]),
    ("uq_label_personal_name", "label", ["user_id", "name"]),
    ("uq_cluster_personal_name", "cluster", ["user_id", "name"]),
    ("uq_network_personal_subnet", "network", ["user_id", "subnet"]),
]
# Tenant partial unique indexes (NOT network — see module docstring).
_TENANT = [
    ("uq_site_tenant_name", "site", ["tenant_id", "name"]),
    ("uq_host_tenant_hostname", "host", ["tenant_id", "hostname"]),
    ("uq_vip_tenant_hostname", "vip", ["tenant_id", "hostname"]),
    ("uq_label_tenant_name", "label", ["tenant_id", "name"]),
    ("uq_cluster_tenant_name", "cluster", ["tenant_id", "name"]),
]


def _dedup_tenant_duplicates(bind, table: str, field: str) -> None:
    """Rename in-tenant duplicate `field` values (tenant rows only) by
    appending ' (2)', ' (3)', … until unique within the (tenant_id, field)
    group, keeping the earliest row (by created_at, id) unchanged."""
    rows = bind.execute(
        text(
            f"SELECT id, tenant_id, {field} FROM {table} "
            f"WHERE tenant_id IS NOT NULL "
            f"ORDER BY tenant_id, created_at, id"
        )
    ).fetchall()

    # Every value currently present per tenant — so a generated suffix never
    # collides with an existing row that simply appears later in iteration.
    used = {(r[1], r[2]) for r in rows}
    kept: set = set()
    for rid, tenant_id, value in ((r[0], r[1], r[2]) for r in rows):
        key = (tenant_id, value)
        if key not in kept:
            kept.add(key)
            continue
        n = 2
        while (tenant_id, f"{value} ({n})") in used:
            n += 1
        new_value = f"{value} ({n})"
        used.add((tenant_id, new_value))
        kept.add((tenant_id, new_value))
        bind.execute(
            text(f"UPDATE {table} SET {field} = :v WHERE id = :id"),
            {"v": new_value, "id": rid},
        )


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()

    # 1. Drop the legacy per-user UniqueConstraints first (batch mode), so the
    #    dedup renames can't trip over the (user_id, field) constraint.
    for table, _field, old_name in _NAMED:
        with op.batch_alter_table(table, schema=None) as batch_op:
            batch_op.drop_constraint(old_name, type_="unique")
    with op.batch_alter_table("network", schema=None) as batch_op:
        batch_op.drop_constraint("uq_network_user_subnet", type_="unique")

    # 2. Dedup in-tenant duplicates BEFORE creating the tenant indexes.
    for table, field in [(t, f) for t, f, _ in _DEDUP]:
        _dedup_tenant_duplicates(bind, table, field)

    # 3. Create the partial unique indexes.
    for name, table, cols in _PERSONAL:
        op.create_index(
            name, table, cols, unique=True,
            sqlite_where=text("tenant_id IS NULL"),
            postgresql_where=text("tenant_id IS NULL"),
        )
    for name, table, cols in _TENANT:
        op.create_index(
            name, table, cols, unique=True,
            sqlite_where=text("tenant_id IS NOT NULL"),
            postgresql_where=text("tenant_id IS NOT NULL"),
        )


def downgrade() -> None:
    """Downgrade schema.

    Drops the partial indexes and restores the legacy per-user constraints.
    No un-rename is attempted (the suffixed names are harmless). Restoring a
    constraint may fail if cross-scope data now violates the old
    (user_id, field) uniqueness — an inherent limitation of going back.
    """
    for name, table, _cols in _TENANT:
        op.drop_index(name, table_name=table)
    for name, table, _cols in _PERSONAL:
        op.drop_index(name, table_name=table)

    with op.batch_alter_table("network", schema=None) as batch_op:
        batch_op.create_unique_constraint(
            "uq_network_user_subnet", ["user_id", "subnet"]
        )
    for table, field, old_name in _NAMED:
        with op.batch_alter_table(table, schema=None) as batch_op:
            batch_op.create_unique_constraint(old_name, ["user_id", field])
