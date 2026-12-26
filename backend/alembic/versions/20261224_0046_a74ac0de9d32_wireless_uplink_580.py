"""wireless uplink 580: an access point uplinked to another over the air

Revision ID: a74ac0de9d32
Revises: 1299909385ef
Create Date: 2026-12-24 00:46:03.380572

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'a74ac0de9d32'
down_revision: Union[str, Sequence[str], None] = '1299909385ef'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.add_column(sa.Column('wireless_uplink_id', sa.Uuid(), nullable=True))
        batch_op.create_index(batch_op.f('ix_network_appliance_wireless_uplink_id'), ['wireless_uplink_id'], unique=False)
        batch_op.create_foreign_key('fk_network_appliance_wireless_uplink_id_network_appliance', 'network_appliance', ['wireless_uplink_id'], ['id'], ondelete='SET NULL')


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.drop_constraint('fk_network_appliance_wireless_uplink_id_network_appliance', type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_network_appliance_wireless_uplink_id'))
        batch_op.drop_column('wireless_uplink_id')
