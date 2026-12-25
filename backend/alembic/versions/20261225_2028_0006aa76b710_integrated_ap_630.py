"""integrated ap 630: a router that is an access point too

One column with a constant default: the version before, still serving on this
schema, writes its appliances without it.

Revision ID: 0006aa76b710
Revises: 5b0e93c7a1d4
Create Date: 2026-12-25 20:28:48.819274

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '0006aa76b710'
down_revision: Union[str, Sequence[str], None] = '5b0e93c7a1d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.add_column(sa.Column('integrated_ap', sa.Boolean(), server_default='0', nullable=False))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('network_appliance', schema=None) as batch_op:
        batch_op.drop_column('integrated_ap')
