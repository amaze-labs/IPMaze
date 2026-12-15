"""appliance managed 529: an appliance can be unmanaged

`network_appliance.managed`, true for every existing appliance. False = no
management interface, so no management IP, MAC or network (the API checks it).

Revision ID: ae471d3c4e07
Revises: 510805cdc8d4
Create Date: 2026-12-15 11:53:47.564665

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'ae471d3c4e07'
down_revision: Union[str, Sequence[str], None] = '510805cdc8d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.add_column(sa.Column('managed', sa.Boolean(), server_default='1', nullable=False))



def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.drop_column('managed')

