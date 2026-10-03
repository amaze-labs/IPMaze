"""interface position

Revision ID: 3b16ca3d49e6
Revises: d5cb5d399e8f
Create Date: 2026-10-03 13:00:15.194444

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '3b16ca3d49e6'
down_revision: Union[str, Sequence[str], None] = 'd5cb5d399e8f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """`interface.position` (#199): a host's interfaces in the order the user
    saved. Nullable, no backfill — NULL sorts after every placed interface,
    then by IP and name, which is exactly today's order."""
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.add_column(sa.Column('position', sa.Integer(), nullable=True))


def downgrade() -> None:
    """Drop the column: back to IP, then name."""
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.drop_column('position')
