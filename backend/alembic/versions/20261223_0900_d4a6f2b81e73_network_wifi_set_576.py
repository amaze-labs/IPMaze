"""network wifi set 576: a network has a SET of Wi-Fis

Before, a network had one Wi-Fi (`network.wifi_id`) or none, so two SSIDs on
one subnet could not be recorded. The column becomes rows of `network_wifi`:
every existing link is carried over.

Revision ID: d4a6f2b81e73
Revises: b3d7e9a15c42
Create Date: 2026-12-23 09:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

import db_types


# revision identifiers, used by Alembic.
revision: str = 'd4a6f2b81e73'
down_revision: Union[str, Sequence[str], None] = 'b3d7e9a15c42'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# This revision's columns, never the live model's (#547).
network = sa.table(
    'network',
    sa.column('id', sa.Uuid()),
    sa.column('wifi_id', sa.Uuid()),
    sa.column('updated_at', db_types.UtcDateTime()),
)
network_wifi = sa.table(
    'network_wifi',
    sa.column('network_id', sa.Uuid()),
    sa.column('wifi_id', sa.Uuid()),
    sa.column('created_at', db_types.UtcDateTime()),
)
wifi = sa.table('wifi', sa.column('id', sa.Uuid()), sa.column('ssid', sa.String()))


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        'network_wifi',
        sa.Column('network_id', sa.Uuid(), nullable=False),
        sa.Column('wifi_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', db_types.UtcDateTime(), nullable=False),
        sa.ForeignKeyConstraint(['network_id'], ['network.id'], name='fk_network_wifi_network_id_network', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['wifi_id'], ['wifi.id'], name='fk_network_wifi_wifi_id_wifi', ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('network_id', 'wifi_id'),
    )
    with op.batch_alter_table('network_wifi', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_network_wifi_network_id'), ['network_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_network_wifi_wifi_id'), ['wifi_id'], unique=False)

    # Nobody recorded when a link was made: at the latest, when its network
    # was last written.
    op.execute(
        network_wifi.insert().from_select(
            ['network_id', 'wifi_id', 'created_at'],
            sa.select(network.c.id, network.c.wifi_id, network.c.updated_at).where(network.c.wifi_id.is_not(None)),
        )
    )

    # The column's foreign key has no name (initial schema): it goes with it.
    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_network_wifi_id'))
        batch_op.drop_column('wifi_id')


def downgrade() -> None:
    """Downgrade schema. One Wi-Fi fits: a network with several keeps the
    first by SSID, and an interface on one of the others is disconnected —
    the older code refuses an interface on a Wi-Fi its network doesn't have."""
    with op.batch_alter_table('network', schema=None) as batch_op:
        batch_op.add_column(sa.Column('wifi_id', sa.Uuid(), nullable=True))
        batch_op.create_foreign_key('fk_network_wifi_id_wifi', 'wifi', ['wifi_id'], ['id'], ondelete='SET NULL')
        batch_op.create_index(batch_op.f('ix_network_wifi_id'), ['wifi_id'], unique=False)

    first = (
        sa.select(network_wifi.c.wifi_id)
        .select_from(network_wifi.join(wifi, wifi.c.id == network_wifi.c.wifi_id))
        .where(network_wifi.c.network_id == network.c.id)
        .order_by(wifi.c.ssid, wifi.c.id)
        .limit(1)
        .scalar_subquery()
    )
    op.execute(network.update().values(wifi_id=first))

    interface = sa.table(
        'interface', sa.column('id', sa.Uuid()), sa.column('network_id', sa.Uuid()), sa.column('wifi_id', sa.Uuid())
    )
    interface_wifi_ap = sa.table('interface_wifi_ap', sa.column('interface_id', sa.Uuid()))
    kept = sa.exists().where(network.c.id == interface.c.network_id, network.c.wifi_id == interface.c.wifi_id)
    off = sa.select(interface.c.id).where(interface.c.wifi_id.is_not(None), ~kept)
    op.execute(interface_wifi_ap.delete().where(interface_wifi_ap.c.interface_id.in_(off)))
    op.execute(interface.update().where(interface.c.wifi_id.is_not(None), ~kept).values(wifi_id=None))

    with op.batch_alter_table('network_wifi', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_network_wifi_wifi_id'))
        batch_op.drop_index(batch_op.f('ix_network_wifi_network_id'))
    op.drop_table('network_wifi')
