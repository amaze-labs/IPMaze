"""add interface addressing

Revision ID: c8d52ee5ca15
Revises: faf74f96abf6
Create Date: 2026-09-08 22:37:21.796170

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = 'c8d52ee5ca15'
down_revision: Union[str, Sequence[str], None] = 'faf74f96abf6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add `interface.addressing` and give every existing row the value it
    always meant.

    The column arrives NOT NULL with a temporary server default so existing
    rows can be filled in place; the default is dropped afterwards, since the
    model declares a Python-side default only and `compare_server_default` is
    on — leaving it would show up as drift on the next `alembic check`.

    The backfill is the point of this migration: a row with an IP was a static
    assignment, a row without one was "this NIC has no address" (#67). Marking
    everything `static` would have been lossless but dishonest, and it would
    make the new DHCP state indistinguishable from the old IP-less rows all
    over again.
    """
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                'addressing',
                sqlmodel.sql.sqltypes.AutoString(length=8),
                nullable=False,
                server_default='static',
            )
        )

    op.execute("UPDATE interface SET addressing = 'none' WHERE ip IS NULL")

    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.alter_column('addressing', server_default=None)


def downgrade() -> None:
    """Drop the column. `dhcp` rows lose the only thing that told them apart
    from an IP-less interface — there is nowhere else to put it."""
    with op.batch_alter_table('interface', schema=None) as batch_op:
        batch_op.drop_column('addressing')
