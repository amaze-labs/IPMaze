"""site cloud 528: a site can be a cloud provider's region

`site.cloud`, false for every existing site. At a cloud site a VM with no
node and a server with no cable are not gaps (the SPA's Gaps checks).

Revision ID: 510805cdc8d4
Revises: 13530c91fad2
Create Date: 2026-12-15 11:39:08.331292

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '510805cdc8d4'
down_revision: Union[str, Sequence[str], None] = '13530c91fad2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('site', schema=None) as batch_op:
        batch_op.add_column(sa.Column('cloud', sa.Boolean(), server_default='0', nullable=False))



def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('site', schema=None) as batch_op:
        batch_op.drop_column('cloud')

