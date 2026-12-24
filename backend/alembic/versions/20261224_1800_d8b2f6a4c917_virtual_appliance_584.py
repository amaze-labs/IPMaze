"""virtual appliance 584: a router or a switch that runs as a VM

A virtual appliance says which nodes it may run on (`appliance_parent`) and
which one it runs on now, and its ports are virtual NICs: a MAC, the bridges
they are on (`appliance_port_bridge`). A public address can be on an
appliance's port. The host role `router` goes: it only ever existed in preview
builds, and those hosts keep everything else, their Internet lines included.

Additive for the version before, which keeps serving on this schema: it never
reads the new columns, and what its deletes take with them in the new tables is
the foreign keys' work.

Revision ID: d8b2f6a4c917
Revises: c5d9e3a1f784
Create Date: 2026-12-24 18:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'd8b2f6a4c917'
down_revision: Union[str, Sequence[str], None] = 'c5d9e3a1f784'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

ONE_HOLDER = 'ck_public_address_one_holder'


def _lock() -> None:
    """Every lock of the whole change, before its first statement. The tables
    the version before only reads on its way to an interface come first."""
    if op.get_bind().dialect.name == 'postgresql':
        op.execute('LOCK TABLE network_appliance, appliance_port, public_address IN ACCESS EXCLUSIVE MODE')
        op.execute('LOCK TABLE host, interface IN SHARE ROW EXCLUSIVE MODE')


def upgrade() -> None:
    """Upgrade schema."""
    _lock()
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.add_column(sa.Column('virtual', sa.Boolean(), nullable=False, server_default='0'))
        batch_op.add_column(sa.Column('parent_host_id', sa.Uuid(), nullable=True))
        batch_op.create_index(batch_op.f('ix_network_appliance_parent_host_id'), ['parent_host_id'], unique=False)
        batch_op.create_foreign_key(
            'fk_network_appliance_parent_host_id_host', 'host', ['parent_host_id'], ['id'], ondelete='SET NULL'
        )
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.add_column(sa.Column('mac', sa.String(length=17), nullable=True))
    op.create_table(
        'appliance_parent',
        sa.Column('appliance_id', sa.Uuid(), nullable=False),
        sa.Column('host_id', sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ['appliance_id'], ['network_appliance.id'],
            name='fk_appliance_parent_appliance_id_network_appliance', ondelete='CASCADE',
        ),
        sa.ForeignKeyConstraint(['host_id'], ['host.id'], name='fk_appliance_parent_host_id_host', ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('appliance_id', 'host_id'),
    )
    with op.batch_alter_table('appliance_parent', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_appliance_parent_host_id'), ['host_id'], unique=False)
    op.create_table(
        'appliance_port_bridge',
        sa.Column('port_id', sa.Uuid(), nullable=False),
        sa.Column('bridge_interface_id', sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ['port_id'], ['appliance_port.id'],
            name='fk_appliance_port_bridge_port_id_appliance_port', ondelete='CASCADE',
        ),
        sa.ForeignKeyConstraint(
            ['bridge_interface_id'], ['interface.id'],
            name='fk_appliance_port_bridge_bridge_interface_id_interface', ondelete='CASCADE',
        ),
        sa.PrimaryKeyConstraint('port_id', 'bridge_interface_id'),
    )
    with op.batch_alter_table('appliance_port_bridge', schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f('ix_appliance_port_bridge_bridge_interface_id'), ['bridge_interface_id'], unique=False
        )
    with op.batch_alter_table('public_address', schema=None) as batch_op:
        batch_op.add_column(sa.Column('port_id', sa.Uuid(), nullable=True))
        batch_op.create_index(batch_op.f('ix_public_address_port_id'), ['port_id'], unique=False)
        batch_op.create_foreign_key(
            'fk_public_address_port_id_appliance_port', 'appliance_port', ['port_id'], ['id'], ondelete='SET NULL'
        )
        batch_op.drop_constraint(ONE_HOLDER, type_='check')
        batch_op.create_check_constraint(
            ONE_HOLDER,
            '(interface_id IS NULL AND vip_id IS NULL) OR (interface_id IS NULL AND port_id IS NULL) '
            'OR (vip_id IS NULL AND port_id IS NULL)',
        )
    host = sa.table('host', sa.column('role', sa.String()))
    op.execute(host.update().where(host.c.role == 'router').values(role=None))


def downgrade() -> None:
    """Downgrade schema."""
    _lock()
    with op.batch_alter_table('public_address', schema=None) as batch_op:
        batch_op.drop_constraint(ONE_HOLDER, type_='check')
        batch_op.create_check_constraint(ONE_HOLDER, 'interface_id IS NULL OR vip_id IS NULL')
        batch_op.drop_constraint('fk_public_address_port_id_appliance_port', type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_public_address_port_id'))
        batch_op.drop_column('port_id')
    op.drop_table('appliance_port_bridge')
    op.drop_table('appliance_parent')
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.drop_column('mac')
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.drop_constraint('fk_network_appliance_parent_host_id_host', type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_network_appliance_parent_host_id'))
        batch_op.drop_column('parent_host_id')
        batch_op.drop_column('virtual')
