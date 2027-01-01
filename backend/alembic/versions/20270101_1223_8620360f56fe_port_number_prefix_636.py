"""port number prefix 636: what goes before a port's printed number

A device that counts each group of ports on its own prints the same number
more than once (`1/1/1`, `1/2/1`). `appliance_port.number_prefix` is the part
before it, and the number is unique per appliance AND prefix. Every existing
port has none (''), so no panel and no port name changes with the upgrade.

Revision ID: 8620360f56fe
Revises: c7f3a9e1d468
Create Date: 2027-01-01 12:23:30.152182

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '8620360f56fe'
down_revision: Union[str, Sequence[str], None] = 'c7f3a9e1d468'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.add_column(
            sa.Column('number_prefix', sqlmodel.sql.sqltypes.AutoString(length=32), nullable=False, server_default='')
        )
        batch_op.drop_constraint('uq_port_appliance_printed_number', type_='unique')
        batch_op.create_unique_constraint(
            'uq_port_appliance_printed_number', ['appliance_id', 'number_prefix', 'printed_number']
        )
    # Only for the rows there already: the app always says it.
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.alter_column('number_prefix', server_default=None)


def downgrade() -> None:
    """Downgrade schema."""
    # Without the prefix two ports may be on one number: those print none.
    op.execute("UPDATE appliance_port SET printed_number = NULL WHERE number_prefix <> ''")
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.drop_constraint('uq_port_appliance_printed_number', type_='unique')
        batch_op.create_unique_constraint('uq_port_appliance_printed_number', ['appliance_id', 'printed_number'])
        batch_op.drop_column('number_prefix')
