"""cloud components

What a provider runs at a cloud site (#717): the ranges of a virtual network,
the virtual network a component belongs to, the way out of a subnet, a public
address on a component, and the region and zone of the site. Only new columns: nothing recorded changes.

Revision ID: 9227ee86a491
Revises: c0ae8cfde6c1
Create Date: 2026-12-29 09:49:20.082498

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '9227ee86a491'
down_revision: Union[str, Sequence[str], None] = 'c0ae8cfde6c1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


ONE_HOLDER = 'ck_public_address_one_holder'
CLOUD_KINDS = ('vnet', 'igw', 'natgw', 'vpngw', 'lb')


def _lock() -> None:
    """Every lock of the whole change, before its first statement."""
    if op.get_bind().dialect.name == 'postgresql':
        op.execute('LOCK TABLE site, network, network_appliance, public_address IN ACCESS EXCLUSIVE MODE')


def upgrade() -> None:
    """Upgrade schema."""
    _lock()
    with op.batch_alter_table('site', schema=None) as batch_op:
        batch_op.add_column(sa.Column('region', sqlmodel.sql.sqltypes.AutoString(length=120), nullable=True))
        batch_op.add_column(sa.Column('zone', sqlmodel.sql.sqltypes.AutoString(length=120), nullable=True))
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.add_column(sa.Column('ranges', sa.JSON(none_as_null=True), nullable=True))
        batch_op.add_column(sa.Column('cloud_network_id', sa.Uuid(), nullable=True))
        batch_op.create_index(batch_op.f('ix_network_appliance_cloud_network_id'), ['cloud_network_id'], unique=False)
        batch_op.create_foreign_key(
            'fk_network_appliance_cloud_network_id_network_appliance', 'network_appliance',
            ['cloud_network_id'], ['id'], ondelete='SET NULL',
        )
    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.add_column(sa.Column('way_out_id', sa.Uuid(), nullable=True))
        batch_op.add_column(sa.Column('no_way_out', sa.Boolean(), server_default='0', nullable=False))
        batch_op.create_index(batch_op.f('ix_network_way_out_id'), ['way_out_id'], unique=False)
        batch_op.create_foreign_key(
            'fk_network_way_out_id_network_appliance', 'network_appliance', ['way_out_id'], ['id'], ondelete='SET NULL'
        )
    with op.batch_alter_table('public_address', schema=None) as batch_op:
        batch_op.add_column(sa.Column('appliance_id', sa.Uuid(), nullable=True))
        batch_op.create_index(batch_op.f('ix_public_address_appliance_id'), ['appliance_id'], unique=False)
        batch_op.create_foreign_key(
            'fk_public_address_appliance_id_network_appliance', 'network_appliance', ['appliance_id'], ['id'],
            ondelete='SET NULL',
        )
        batch_op.drop_constraint(ONE_HOLDER, type_='check')
        batch_op.create_check_constraint(
            ONE_HOLDER,
            "(CASE WHEN interface_id IS NULL THEN 0 ELSE 1 END) + (CASE WHEN vip_id IS NULL THEN 0 ELSE 1 END) "
            "+ (CASE WHEN port_id IS NULL THEN 0 ELSE 1 END) + (CASE WHEN appliance_id IS NULL THEN 0 ELSE 1 END) "
            "<= 1",
        )


def downgrade() -> None:
    """Downgrade schema."""
    _lock()
    with op.batch_alter_table('public_address', schema=None) as batch_op:
        batch_op.drop_constraint(ONE_HOLDER, type_='check')
        batch_op.create_check_constraint(
            ONE_HOLDER,
            '(interface_id IS NULL AND vip_id IS NULL) OR (interface_id IS NULL AND port_id IS NULL) '
            'OR (vip_id IS NULL AND port_id IS NULL)',
        )
        batch_op.drop_constraint('fk_public_address_appliance_id_network_appliance', type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_public_address_appliance_id'))
        batch_op.drop_column('appliance_id')
    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.drop_constraint('fk_network_way_out_id_network_appliance', type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_network_way_out_id'))
        batch_op.drop_column('no_way_out')
        batch_op.drop_column('way_out_id')
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.drop_constraint('fk_network_appliance_cloud_network_id_network_appliance', type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_network_appliance_cloud_network_id'))
        batch_op.drop_column('cloud_network_id')
        batch_op.drop_column('ranges')
    with op.batch_alter_table('site', schema=None) as batch_op:
        batch_op.drop_column('zone')
        batch_op.drop_column('region')
    # The version before knows none of these kinds. Their addresses and their
    # places on a mesh first: no cascade runs while SQLite's foreign keys are off.
    appliance = sa.table('network_appliance', sa.column('id', sa.Uuid()), sa.column('kind', sa.String()))
    address = sa.table('appliance_address', sa.column('appliance_id', sa.Uuid()))
    gone = sa.select(appliance.c.id).where(appliance.c.kind.in_(CLOUD_KINDS))
    op.execute(address.delete().where(address.c.appliance_id.in_(gone)))
    member = sa.table('overlay_member', sa.column('id', sa.Uuid()), sa.column('appliance_id', sa.Uuid()))
    route = sa.table('overlay_route', sa.column('router_member_id', sa.Uuid()))
    members = sa.select(member.c.id).where(member.c.appliance_id.in_(gone))
    op.execute(route.delete().where(route.c.router_member_id.in_(members)))
    op.execute(member.delete().where(member.c.appliance_id.in_(gone)))
    op.execute(appliance.delete().where(appliance.c.kind.in_(CLOUD_KINDS)))
