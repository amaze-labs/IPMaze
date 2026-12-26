"""account deletion dates 681: from when an account is suspended, and gone

Additive for the version before, which keeps serving on this schema: it never
writes the two columns, and NULL in both is an account that stays.

Revision ID: 9e252afe01c4
Revises: abc361189a2f
Create Date: 2026-12-26 18:08:36.459799

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

import db_types


# revision identifiers, used by Alembic.
revision: str = '9e252afe01c4'
down_revision: Union[str, Sequence[str], None] = 'abc361189a2f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


DATES = 'ck_user_deletion_dates'


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('user', schema=None) as batch_op:
        batch_op.add_column(sa.Column('suspended_from', db_types.UtcDateTime(), nullable=True))
        batch_op.add_column(sa.Column('delete_after', db_types.UtcDateTime(), nullable=True))
        batch_op.create_check_constraint(DATES, '(suspended_from IS NULL) = (delete_after IS NULL)')


def downgrade() -> None:
    """Downgrade schema. The accounts waiting to be deleted stay."""
    with op.batch_alter_table('user', schema=None) as batch_op:
        batch_op.drop_constraint(DATES, type_='check')
        batch_op.drop_column('delete_after')
        batch_op.drop_column('suspended_from')
