"""subnet cloud network

The virtual network of a subnet at a cloud site (#717), recorded on the subnet
and no longer read off the virtual network's ranges. Each subnet inside one
gets the answer it had.

Revision ID: 4be1d7c06a52
Revises: 9227ee86a491
Create Date: 2026-12-29 15:00:00.000000

"""
import json
from ipaddress import ip_network
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '4be1d7c06a52'
down_revision: Union[str, Sequence[str], None] = '9227ee86a491'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _lock() -> None:
    """Every lock of the whole change, before its first statement."""
    if op.get_bind().dialect.name == 'postgresql':
        op.execute('LOCK TABLE network, network_appliance IN ACCESS EXCLUSIVE MODE')


def upgrade() -> None:
    """Upgrade schema."""
    _lock()
    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.add_column(sa.Column('cloud_network_id', sa.Uuid(), nullable=True))
        batch_op.create_index(batch_op.f('ix_network_cloud_network_id'), ['cloud_network_id'], unique=False)
        batch_op.create_foreign_key(
            'fk_network_cloud_network_id_network_appliance', 'network_appliance',
            ['cloud_network_id'], ['id'], ondelete='SET NULL',
        )
    _record_what_was_derived()


def _record_what_was_derived() -> None:
    bind = op.get_bind()
    network = sa.table(
        'network', sa.column('id', sa.Uuid()), sa.column('site_id', sa.Uuid()), sa.column('subnet', sa.String()),
        sa.column('kind', sa.String()), sa.column('cloud_network_id', sa.Uuid()),
    )
    appliance = sa.table(
        'network_appliance', sa.column('id', sa.Uuid()), sa.column('site_id', sa.Uuid()),
        sa.column('kind', sa.String()), sa.column('ranges', sa.JSON()),
    )
    # The ranges of one site never overlapped until here: one answer at most.
    for vnet in bind.execute(
        sa.select(appliance.c.id, appliance.c.site_id, appliance.c.ranges).where(appliance.c.kind == 'vnet')
    ).all():
        values = json.loads(vnet.ranges) if isinstance(vnet.ranges, str) else vnet.ranges
        ranges = [ip_network(value) for value in values or ()]
        inside = [
            n.id for n in bind.execute(
                sa.select(network.c.id, network.c.subnet)
                .where(network.c.site_id == vnet.site_id, network.c.kind == 'site')
            ).all()
            if any(ip_network(n.subnet, strict=False).subnet_of(r) for r in ranges)
        ]
        for network_id in inside:
            bind.execute(sa.update(network).where(network.c.id == network_id).values(cloud_network_id=vnet.id))


def downgrade() -> None:
    """Downgrade schema."""
    _lock()
    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.drop_constraint('fk_network_cloud_network_id_network_appliance', type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_network_cloud_network_id'))
        batch_op.drop_column('cloud_network_id')
