"""disabled ports 707: a port turned off on the device

`appliance_port.disabled` says it. Every existing port is enabled, so no panel
and no count of free ports changes with the upgrade.

Revision ID: 96fbd1ef4a2d
Revises: afd2b8622ab7
Create Date: 2027-01-01 16:54:58.012578

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '96fbd1ef4a2d'
down_revision: Union[str, Sequence[str], None] = 'afd2b8622ab7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.add_column(sa.Column('disabled', sa.Boolean(), nullable=False, server_default=sa.false()))
    # Only for the rows there already: the app always says it.
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.alter_column('disabled', server_default=None)


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.drop_column('disabled')
