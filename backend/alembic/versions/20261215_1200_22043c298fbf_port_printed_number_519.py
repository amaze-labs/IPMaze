"""port printed number 519: the number on the device, apart from the place

`appliance_port.printed_number` is what the device prints next to the
socket; `number` stays the port's place on the front panel. Every existing
port gets its `number`, so no panel and no port name changes with the
upgrade — except an access point's intrinsic uplink (number 0, role
uplink), which is named "Uplink" and prints nothing. Unique per appliance
among numbered ports: copied from the unique `number`, the existing rows
can't collide.

Revision ID: 22043c298fbf
Revises: ae471d3c4e07
Create Date: 2026-12-15 10:05:11.352545

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '22043c298fbf'
down_revision: Union[str, Sequence[str], None] = 'ae471d3c4e07'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.add_column(sa.Column('printed_number', sa.Integer(), nullable=True))

    op.execute(
        "UPDATE appliance_port SET printed_number = number "
        "WHERE NOT (number = 0 AND role = 'uplink' AND appliance_id IN "
        "(SELECT id FROM network_appliance WHERE kind = 'ap'))"
    )

    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.create_unique_constraint('uq_port_appliance_printed_number', ['appliance_id', 'printed_number'])


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.drop_constraint('uq_port_appliance_printed_number', type_='unique')
        batch_op.drop_column('printed_number')
