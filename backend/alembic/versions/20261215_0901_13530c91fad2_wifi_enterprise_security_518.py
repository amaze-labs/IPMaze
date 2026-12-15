"""wifi enterprise security 518: room for the 802.1X security types

`wifi.security` goes from 10 to 24 characters, for `WPA2/WPA3-Enterprise`
and its siblings. Downgrading clears those values first (the rows have no
password, so without a type they are what they were before: open) — the
old column can't hold them, and PostgreSQL would refuse the shrink.

Revision ID: 13530c91fad2
Revises: 68f436f3ea22
Create Date: 2026-12-15 09:01:03.741548

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '13530c91fad2'
down_revision: Union[str, Sequence[str], None] = '68f436f3ea22'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('wifi', schema=None) as batch_op:
        batch_op.alter_column('security',
               existing_type=sa.VARCHAR(length=10),
               type_=sqlmodel.sql.sqltypes.AutoString(length=24),
               existing_nullable=True)



def downgrade() -> None:
    """Downgrade schema."""
    op.execute("UPDATE wifi SET security = NULL WHERE security LIKE '%-Enterprise'")
    with op.batch_alter_table('wifi', schema=None) as batch_op:
        batch_op.alter_column('security',
               existing_type=sqlmodel.sql.sqltypes.AutoString(length=24),
               type_=sa.VARCHAR(length=10),
               existing_nullable=True)

