"""appliance address 624: every address of an appliance

An appliance had one address, its management one. The further ones are rows of
`appliance_address`. Additive only, and empty at first: the version before
keeps serving on this schema without knowing the table, so what its deletes
take with them (an appliance, a network, a site, an account, a workspace) and
what they leave (an address whose port is gone) is the foreign keys' work.

Revision ID: c5d9e3a1f784
Revises: f2a8c6e0b471
Create Date: 2026-12-24 10:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c5d9e3a1f784'
down_revision: Union[str, Sequence[str], None] = 'f2a8c6e0b471'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    if op.get_bind().dialect.name == 'postgresql':
        # What the foreign keys take, all of it before the first change.
        op.execute('LOCK TABLE network, network_appliance, appliance_port IN SHARE ROW EXCLUSIVE MODE')
    op.create_table(
        'appliance_address',
        sa.Column('network_id', sa.Uuid(), nullable=False),
        sa.Column('ip', sa.String(length=45), nullable=False),
        sa.Column('appliance_id', sa.Uuid(), nullable=False),
        sa.Column('port_id', sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(['network_id'], ['network.id'], name='fk_appliance_address_network_id_network', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['appliance_id'], ['network_appliance.id'], name='fk_appliance_address_appliance_id_network_appliance', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['port_id'], ['appliance_port.id'], name='fk_appliance_address_port_id_appliance_port', ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('network_id', 'ip'),
    )
    with op.batch_alter_table('appliance_address', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_appliance_address_appliance_id'), ['appliance_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_appliance_address_port_id'), ['port_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table('appliance_address')
