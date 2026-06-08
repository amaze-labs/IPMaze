"""make interface ip nullable

Revision ID: 64f029121111
Revises: 22d8e2ac96e9
Create Date: 2026-06-08 09:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '64f029121111'
down_revision: Union[str, Sequence[str], None] = '22d8e2ac96e9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    # An interface (e.g. a host NIC used only as a bridge/uplink) may have no
    # IP. The uq_interface_network_ip UniqueConstraint is left untouched —
    # SQLite treats NULLs as distinct, so multiple IP-less interfaces per
    # network coexist fine.
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.alter_column(
            'ip',
            existing_type=sqlmodel.sql.sqltypes.AutoString(length=45),
            nullable=True,
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.alter_column(
            'ip',
            existing_type=sqlmodel.sql.sqltypes.AutoString(length=45),
            nullable=False,
        )
