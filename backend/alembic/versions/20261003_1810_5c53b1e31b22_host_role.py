"""host role (#211)

What a host is for its owner (server, storage, media, ...): nullable, no
backfill — a role is never inferred from the hostname.

Revision ID: 5c53b1e31b22
Revises: 195b26d9bfb2
Create Date: 2026-10-03 18:10:25.275701

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '5c53b1e31b22'
down_revision: Union[str, Sequence[str], None] = '195b26d9bfb2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('host', schema=None) as batch_op:
        batch_op.add_column(sa.Column('role', sqlmodel.sql.sqltypes.AutoString(length=16), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('host', schema=None) as batch_op:
        batch_op.drop_column('role')
