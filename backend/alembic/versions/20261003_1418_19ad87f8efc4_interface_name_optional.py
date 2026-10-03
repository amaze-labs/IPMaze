"""interface name optional

Revision ID: 19ad87f8efc4
Revises: 3b16ca3d49e6
Create Date: 2026-10-03 14:18:45.956242

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '19ad87f8efc4'
down_revision: Union[str, Sequence[str], None] = '3b16ca3d49e6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """`interface.name` becomes nullable (#201): most devices expose no
    interface name, and an invented `eth0` reads as recorded. The batch
    rebuild of `interface` runs with SQLite foreign keys off (env.py), so
    no cable, bridge or bridged-to pointer is touched. A blank name was
    never a name: it becomes NULL."""
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.alter_column('name',
               existing_type=sa.VARCHAR(length=120),
               nullable=True)
    iface = sa.table('interface', sa.column('name', sa.String()))
    op.execute(iface.update().where(sa.func.trim(iface.c.name) == '').values(name=None))


def downgrade() -> None:
    """Back to NOT NULL: an unnamed interface is called `unnamed`."""
    iface = sa.table('interface', sa.column('name', sa.String()))
    op.execute(iface.update().where(iface.c.name.is_(None)).values(name='unnamed'))
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.alter_column('name',
               existing_type=sa.VARCHAR(length=120),
               nullable=False)
