"""mesh networks

Revision ID: a7c8b7d78edf
Revises: 1b4cec221085
Create Date: 2026-11-08 12:00:00.000000

#343: a network has a `kind` (`site` | `mesh`); a mesh network is an
overlay's range and belongs to no Site, so `network.site_id` becomes
nullable. An overlay route gets an optional `name`. The personal
unique-subnet index applies to site networks only (M13).

Data (M9 / M12): every network an overlay points at becomes a mesh network,
but only when it is CLEAN — exactly one overlay references it and it carries
no VIP, appliance management address, reservation, DHCP interface or Wi-Fi
client. Anything else stays a site network (a "legacy link", still kept out
of site rules by `overlay.network_id`). Nothing is deleted on upgrade; each
conversion and each skip is logged.
"""
import logging
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy import text
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'a7c8b7d78edf'
down_revision: Union[str, Sequence[str], None] = '1b4cec221085'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

log = logging.getLogger("alembic.runtime.migration")

_INDEX = "uq_network_personal_subnet"

# Why a network can't become a mesh: (reason, query counting the offending
# rows for :n). A mesh range holds peers' interfaces only (M10), so any of
# these would pull it back into a site-only read model.
_BLOCKERS = [
    ("more than one overlay uses it",
     "SELECT count(*) - 1 FROM overlay WHERE network_id = :n"),
    ("a VIP is on it",
     "SELECT count(*) FROM vip WHERE network_id = :n"),
    ("an appliance's management address is on it",
     "SELECT count(*) FROM network_appliance WHERE management_network_id = :n"),
    ("an address is reserved on it",
     "SELECT count(*) FROM ip_reservation WHERE network_id = :n"),
    ("a DHCP interface is on it",
     "SELECT count(*) FROM interface WHERE network_id = :n AND addressing = 'dhcp'"),
    ("a Wi-Fi client is on it",
     "SELECT count(*) FROM interface WHERE network_id = :n AND wifi_id IS NOT NULL"),
]


def _create_index(where: str) -> None:
    op.create_index(
        _INDEX, "network", ["user_id", "subnet"], unique=True,
        sqlite_where=text(where), postgresql_where=text(where),
    )


def _convert_clean_overlay_networks(bind) -> None:
    ids = [r[0] for r in bind.execute(text(
        "SELECT DISTINCT network_id FROM overlay WHERE network_id IS NOT NULL"
    )).fetchall()]
    for n in ids:
        row = bind.execute(
            text("SELECT subnet FROM network WHERE id = :n"), {"n": n}
        ).fetchone()
        if row is None:  # a dangling pointer: nothing to convert
            continue
        subnet = row[0]
        reasons = [
            reason for reason, sql in _BLOCKERS
            if bind.execute(text(sql), {"n": n}).scalar() > 0
        ]
        if reasons:
            log.warning(
                "network %s (%s) stays a site network: %s",
                n, subnet, "; ".join(reasons),
            )
            continue
        bind.execute(text(
            "UPDATE network SET kind = 'mesh', site_id = NULL, gateway = NULL, "
            "dhcp_start = NULL, dhcp_end = NULL, dhcp_dns = NULL, vlan = NULL, "
            "wifi_id = NULL WHERE id = :n"
        ), {"n": n})
        bind.execute(text(
            "UPDATE overlay_route SET network_id = NULL WHERE network_id = :n"
        ), {"n": n})
        # When the two disagree, the network's subnet wins (M12).
        bind.execute(text(
            "UPDATE overlay SET subnet = :s WHERE network_id = :n"
        ), {"s": subnet, "n": n})
        log.info("network %s (%s) is now a mesh network", n, subnet)


def upgrade() -> None:
    """Upgrade schema."""
    # Dropped before the batch rebuild and recreated after it: a partial
    # index's WHERE is not guaranteed to survive SQLite's reflection.
    op.drop_index(_INDEX, table_name="network")

    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.add_column(sa.Column('kind', sqlmodel.sql.sqltypes.AutoString(length=8), server_default='site', nullable=False))
        batch_op.alter_column('site_id',
               existing_type=sa.CHAR(length=32),
               nullable=True)

    with op.batch_alter_table('overlay_route', schema=None) as batch_op:
        batch_op.add_column(sa.Column('name', sqlmodel.sql.sqltypes.AutoString(length=120), nullable=True))

    _convert_clean_overlay_networks(op.get_bind())

    # Mesh ranges are exempt (M13): two meshes both default to 100.64.0.0/10.
    _create_index("tenant_id IS NULL AND kind = 'site'")


def downgrade() -> None:
    """Downgrade schema.

    A mesh network can't regain a site, and `site_id` goes back to NOT NULL,
    so mesh networks are DELETED, with the interfaces on them. Foreign keys
    are off during migrations (alembic/env.py), so no ON DELETE runs: the
    rows that point at those interfaces and networks are handled by hand,
    following each foreign key's own ON DELETE, before the networks go.
    A bond whose device row is among those interfaces goes too (a bond with
    no device would be stranded): its members are ungrouped first, the
    bond's own SET NULL on `bond_id`.
    """
    bind = op.get_bind()
    mesh = "SELECT id FROM network WHERE kind = 'mesh'"
    ifaces = f"SELECT id FROM interface WHERE network_id IN ({mesh})"
    bonds = (
        f"SELECT represents_bond_id FROM interface WHERE network_id IN ({mesh}) "
        "AND represents_bond_id IS NOT NULL"
    )
    for sql in (
        f"UPDATE interface SET bond_id = NULL, bond_order = NULL WHERE bond_id IN ({bonds})",
        f"UPDATE appliance_port SET bond_id = NULL, bond_order = NULL WHERE bond_id IN ({bonds})",
        f"DELETE FROM bond WHERE id IN ({bonds})",
        f"DELETE FROM host_link WHERE interface_a_id IN ({ifaces}) OR interface_b_id IN ({ifaces})",
        f"DELETE FROM interface_bridge WHERE vm_interface_id IN ({ifaces}) OR bridge_interface_id IN ({ifaces})",
        f"DELETE FROM appliance_link WHERE peer_interface_id IN ({ifaces})",
        f"UPDATE interface SET bridged_to_interface_id = NULL WHERE bridged_to_interface_id IN ({ifaces})",
        f"DELETE FROM interface WHERE network_id IN ({mesh})",
        f"UPDATE overlay SET network_id = NULL WHERE network_id IN ({mesh})",
        f"UPDATE overlay_route SET network_id = NULL WHERE network_id IN ({mesh})",
        f"UPDATE network_appliance SET management_network_id = NULL WHERE management_network_id IN ({mesh})",
        f"DELETE FROM vip WHERE network_id IN ({mesh})",
        f"DELETE FROM ip_reservation WHERE network_id IN ({mesh})",
        "DELETE FROM network WHERE kind = 'mesh'",
    ):
        bind.execute(text(sql))

    op.drop_index(_INDEX, table_name="network")

    with op.batch_alter_table('overlay_route', schema=None) as batch_op:
        batch_op.drop_column('name')

    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.alter_column('site_id',
               existing_type=sa.CHAR(length=32),
               nullable=False)
        batch_op.drop_column('kind')

    _create_index("tenant_id IS NULL")
