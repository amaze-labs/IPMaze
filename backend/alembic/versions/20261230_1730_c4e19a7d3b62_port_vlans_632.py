"""port vlans 632: the VLANs an appliance's port carries

Two nullable columns and nothing filled in: a port from before has none
recorded, and the version before keeps serving beside this one.

Revision ID: c4e19a7d3b62
Revises: a6e2d4b8c057
Create Date: 2026-12-30 17:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'c4e19a7d3b62'
down_revision: Union[str, Sequence[str], None] = 'a6e2d4b8c057'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.add_column(sa.Column('untagged_vlan', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('tagged_vlans', sqlmodel.sql.sqltypes.AutoString(length=1000), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('appliance_port', schema=None) as batch_op:
        batch_op.drop_column('tagged_vlans')
        batch_op.drop_column('untagged_vlan')
