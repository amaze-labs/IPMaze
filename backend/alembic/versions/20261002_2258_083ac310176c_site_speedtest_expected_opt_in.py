"""site speedtest expected opt in

Revision ID: 083ac310176c
Revises: ef615e72d86d
Create Date: 2026-10-02 22:58:44.939387

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
# autogenerate emits sqlmodel.sql.sqltypes.AutoString() for SQLModel
# `str` fields — keep this import so generated migrations load.
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '083ac310176c'
down_revision: Union[str, Sequence[str], None] = 'ef615e72d86d'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """`site.speedtest_expected` becomes an opt-in alert (#190): true now
    means "an agent should report here, warn me when it doesn't". Every
    existing row is reset to false — practically every true today is the
    old server_default, not a choice — and the server_default becomes 0,
    the same default a new site gets. Name, type and NOT NULL unchanged."""
    site = sa.table('site', sa.column('speedtest_expected', sa.Boolean()))
    op.execute(site.update().values(speedtest_expected=sa.false()))

    with op.batch_alter_table('site', schema=None) as batch_op:
        batch_op.alter_column('speedtest_expected',
               existing_type=sa.BOOLEAN(),
               server_default='0',
               existing_nullable=False)


def downgrade() -> None:
    """Restore the #180 server_default '1'. The values reset by upgrade are
    not restored: they were not choices, and a row that is true now is
    one somebody turned on."""
    with op.batch_alter_table('site', schema=None) as batch_op:
        batch_op.alter_column('speedtest_expected',
               existing_type=sa.BOOLEAN(),
               server_default=sa.text("'1'"),
               existing_nullable=False)
