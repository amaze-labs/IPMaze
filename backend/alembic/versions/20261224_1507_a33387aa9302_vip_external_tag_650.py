"""vip external tag 650: a script finds the VIPs it manages

Two nullable columns: the version before, still serving on this schema, writes
its VIPs without them.

Revision ID: a33387aa9302
Revises: d8b2f6a4c917
Create Date: 2026-12-24 15:07:59.576711

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'a33387aa9302'
down_revision: Union[str, Sequence[str], None] = 'd8b2f6a4c917'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('vip', schema=None) as batch_op:
        batch_op.add_column(sa.Column('external_source', sqlmodel.sql.sqltypes.AutoString(length=32), nullable=True))
        batch_op.add_column(sa.Column('external_id', sqlmodel.sql.sqltypes.AutoString(length=128), nullable=True))
        batch_op.create_index('ix_vip_external', ['external_source', 'external_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_vip_external_source'), ['external_source'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('vip', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_vip_external_source'))
        batch_op.drop_index('ix_vip_external')
        batch_op.drop_column('external_id')
        batch_op.drop_column('external_source')
