"""the routers that hold a VIP

Recorded per VIP (#664) instead of deduced. What was deduced until now is
recorded once, where it leaves no doubt: of three routers or more nobody can
say which ones hold the VIP, so it has none and says so. An older document
gets the same at its import (`record_deduced_routers`,
`routers/_router_pair.py`): change both together.

During a rolling update the version before doesn't know the table, and may put
in a cluster a VIP that has routers here: on PostgreSQL a trigger drops them,
that choice wins (on SQLite two versions never run at once). The next release
drops the trigger.

Revision ID: 24a33255d725
Revises: 9f9995d403df
Create Date: 2026-12-29 20:05:19.281642

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '24a33255d725'
down_revision: Union[str, Sequence[str], None] = '9f9995d403df'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# A VIP of no cluster and a router of its network's site with an address on
# that network, when the VIP
# - is the network's gateway, and they are at most two. With more they were all
#   shown as a pair, a router that has nothing to do with it included;
# - or has as its IP the public address, on nobody, of that router's line: the
#   two were let share it. Only the line's router: its partner was never shown.
_DEDUCED = """
INSERT INTO vip_appliance (vip_id, appliance_id)
SELECT c.vip_id, c.appliance_id
FROM (
  SELECT v.id AS vip_id, v.ip AS ip, n.gateway AS gateway, a.id AS appliance_id,
    count(*) OVER (PARTITION BY v.id) AS routers
  FROM vip v
  JOIN network n ON n.id = v.network_id
  JOIN network_appliance a ON a.site_id = n.site_id
  WHERE v.cluster_id IS NULL
    AND a.kind = 'router'
    AND (
      (a.management_network_id = n.id AND a.management_ip IS NOT NULL)
      OR EXISTS (SELECT 1 FROM appliance_address x WHERE x.appliance_id = a.id AND x.network_id = n.id)
    )
) c
WHERE (c.ip = c.gateway AND c.routers <= 2)
  OR EXISTS (
    SELECT 1 FROM public_address p
    JOIN uplink u ON u.id = p.uplink_id
    JOIN appliance_port t ON t.id = u.port_id
    WHERE t.appliance_id = c.appliance_id AND p.address = c.ip
      AND p.interface_id IS NULL AND p.vip_id IS NULL AND p.port_id IS NULL AND p.appliance_id IS NULL
  )
"""

FOLLOW = (
    """CREATE FUNCTION vip_appliance_yield_to_cluster() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        DELETE FROM vip_appliance WHERE vip_id = NEW.id;
        RETURN NULL;
    END $$""",
    """CREATE TRIGGER vip_appliance_yield_to_cluster AFTER UPDATE OF cluster_id ON vip
    FOR EACH ROW WHEN (NEW.cluster_id IS NOT NULL AND OLD.cluster_id IS DISTINCT FROM NEW.cluster_id)
    EXECUTE FUNCTION vip_appliance_yield_to_cluster()""",
)


def upgrade() -> None:
    """Upgrade schema."""
    postgresql = op.get_bind().dialect.name == 'postgresql'
    if postgresql:
        # Every lock before the first change. Reads go on.
        op.execute(
            'LOCK TABLE network, vip, network_appliance, appliance_address, appliance_port, uplink, public_address '
            'IN SHARE ROW EXCLUSIVE MODE'
        )
    op.create_table(
        'vip_appliance',
        sa.Column('vip_id', sa.Uuid(), nullable=False),
        sa.Column('appliance_id', sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ['appliance_id'], ['network_appliance.id'],
            name='fk_vip_appliance_appliance_id_network_appliance', ondelete='CASCADE',
        ),
        sa.ForeignKeyConstraint(['vip_id'], ['vip.id'], name='fk_vip_appliance_vip_id_vip', ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('vip_id', 'appliance_id'),
    )
    op.create_index(op.f('ix_vip_appliance_appliance_id'), 'vip_appliance', ['appliance_id'], unique=False)
    op.execute(_DEDUCED)
    if postgresql:
        for statement in FOLLOW:
            op.execute(statement)


def downgrade() -> None:
    """Downgrade schema.

    The version before works the pairs out by itself: only a choice that
    differs from its rule is lost."""
    if op.get_bind().dialect.name == 'postgresql':
        op.execute('DROP FUNCTION vip_appliance_yield_to_cluster CASCADE')
    op.drop_table('vip_appliance')
