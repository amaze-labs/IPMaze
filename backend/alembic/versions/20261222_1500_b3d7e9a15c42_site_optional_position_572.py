"""site optional position 572: latitude and longitude may be NULL

A site can be recorded without a position. Nothing stored changes: a site at
0,0 stays there, since nobody can tell a placeholder from a choice.

Revision ID: b3d7e9a15c42
Revises: c4e8a1f7d203
Create Date: 2026-12-22 15:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b3d7e9a15c42'
down_revision: Union[str, Sequence[str], None] = 'c4e8a1f7d203'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _nullable(nullable: bool) -> None:
    with op.batch_alter_table('site', schema=None) as batch_op:
        for column in ('latitude', 'longitude'):
            batch_op.alter_column(column, existing_type=sa.Float(), nullable=nullable)


def upgrade() -> None:
    """Upgrade schema."""
    _nullable(True)


def downgrade() -> None:
    """Downgrade schema. The columns can't hold NULL again, so a site without
    a position goes to 0,0: it is kept, and upgrading again leaves it there."""
    site = sa.table('site', sa.column('latitude', sa.Float()), sa.column('longitude', sa.Float()))
    for column in (site.c.latitude, site.c.longitude):
        op.execute(site.update().where(column.is_(None)).values({column.name: 0.0}))
    _nullable(False)
